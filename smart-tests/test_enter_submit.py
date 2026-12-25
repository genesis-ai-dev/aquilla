"""Run: python3 -m unittest discover -s smart-tests -p 'test_*.py'"""

import hashlib
import json
import unittest

from enter_submit import (
    PRESS_ENTER_ACTION,
    PRESS_ENTER_KIND,
    dispatch_enter,
    with_enter_action,
)


def fake_fingerprint(state):
    content = {k: state[k] for k in ("url", "text", "actions", "scroll")}
    return hashlib.sha256(json.dumps(content, sort_keys=True).encode()).hexdigest()


def sample_page():
    page = {
        "url": "http://127.0.0.1:4173/project/p1/editor",
        "text": "psalm-134.usfm",
        "scroll": {"y": 0, "height": 780},
        "marker": ["original-marker"],
        "actions": [
            {"id": "e1", "kind": "fill", "role": "textbox", "label": "psalm-134.usfm", "node": 14},
            {"id": "wait", "kind": "wait", "label": "Wait for the page to update"},
        ],
    }
    page["fingerprint"] = fake_fingerprint(page)
    return page


class EnterSubmitTests(unittest.TestCase):
    def test_adds_press_enter_when_single_line_input_is_focused(self):
        page = sample_page()
        updated = with_enter_action(page, True, fake_fingerprint)
        self.assertEqual(updated["actions"][-1], PRESS_ENTER_ACTION)
        self.assertEqual(updated["marker"], page["marker"])
        self.assertNotEqual(updated["fingerprint"], page["fingerprint"])
        # Original page dict and action list are not mutated.
        self.assertEqual(len(page["actions"]), 2)

    def test_omits_press_enter_when_no_single_line_input_is_focused(self):
        page = sample_page()
        updated = with_enter_action(page, False, fake_fingerprint)
        self.assertIs(updated, page)
        self.assertFalse(any(a["kind"] == PRESS_ENTER_KIND for a in updated["actions"]))

    def test_does_not_duplicate_press_enter(self):
        page = with_enter_action(sample_page(), True, fake_fingerprint)
        again = with_enter_action(page, True, fake_fingerprint)
        self.assertIs(again, page)
        self.assertEqual(
            sum(1 for a in again["actions"] if a["kind"] == PRESS_ENTER_KIND),
            1,
        )

    def test_dispatch_enter_sends_cdp_keydown_char_keyup(self):
        calls = []

        def fake_call(method, **params):
            calls.append((method, params))

        dispatch_enter(fake_call)
        self.assertEqual([method for method, _ in calls], [
            "Input.dispatchKeyEvent",
            "Input.dispatchKeyEvent",
            "Input.dispatchKeyEvent",
        ])
        self.assertEqual([params["type"] for _, params in calls], ["rawKeyDown", "char", "keyUp"])
        for _, params in calls:
            self.assertEqual(params["key"], "Enter")
            self.assertEqual(params["code"], "Enter")
            self.assertEqual(params["windowsVirtualKeyCode"], 13)
            self.assertEqual(params["nativeVirtualKeyCode"], 13)
        self.assertEqual(calls[1][1]["text"], "\r")
        self.assertEqual(calls[1][1]["unmodifiedText"], "\r")


if __name__ == "__main__":
    unittest.main()
