"""Browser regression checks against the local UI with synthetic inbox responses."""
from pathlib import Path
from tempfile import TemporaryDirectory
import os
import subprocess

from playwright.sync_api import expect, sync_playwright


def verify(browser, origin):
    page = browser.new_page(viewport={"width": 1280, "height": 800})
    page.set_default_timeout(5000)
    panes = [
        dict(key="a", workspace="Shared", label="Docs", id="w1:p1",
             session="alpha", agent="Claude", status="blocked", reported=True),
        dict(key="b", workspace="Shared", label="Tests", id="w1:p1",
             session="beta", agent="Copilot", status="working", reported=True),
        dict(key="c", workspace="Legacy", label="Notes", id="w1:p2",
             session="beta", agent="Claude", status="idle", reported=False),
    ]
    messages = [{"role": "assistant", "text": f"## Reply {i}\n\n> Example"} for i in range(30)]
    history = [{"role": "user", "text": f"Earlier {i}"} for i in range(80)]
    history[1] = history[0]
    skipped = 1
    table = ("Name | Status | Value\n:--- | :---: | ---:\n"
             "A\\|B | **done** | `42`\n<img src=x> | ok | 3\n\n"
             "```text\nx | y\n---|---\n```")

    offline = False

    def respond(route):
        if offline:
            return route.abort()
        key = route.request.headers.get("x-terminal")
        chat = {"reason": "Herdr 未上报会话标识"}
        if key == "a":
            expanded = route.request.headers.get("x-history-page") == "2"
            chat = {"messages": history + messages if expanded else messages, "earlier": not expanded,
                    "skipped": skipped if expanded else skipped + len(history),
                    "activity": [{"name": "Read", "status": "completed"}]}
        elif key in ("b", "x" * 43):
            chat = {"messages": [{"role": "assistant", "text": "Other pane\n\n" + table}]}
        route.fulfill(json=dict(panes=panes, sessions=2, errors=[], output="─" * 240, chat=chat))

    page.route("**/api/inbox", respond)
    page.goto(origin, wait_until="networkidle")
    expect(page.locator(".task")).to_have_count(3)
    expect(page.locator(".unreported")).to_have_count(1)
    page.keyboard.press('Control+k')
    switcher = page.get_by_role('combobox', name='搜索会话')
    switcher.fill('beta')
    expect(page.locator('#mobile [role=option]')).to_have_count(2)
    switcher.press('Enter')
    expect(page.locator('#route')).to_contain_text('beta')
    page.click('[aria-label="归档 alpha / w1:p1"]')
    page.reload(wait_until='networkidle')
    expect(page.locator('.task')).to_have_count(2)
    expect(page.locator('[data-key="b"]')).to_be_visible()
    page.click('#archive summary')
    page.click('#archived button')
    expect(page.locator('[data-key="a"]')).to_be_visible()
    page.click("#find")
    page.fill("#search", "ALPHA")
    expect(page.locator(".task")).to_have_count(1)
    page.click(".task")
    page.fill("#search", "")
    expect(page.locator("#chat blockquote")).to_have_count(30)
    expect(page.locator("#decision")).to_be_visible()
    page.click("#showSteps")
    expect(page.locator("#steps li")).to_have_count(1)
    page.click("#closeHistory")
    page.click("#review")
    expect(page.locator("#output")).to_be_visible()
    page.click("#chatView")
    reading = page.locator("#reading")
    first = page.locator("#chat section").first.element_handle()
    reading.evaluate("e => e.scrollTop = 150")
    messages.append({"role": "assistant", "text": "New response"})
    page.click("#refresh")
    expect(page.locator("#chat section")).to_have_count(31)
    assert first.evaluate("e => e.isConnected")
    assert reading.evaluate("e => e.scrollTop") == 150
    page.click("#terminalView")
    assert reading.evaluate("e => e.scrollWidth > e.clientWidth")
    reading.evaluate("e => e.scrollLeft = 60")
    page.click("#chatView")
    assert reading.evaluate("e => e.scrollTop === 150 && e.scrollLeft === 0")
    page.click('[data-key="b"]')
    expect(page.locator("#chat")).to_contain_text("Other pane")
    expect(page.locator("#chat table")).to_have_count(1)
    expect(page.locator("#chat td").first).to_have_text("A|B")
    expect(page.locator("#chat td.align-right code")).to_have_text("42")
    expect(page.locator("#chat td.align-center strong")).to_have_text("done")
    expect(page.locator("#chat img")).to_have_count(0)
    page.set_viewport_size({"width": 320, "height": 700})
    assert page.locator(".table-scroll").evaluate("e => e.scrollWidth > e.clientWidth")
    assert reading.evaluate("e => e.scrollWidth === e.clientWidth")
    page.set_viewport_size({"width": 1280, "height": 800})
    page.click('[data-key="a"]')
    expect(page.locator("#chat")).to_be_visible()
    assert reading.evaluate("e => e.scrollTop") == 150
    page.click("#terminalView")
    assert reading.evaluate("e => e.scrollLeft") == 60
    page.click("#chatView")
    reading.evaluate("e => e.scrollTop = 0")
    anchor = page.locator("#chat section").first.element_handle()
    before = anchor.bounding_box()["y"]
    page.click("#earlier")
    expect(page.locator("#chat section")).to_have_count(111)
    assert abs(anchor.bounding_box()["y"] - before) <= 1
    expect(page.locator("#earlier")).to_be_hidden()
    skipped += 1
    history.pop(0)
    messages.append({"role": "assistant", "text": "Rolling update"})
    page.click("#refresh")
    expect(page.locator("#chat section").last).to_contain_text("Rolling update")
    assert abs(anchor.bounding_box()["y"] - before) <= 1
    page.click("#latest")
    assert reading.evaluate("e => e.scrollTop + e.clientHeight >= e.scrollHeight - 1")
    page.set_viewport_size({"width": 320, "height": 700})
    page.click('#focus')
    page.click("#history")
    expect(page.locator("#steps li")).to_have_count(1)
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    panes.pop(0)
    expect(page.locator("#activity")).to_be_hidden()
    expect(page.locator("#chat")).to_be_empty()
    expect(page.locator("#output")).to_be_empty()
    expect(page.locator('aside')).to_be_visible()
    expect(page.locator('#focus')).to_have_attribute('aria-pressed', 'false')
    page.click('[data-key="c"]')
    expect(page.locator("#output")).to_be_visible()
    expect(page.locator("#chatView")).to_be_disabled()
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    offline = True
    page.click('#refresh')
    expect(page.locator('#warning')).to_be_visible()
    expect(page.locator('#output')).to_be_empty()
    offline = False
    page.click('#refresh')
    expect(page.locator('[data-key="c"]')).to_be_visible()
    expect(page.locator('.task[aria-current=true]')).to_have_count(0)
    expect(page.locator('#alerts')).to_be_hidden()
    key = 'x' * 43
    panes[0].update(key=key, status='blocked', reported=True)
    with page.context.expect_event('serviceworker', timeout=7000) as worker_info:
        page.evaluate("navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).then(() => true)")
    worker = worker_info.value
    notice = worker.evaluate("""async key => {
      let shown, finished;
      self.registration.showNotification = async (title, options) => { shown = { title, ...options }; };
      self.dispatchEvent(Object.assign(new Event('push'), {
        data: {json: () => ({key, text: 'private-message', workspace: 'private-workspace'})},
        waitUntil: promise => { finished = promise; }
      }));
      await finished;
      return shown;
    }""", key)
    assert notice['data'] == {'key': key} and 'private' not in str(notice)
    worker.evaluate("""async data => {
      let finished;
      // Synthetic clicks do not carry browser user activation.
      WindowClient.prototype.focus = async function () { return this; };
      self.dispatchEvent(Object.assign(new Event('notificationclick'), {
        notification: {data, close() {}}, waitUntil: promise => { finished = promise; }
      }));
      await finished;
    }""", notice['data'])
    expect(page.locator('#route')).to_contain_text('beta')
    expect(page.locator('#decision')).to_be_visible()
    expect(page.locator('#chat')).to_contain_text('Other pane')
    assert not page.evaluate("location.hash")
    page.goto('about:blank')
    page.goto(origin + '/#attention=' + key)
    expect(page.locator('#chat')).to_contain_text('Other pane')
    assert not page.evaluate("location.hash")
    page.click('#back')
    panes[0].update(key='y' * 43)
    page.goto(origin + '/#attention=' + key)
    expect(page.locator('#notice')).to_contain_text('会话已变更')
    expect(page.locator('.task[aria-current=true]')).to_have_count(0)
    expect(page.locator('#output')).to_be_empty()
    page.close()


if __name__ == "__main__":
    with TemporaryDirectory() as home, sync_playwright() as playwright:
        env = dict(os.environ, HOME=home, USERPROFILE=home, HERDRLINK_PORT="14317")
        server = subprocess.Popen(["node", "server.js"], cwd=Path(__file__).resolve().parents[1],
                                  env=env, stdout=subprocess.PIPE, text=True)
        try:
            origin = "http://127.0.0.1:14317"
            if origin not in server.stdout.readline():
                raise RuntimeError("HerdrLink test server did not start")
            browser = playwright.chromium.launch(headless=True)
            try:
                verify(browser, origin)
                print("PASS: filtering, tables, incremental updates, history anchors, activity, invalidation, narrow layout")
            finally:
                browser.close()
        finally:
            server.terminate()
            server.wait(timeout=5)
