"""Local HTTPS browser restart test. The tunnel CLI, Herdr and push endpoint are fixtures."""
from contextlib import contextmanager
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import os
import pty
import re
import select
import ssl
import subprocess
import time

from playwright.sync_api import expect, sync_playwright


PORT = 14338
HOST = f"fixture-{PORT}.example.devtunnels.ms"
CLI = Path(__file__).resolve().parents[1] / 'cli.js'


class PrivateEntry(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.headers.get('Upgrade'):
            self.send_error(404)
            return
        headers = {k: v for k, v in self.headers.items() if k.lower() in
                   ('cookie', 'content-type', 'x-herdrlink', 'x-device', 'x-terminal',
                    'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest')}
        headers['Host'] = 'localhost' if self.server.rewrite else HOST
        local = 'https://' + self.headers['Host']
        if self.headers.get('Referer', '').startswith(local + '/'):
            headers['Referer'] = 'https://' + HOST + self.headers['Referer'][len(local):]
        if self.path == '/?return=fixture':
            headers['Origin'] = 'null'
        elif self.headers.get('Origin') == local:
            headers['Origin'] = 'http://localhost' if self.server.rewrite else 'https://' + HOST
        conn = HTTPConnection('127.0.0.1', PORT, timeout=5)
        try:
            body = self.rfile.read(int(self.headers['Content-Length'])) if self.command == 'POST' else None
            conn.request(self.command, self.path, body, headers)
            response = conn.getresponse()
            data = response.read()
            self.send_response(response.status)
            self.send_header('Content-Length', str(len(data)))
            for name in ['Set-Cookie', 'Content-Type', 'Cache-Control', 'Content-Security-Policy']:
                if response.getheader(name):
                    self.send_header(name, response.getheader(name))
            self.end_headers()
            self.wfile.write(data)
        finally:
            conn.close()

    do_POST = do_GET


@contextmanager
def service(home, control=True):
    master, slave = pty.openpty()
    args = ['node', str(CLI), 'serve', 'lab', '--push', '--remember', '--tunnel', 'fixture']
    env = dict(HOME=str(home), PATH=f"{home}:{os.environ['PATH']}", HERDRLINK_PORT=str(PORT),
               HERDRLINK_PUSH_CONTACT='mailto:test@example.com')
    proc = subprocess.Popen(args + (['--control'] if control else []), cwd=home, env=env,
                            stdin=slave, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        def wait_for(pattern):
            output = b''
            deadline = time.monotonic() + 12
            while time.monotonic() < deadline and proc.poll() is None:
                if select.select([proc.stdout], [], [], .2)[0]:
                    output += os.read(proc.stdout.fileno(), 16384)
                if match := re.search(pattern, output):
                    return match
            raise AssertionError('fixture service unavailable')
        wait_for(re.escape(HOST.encode()))
        yield master, wait_for
    finally:
        proc.terminate()
        proc.wait(6)
        proc.stdout.close()
        os.close(master)
        os.close(slave)


def verify(engine, home, proxy):
    origin = f'https://127.0.0.1:{proxy.server_port}/'
    proxy.rewrite = True
    with engine.launch() as browser:
        context = browser.new_context(ignore_https_errors=True, viewport={'width': 390, 'height': 844})
        with service(home) as (master, wait_for):
            page = context.new_page()
            response = page.goto(origin + '?return=fixture')
            assert response.status == 403
            expect(page.locator('code')).to_have_text('403 · ORIGIN-NULL')
            expect(page.locator('body')).not_to_contain_text('fixture')
            page.get_by_role('link', name='重新打开首页').click()
            expect(page.locator('header b')).to_have_text('HerdrLink')
            expect(page.locator('#remember')).to_be_visible()
            expect(page.locator('#remember')).not_to_be_checked()
            os.write(master, b'agent\n')
            code = wait_for(rb'agent [^\r\n]*?(\d{8})\r?\n')[1].decode()
            page.fill('#pair input[inputmode]', code)
            page.check('#remember')
            page.click('#pair button')
            expect(page.locator('#leave')).to_have_text('忘记设备')
            expect(page.locator('#create')).to_be_visible()
            assert not page.evaluate("document.cookie.includes('herdrlink')")
            cookie = next(c for c in context.cookies() if c['name'] == '__Host-herdrlink')
            assert cookie['secure'] and cookie['httpOnly'] and cookie['sameSite'] == 'Strict'
            # Empty session list: no push is ever sent to the synthetic endpoint.
            assert page.evaluate("""async () => {
              const key = await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
              const bytes = new Uint8Array(await crypto.subtle.exportKey('raw',key.publicKey));
              const encode = b=>btoa(String.fromCharCode(...b)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
              const subscription = {endpoint:'https://web.push.apple.com/fixture',
                keys:{auth:encode(crypto.getRandomValues(new Uint8Array(16))),p256dh:encode(bytes)}};
              const response = await fetch('/api/push', {method:'POST',
                headers:{'X-Device':sessionStorage.getItem('hl-device'),'X-HerdrLink':'write','Content-Type':'application/json'},
                body:JSON.stringify({action:'enable',subscription})});
              return response.ok;
            }""")
            page.close()
        proxy.rewrite = False
        with service(home, control=False):
            page = context.new_page()
            page.goto(origin + '?return=normal')
            expect(page.locator('#leave')).to_have_text('忘记设备')
            expect(page.locator('#create')).to_be_hidden()
            expect(page.locator('#alerts')).to_have_attribute('aria-pressed', 'true')
        proxy.rewrite = True
        with service(home):
            page.reload()
            expect(page.locator('#create')).to_be_visible()
            expect(page.locator('#alerts')).to_have_attribute('aria-pressed', 'true')
            page.click('#leave')
            expect(page.locator('#pair')).to_be_visible()
            assert not any(c['name'] == '__Host-herdrlink' for c in context.cookies())
        with service(home) as (master, wait_for):
            page.reload()
            expect(page.locator('#pair')).to_be_visible()
            os.write(master, b'read\n')
            code = wait_for(rb'read [^\r\n]*?(\d{8})\r?\n')[1].decode()
            page.fill('#pair input[inputmode]', code)
            page.check('#remember')
            page.click('#pair button')
            expect(page.locator('#leave')).to_have_text('忘记设备')
            expect(page.locator('#alerts')).to_have_attribute('aria-pressed', 'false')
            device = re.search(r'#(\d+)', page.locator('#host').inner_text())[1]
        with service(home) as (master, wait_for):
            os.write(master, f'revoke {device}\n'.encode())
            wait_for('已撤销'.encode())
            page.reload()
            expect(page.locator('#pair')).to_be_visible()
            expect(page.locator('#leave')).to_be_hidden()
        print(engine.name, 'PASS: opt-in, cold/warm restart, role ceiling, push, forget and revoke')


with TemporaryDirectory() as tmp, sync_playwright() as pw:
    home = Path(tmp)
    for name in ('herdr', 'devtunnel'):
        tool = home / name
        tool.write_text(f'''#!/usr/bin/env python3
import json,os,sys,time
if sys.argv[1:3] == ['session','list']: print(json.dumps(dict(sessions=[])))
elif sys.argv[1] == 'show': print(json.dumps(dict(tunnel=dict(accessControl=[]))))
elif sys.argv[1:3] == ['port','list']: print(json.dumps([dict(portNumber={PORT},protocol='http')]))
elif sys.argv[1:] == ['host','fixture','--host-header','unchanged','--origin-header','unchanged']:
    print('https://{HOST}/',flush=True)
    parent = os.getppid()
    while parent != 1 and os.getppid() == parent:
        time.sleep(.1)
else: sys.exit(1)
''')
        tool.chmod(0o700)
    subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                    '-subj', '/CN=localhost', '-keyout', 'key', '-out', 'cert'],
                   cwd=home, check=True, stderr=subprocess.DEVNULL)
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(home / 'cert', home / 'key')
    with ThreadingHTTPServer(('127.0.0.1', 0), PrivateEntry) as server:
        server.socket = tls.wrap_socket(server.socket, server_side=True)
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            for engine in [pw.chromium, pw.webkit]:
                verify(engine, home, server)
        finally:
            server.shutdown()
            thread.join()
