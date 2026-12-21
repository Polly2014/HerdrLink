"""Tap a synthetic Claude single-choice question through the paired HTTP service."""
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import os
import re
import subprocess

from playwright.sync_api import expect, sync_playwright


def verify(engine, home, delayed=False):
    root = Path(__file__).resolve().parents[1]
    env = dict(PATH=f"{home}:{os.environ['PATH']}", HOME=str(home), HERDRLINK_PORT='14331')
    launch = "import {start} from './server.js'; start(false,{name:'lab',control:true})"
    proc = subprocess.Popen(['node', '--input-type=module', '-e', launch], cwd=root, env=env,
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    try:
        def pair(role):
            if role == 'agent':
                proc.stdin.write('agent\n')
                proc.stdin.flush()
            code = next(m[1] for line in proc.stdout if (m := re.search(r'(\d{8})\s*$', line)))
            page = browser.new_page(viewport={'width': 390, 'height': 844}, has_touch=True)
            page.set_default_timeout(8000)
            page.goto('http://127.0.0.1:14331/')
            page.fill('#pair input', code)
            page.tap('#pair button')
            page.tap('.task')
            expect(page.locator('#decision')).to_be_visible()
            return page

        with engine.launch() as browser:
            reader = pair('read')
            expect(reader.locator('.askOption')).to_have_count(0)
            page = pair('agent')
            count = 3 if delayed else 4
            expect(page.locator('#answers button')).to_have_count(count)
            page.once('dialog', lambda dialog: dialog.dismiss())
            page.tap('#answers button')
            assert not (home / 'sent').exists()
            page.tap('#terminalView')
            options = page.locator('#output button')
            expect(options).to_have_count(count)
            expect(options.first).to_contain_text('天空')
            assert options.first.bounding_box()['height'] >= 44
            page.once('dialog', lambda dialog: dialog.accept())
            options.nth(0 if delayed else 2).tap()
            expect(page.locator('#notice')).to_contain_text('输入已提交')
            assert (home / 'sent').read_text().splitlines() == ['enter' if delayed else 'down down enter']
            (home / 'sent').unlink()
            print(engine.name, 'PASS: read-only, cancel, chat & terminal, tap and dispatch', 'delayed' if delayed else 'recorded')
    finally:
        proc.terminate()
        proc.wait(timeout=5)


with TemporaryDirectory() as tmp, sync_playwright() as browsers:
    home = Path(tmp)
    cli = home / 'herdr'
    cli.write_text('''#!/usr/bin/env python3
import json, sys
from pathlib import Path
args = sys.argv[1:]
if args == ['session', 'list', '--json']:
    print(json.dumps(dict(sessions=[dict(name='lab', running=True)])))
elif args == ['--session', 'lab', 'api', 'snapshot']:
    pane = dict(pane_id='w1:p1', workspace_id='w1', terminal_id='one', agent='claude',
                agent_status='blocked', agent_session=dict(agent='claude',kind='id',value='lab'))
    agent = dict(pane_id='w1:p1', state_change_seq=9)
    print(json.dumps(dict(result=dict(snapshot=dict(workspaces=[], tabs=[], panes=[pane], agents=[agent])))))
elif args[2:5] == ['pane','read','w1:p1']:
    screen = """────────────────────
 ☐ 颜色

选一种颜色？

❯ 1. 蓝色
     天空
  2. 绿色
  3. 红色
  4. 黄色
  5. Type something.
────────────────────
  6. Chat about this

Enter to select · ↑/↓ to navigate · Esc to cancel"""
    if (Path.home() / 'delayed').exists():
        screen = screen.replace('  4. 黄色\\n', '').replace('5. Type', '4. Type').replace('6. Chat', '5. Chat')
    print(screen)
elif args[:5] == ['--session','lab','agent','send-keys','w1:p1']:
    with (Path.home() / 'sent').open('a') as f:
        print(' '.join(args[5:]),file=f)
else:
    sys.exit(1)
''')
    cli.chmod(0o700)
    folder = home / '.claude/projects/example'
    folder.mkdir(parents=True)
    question = dict(question='选一种颜色？', multiSelect=False,
                    options=[dict(label=label) for label in ['蓝色', '绿色', '红色', '黄色']])
    tool = dict(type='tool_use', name='AskUserQuestion', id='test-call', input=dict(questions=[question]))
    entry = dict(type='assistant', sessionId='lab', message=dict(role='assistant',
                 content=[dict(type='text', text='请选择'), tool]))
    (folder / 'lab.jsonl').write_text(json.dumps(entry) + '\n')
    for engine in [browsers.chromium, browsers.webkit]:
        verify(engine, home)
    (home / 'delayed').touch()
    previous = dict(type='user', sessionId='lab', message=dict(role='user', content=[
        dict(type='tool_result', tool_use_id='test-call', is_error=True)]))
    current = dict(type='user', sessionId='lab', message=dict(role='user', content='again'))
    (folder / 'lab.jsonl').write_text(''.join(json.dumps(row) + '\n' for row in [entry, previous, current]))
    for engine in [browsers.chromium, browsers.webkit]:
        verify(engine, home, delayed=True)
