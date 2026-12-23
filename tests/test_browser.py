import os
from pathlib import Path
import re
import unittest

try:
    from playwright.sync_api import expect, sync_playwright
except ImportError:
    sync_playwright = None


WEB = Path(__file__).resolve().parents[1] / "web"


@unittest.skipIf(sync_playwright is None, "optional Playwright browser tests")
class RefreshBrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        playwright = sync_playwright().start()
        cls.addClassCleanup(playwright.stop)
        executable = os.environ.get("ORCHESTRA_TEST_BROWSER", playwright.chromium.executable_path)
        if not Path(executable).is_file():
            raise unittest.SkipTest("install Playwright Chromium or set ORCHESTRA_TEST_BROWSER")
        cls.browser = playwright.chromium.launch(executable_path=executable)
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        context = self.browser.new_context(viewport={"width": 1440, "height": 960})
        self.addCleanup(context.close)
        self.page = context.new_page()
        self.page.set_default_timeout(5000)
        self.snapshot = {
            "layoutId": "browser-fixture", "demo": True, "source": "Watching",
            "sessionName": "Synthetic session", "root": "Running",
            "nodes": [{"key": 1, "parent": 0, "name": "First agent", "status": "Running"},
                      {"key": 2, "parent": 0, "name": "Second agent", "status": "Running"}],
            "commands": [], "recent": [],
        }
        self.polls = 0

        def respond(route):
            name = route.request.url.rsplit("/", 1)[-1]
            if name == "state":
                self.polls += 1
                route.fulfill(json=self.snapshot)
            elif name in {"", "app.js", "style.css", "card-filters.js", "card-filters.css", "orchestra-mark.svg"}:
                route.fulfill(path=WEB / (name or "index.html"))
            else:
                route.abort()

        self.page.route("http://127.0.0.1/**", respond)
        self.page.goto("http://127.0.0.1/")
        expect(self.card(1)).to_be_visible()

    def card(self, key):
        return self.page.locator(f'.card[data-id="1:{key}"]')

    @staticmethod
    def rectangle(card):
        return card.evaluate("(e) => [e.offsetLeft, e.offsetTop, e.offsetWidth, e.offsetHeight]")

    def test_countdown_tracks_polling_and_visibility(self):
        countdown = self.page.get_by_role("timer")
        expect(countdown).to_have_text(re.compile(r"Next refresh in [01]\.\ds"))
        first = countdown.inner_text()
        expect(countdown).not_to_have_text(first)

        self.page.clock.install()
        self.page.evaluate("""() => {
            Object.defineProperty(document, 'hidden', {configurable: true, value: true});
            document.dispatchEvent(new Event('visibilitychange'));
        }""")
        expect(countdown).to_have_text("Refresh paused")
        stopped_at = self.polls
        self.page.clock.run_for(1500)
        self.assertEqual(self.polls, stopped_at)

        self.page.evaluate("""() => {
            delete document.hidden;
            document.dispatchEvent(new Event('visibilitychange'));
        }""")
        expect(countdown).to_have_text(re.compile(r"Next refresh in [01]\.\ds"))
        self.assertGreater(self.polls, stopped_at)

    def test_siblings_share_a_row_and_successful_shells_branch_to_glowing_tips(self):
        self.snapshot["nodes"].extend([
            {"key": 3, "parent": 0, "name": "Failed sibling", "status": "Failed"},
            {"key": 4, "parent": 0, "name": "Completed sibling", "status": "Completed"},
        ])
        self.snapshot["commands"] = [
            {"key": f"s{index}", "parent": 1, "shell": "PowerShell", "status": "Completed"}
            for index in (1, 2)
        ]
        expect(self.card("s2")).to_be_visible()
        conductor = self.rectangle(self.card(0))
        children = [self.rectangle(self.card(key)) for key in (3, 1, 2, 4)]
        self.assertEqual(len({child[1] for child in children}), 1)
        self.assertEqual(children[0][1] - (conductor[1] + conductor[3]), 42)
        self.assertGreater(conductor[2], children[1][2])
        self.assertGreater(conductor[3], children[1][3])
        for before, after in zip(children, children[1:]):
            self.assertGreaterEqual(after[0] - (before[0] + before[2]), 112)

        expect(self.page.locator(".success-spine")).to_have_count(1)
        branches = self.page.locator(".success-branch")
        expect(branches).to_have_count(2)
        tips_filled = branches.locator(".arrow-glow").evaluate_all("""tips => tips.every(tip => {
            const [animation] = tip.getAnimations();
            animation.pause();
            animation.currentTime = animation.effect.getTiming().delay + 170;
            return tip.hasAttribute('transform') && Number(getComputedStyle(tip).opacity) > .95;
        })""")
        self.assertTrue(tips_filled)

    def test_live_updates_keep_positions_until_explicit_or_reenabled_alignment(self):
        footer = self.page.locator("#auto-align")
        settings = self.page.locator("#settings-auto-align")
        expect(footer).to_be_checked()
        footer.uncheck()
        self.page.reload()
        self.page.get_by_text("Canvas settings", exact=True).click()
        expect(footer).not_to_be_checked()
        expect(settings).not_to_be_checked()
        self.page.get_by_text("Canvas settings", exact=True).click()

        first, second = self.card(1), self.card(2)
        expect(first).to_be_visible()
        original_first = self.rectangle(first)
        pointer = {"pointerId": 1, "button": 0, "clientX": 600, "clientY": 400}
        first.dispatch_event("pointerdown", pointer)
        self.page.locator("body").dispatch_event("pointermove", {**pointer, "clientX": 0, "buttons": 1})
        self.page.locator("body").dispatch_event("pointerup", {**pointer, "clientX": 0})
        self.page.wait_for_function(
            "(x) => document.querySelector('.card[data-id=\"1:1\"]').offsetLeft !== x", arg=original_first[0]
        )
        self.page.get_by_role("button", name="Fit", exact=True).click()
        first.get_by_role("button", name="Pin First agent").click()
        expect(first.get_by_role("button", name="Unpin First agent")).to_be_visible()
        fixed_first, fixed_second = self.rectangle(first), self.rectangle(second)

        self.snapshot["nodes"][1]["status"] = "Failed"
        self.snapshot["nodes"].append({"key": 3, "parent": 0, "name": "New agent", "status": "Running"})
        expect(second.locator(".node-status")).to_have_text("✕ Failed")
        expect(self.card(3)).to_be_visible()
        self.assertEqual(self.rectangle(first), fixed_first)
        self.assertEqual(self.rectangle(second), fixed_second)
        rects = [self.rectangle(self.card(key)) for key in range(4)]
        for i, (x, y, w, h) in enumerate(rects):
            for a, b, aw, bh in rects[i + 1:]:
                self.assertTrue(x + w <= a or a + aw <= x or y + h <= b or b + bh <= y)

        self.page.get_by_role("button", name="Auto layout").click()
        self.assertEqual(self.rectangle(first), fixed_first)
        sorted_second = self.rectangle(second)
        self.assertNotEqual(sorted_second, fixed_second)
        expect(footer).not_to_be_checked()

        self.snapshot["nodes"][1]["status"] = "Completed"
        expect(second.locator(".node-status")).to_have_text("✓ Succeeded")
        self.assertEqual(self.rectangle(second), sorted_second)
        self.page.get_by_text("Canvas settings", exact=True).click()
        settings.check()
        expect(footer).to_be_checked()
        self.assertNotEqual(self.rectangle(second), sorted_second)
        self.assertEqual(self.rectangle(first), fixed_first)
