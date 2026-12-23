"""macOS smoke test: two isolated browsers, real Herdr, a local echo-only fixture."""
from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import os
import pty
import re
import select
import subprocess
import sys
import time

from playwright.sync_api import expect, sync_playwright


def verify(engine, core):
    cli = Path(__file__).resolve().parents[1] / 'cli.js'
    with ExitStack() as stack:
        home = Path(stack.enter_context(TemporaryDirectory(dir='/tmp')))
        project = home / 'second project'
        project.mkdir()
        env = dict(PATH=f"{home}:{os.environ['PATH']}", HOME=str(home),
                   TERM='xterm-256color', SHELL='/bin/sh', HERDRLINK_PORT='14329',
                   HERDRLINK_PROJECTS=str(project), HERDRLINK_PUSH_CONTACT='mailto:test@example.com')
        # No model credentials, commands or network calls in the stand-in Agent.
        subprocess.run(['cc', '-x', 'c', '-', '-o', str(home / 'claude')], check=True, text=True, input=r'''
            #include <stdio.h>
            int main(void) {
                char line[4096];
                puts("Claude Code\n──────────────────────────────\n❯ \n──────────────────────────────\n  ? for shortcuts");
                fflush(stdout);
                while (fgets(line, sizeof line, stdin)) {
                    printf("DEMO_REPLY %s", line);
                    fflush(stdout);
                }
                return 0;
            }
        ''')

        def launch(args, **kwargs):
            proc = subprocess.Popen(args, cwd=home, env=env, **kwargs)
            stack.callback(proc.wait, 6)
            stack.callback(proc.terminate)
            return proc

        def herdr(*args):
            return subprocess.check_output(['herdr', '--session', 'lab', *args],
                                           env=env, cwd=home, timeout=5)

        launch(['herdr', '--session', 'lab', 'server'], stderr=subprocess.DEVNULL)
        for _ in range(30):
            if any(s['name'] == 'lab' and s['running'] for s in json.loads(
                    subprocess.check_output(['herdr', 'session', 'list', '--json'], env=env))['sessions']):
                break
            time.sleep(.1)
        else:
            raise RuntimeError('Herdr did not start')
        master, slave = pty.openpty()
        stack.callback(os.close, master)
        stack.callback(os.close, slave)
        args = ['node', str(cli), 'serve', 'lab', '--control', '--push']
        if core:
            refused = subprocess.run([*args, '--terminal'], cwd=home, env=env, stdin=slave,
                                     capture_output=True, timeout=6)
            assert refused.returncode == 1 and b'--terminal' in refused.stderr and not refused.stdout
        else:
            args.append('--terminal')
        launch(args, stdin=slave, stdout=slave, stderr=slave)

        def pin():
            output = b''
            for _ in range(20):
                if select.select([master], [], [], .5)[0]:
                    output += os.read(master, 4096)
                match = re.search(rb'(\d{8})\r?\n', output)
                if match:
                    return match[1].decode()
            raise RuntimeError('Pairing unavailable')

        pw = stack.enter_context(sync_playwright())
        browser = getattr(pw, engine).launch(headless=True)
        stack.callback(browser.close)

        sockets = []

        def pair(code, width):
            page = browser.new_page(viewport={'width': width, 'height': 820})
            page.on('websocket', lambda ws: sockets.append(ws.url))
            if width == 390:
                def strip_port(route):
                    if route.request.is_navigation_request():
                        return route.continue_()
                    headers = dict(route.request.headers)
                    headers['origin'] = 'http://127.0.0.1'
                    route.continue_(headers=headers)
                page.route('http://127.0.0.1:14329/**', strip_port)
            page.set_default_timeout(10000)
            page.on('dialog', lambda dialog: dialog.accept())
            page.goto('http://127.0.0.1:14329/')
            expect(page.locator('#remember')).to_be_hidden()
            page.fill('#pair input', code)
            page.click('#pair button')
            expect(page.locator('#leave')).to_be_visible()
            return page

        reader = pair(pin(), 390)
        expect(reader.locator('#create')).to_be_hidden()
        assert reader.evaluate("""async () => (await fetch('/api/restore', {
            method:'POST',headers:{'Content-Type':'application/json','X-HerdrLink':'write'},body:'{}'})).status""") == 403
        reader.click('#alerts')
        expect(reader.locator('#alertSettings')).to_be_visible()
        reader.click('#closeAlerts')
        assert reader.evaluate("""async () => {
          const post = token => fetch('/api/push', {
            method:'POST', headers:{'Content-Type':'application/json','X-HerdrLink':'write','X-Device':token},
            body:JSON.stringify({action:'enable',subscription:{endpoint:'https://example.invalid/unused'}})
          }).then(r=>r.status);
          return [await post('invalid'),await post(sessionStorage.getItem('hl-device'))];
        }""") == [403, 400]
        if engine == 'chromium':
            assert reader.evaluate("""async () => {
              await navigator.serviceWorker.register('/sw.js');
              const registration = await navigator.serviceWorker.ready;
              return registration.active.scriptURL === location.origin + '/sw.js';
            }""")
            reader.evaluate("""() => {
              Object.defineProperty(Notification,'requestPermission',{value:async ()=>'granted'});
              Object.defineProperty(PushManager.prototype,'getSubscription',{value:async ()=>null});
              Object.defineProperty(PushManager.prototype,'subscribe',{value:async options=>{
                if (!options.userVisibleOnly || options.applicationServerKey.length !== 65) throw Error('invalid VAPID');
                const pair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
                const key=new Uint8Array(await crypto.subtle.exportKey('raw',pair.publicKey));
                const encode=bytes=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
                return {endpoint:'https://web.push.apple.com/fixture',keys:{p256dh:encode(key),auth:encode(crypto.getRandomValues(new Uint8Array(16)))}};
              }});
            }""")
            reader.click('#alerts')
            reader.click('#toggleAlerts')
            expect(reader.locator('#testAlert')).to_be_visible()
            reader.click('#toggleAlerts')
            expect(reader.locator('#testAlert')).to_be_hidden()
            reader.click('#closeAlerts')
        denied = reader.evaluate("""async () => (await fetch('/api/action', {
            method:'POST', headers:{'Content-Type':'application/json','X-HerdrLink':'write',
            'X-Device':sessionStorage.getItem('hl-device')},body:'{}'})).status""")
        assert denied == 403
        os.write(master, b'agent\n' if core else b'terminal\n')
        page = pair(pin(), 1280)
        page.click('#create')
        page.click('[data-mode="resume"]')
        expect(page.locator('#launchSubmit')).to_be_disabled()
        page.click('[data-mode="new"]')
        expect(page.locator('#newName')).to_be_focused()
        page.click('[data-mode="existing"]')
        page.select_option('#project', index=1)
        page.click('#launchSubmit')
        page.locator('.task').first.wait_for()
        expect(page.locator('.task').first).to_contain_text('claude', timeout=12000)
        pane = json.loads(herdr('api', 'snapshot'))['result']['snapshot']['panes'][0]
        assert Path(pane['cwd']).resolve() == project.resolve()
        herdr('pane', 'report-agent-session', pane['pane_id'], '--source', 'herdr:claude',
              '--agent', 'claude', '--agent-session-id', 'example')
        page.click('#refresh')
        expect(page.locator('.unreported')).to_have_count(0)
        page.locator('.task').first.click()
        expect(page.locator('#send')).to_be_disabled()
        page.fill('#draft', 'hello')
        expect(page.locator('#send')).to_be_enabled(timeout=12000)
        page.press('#draft', 'Shift+Enter')
        expect(page.locator('#draft')).to_have_value('hello\n')
        page.fill('#draft', 'hello')
        page.locator('#draft').evaluate("""el => {
          el.dispatchEvent(new CompositionEvent('compositionstart'));
          el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          el.dispatchEvent(new CompositionEvent('compositionend'));
        }""")
        expect(page.locator('#send')).to_be_enabled()
        page.press('#draft', 'Enter')
        expect(page.locator('#output')).to_contain_text('DEMO_REPLY hello', timeout=9000)
        if core:
            expect(page.locator('#host')).to_contain_text('轮询')
            expect(page.locator('#unlock')).to_be_hidden()
            assert not sockets, 'polling clients must not attempt a WebSocket connection'
        else:
            page.click('#unlock')
            page.locator('#raw .xterm').wait_for()
            page.wait_for_timeout(800)
            page.keyboard.type('echoXY', delay=100)
            page.keyboard.press('Enter')
            for _ in range(30):
                if 'DEMO_REPLY echoXY' in herdr('pane', 'read', pane['pane_id']).decode():
                    break
                time.sleep(.2)
            else:
                raise AssertionError('PTY did not deliver input')
            page.evaluate("window.dispatchEvent(new Event('blur'))")
            expect(page.locator('#raw')).to_be_hidden()
            page.wait_for_timeout(450)
        page.set_viewport_size({'width': 320, 'height': 700})
        page.click('#back')
        page.click('.managePane')
        sheet = page.locator('#mobile')
        assert sheet.locator('.session-actions').evaluate('e => e.clientWidth > 240 && e.scrollWidth === e.clientWidth')
        sheet.get_by_text('重命名窗格', exact=True).click()
        sheet.locator('input').fill('讨论草稿')
        sheet.locator('input').press('Enter')
        expect(sheet).to_be_hidden()
        expect(page.locator('.task')).to_contain_text('讨论草稿')
        page.click('.managePane')
        sheet.get_by_text('在主机聚焦', exact=True).click()
        expect(sheet).to_be_hidden()
        page.set_viewport_size({'width': 1280, 'height': 820})
        page.locator('.task').first.click()
        expect(page.locator('#composer')).to_be_visible()
        page.click('.managePane')
        sheet.get_by_text('关闭窗格', exact=True).click()
        sheet.get_by_text('再次点击，确认终止', exact=True).click()
        expect(page.locator('#composer')).to_be_hidden(timeout=9000)
        page.click('#create')
        page.click('[data-mode="resume"]')
        expect(page.locator('#resumeThread option')).to_have_count(1)
        page.click('#launchSubmit')
        page.locator('.task').first.wait_for()
        expect(page.locator('#notice')).to_contain_text('已启动', timeout=12000)
        page.click('#create')
        page.select_option('#placement', index=1)
        page.fill('#launchTitle', '第二个 Tab')
        page.click('#launchSubmit')
        expect(page.locator('.task')).to_have_count(2, timeout=12000)
        snapshot = json.loads(herdr('api', 'snapshot'))['result']['snapshot']
        assert len(snapshot['workspaces']) == 1 and len(snapshot['tabs']) == 2
        assert any(t['label'] == '第二个 Tab' for t in snapshot['tabs'])
        expect(page.locator('#notice')).to_contain_text('已启动', timeout=12000)
        os.write(master, b'revoke 2\n')
        page.click('#refresh')
        expect(page.locator('#pair')).to_be_visible()
        print(engine, 'PASS: pair, reject read-only writes, create, reply, close, resume request, revoke,',
              'polling without WebSocket' if core else 'PTY')


if __name__ == '__main__':
    verify(sys.argv[1] if len(sys.argv) > 1 else 'chromium', '--core' in sys.argv)
