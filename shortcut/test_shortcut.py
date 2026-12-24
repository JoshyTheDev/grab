#!/usr/bin/env python3
"""Run the generated Shortcut in a tiny interpreter. Checks logic and wiring, not iOS itself.

python3 shortcut/test_shortcut.py          mocked resolver
python3 shortcut/test_shortcut.py --live URL  real resolver and CDN
"""
import json
import plistlib
import re
import sys
import unittest
import urllib.request
from pathlib import Path

FLOW = plistlib.loads(Path(__file__).with_name("grab.unsigned.shortcut").read_bytes())["WFWorkflowActions"]


def run(shared, fetch, choose=None):
    outputs, variables, log, loops = {}, {}, [], []

    def token(t):
        if t["Type"] == "ExtensionInput":
            return [shared]
        return variables[t["VariableName"]] if t["Type"] == "Variable" else outputs[t["OutputUUID"]]

    def string(v):
        if isinstance(v, str):
            return v
        s, spots = v["Value"]["string"], v["Value"]["attachmentsByRange"]
        for key in sorted(spots, key=lambda k: -int(k[1:].split(",")[0])):
            at = int(key[1:].split(",")[0])
            assert s[at] == "\ufffc"
            s = s[:at] + "\n".join(x if isinstance(x, str) else json.dumps(x) for x in map(lambda x: str(x) if isinstance(x, int) else x, token(spots[key]))) + s[at + 1:]
        return s

    def items(v):
        return token(v["Value"])

    def jump(start, modes):
        group = FLOW[start]["WFWorkflowActionParameters"]["GroupingIdentifier"]
        return next(i for i in range(start + 1, len(FLOW)) if FLOW[i]["WFWorkflowActionParameters"].get("GroupingIdentifier") == group and FLOW[i]["WFWorkflowActionParameters"]["WFControlFlowMode"] in modes)

    pc = 0
    while pc < len(FLOW):
        name = FLOW[pc]["WFWorkflowActionIdentifier"].removeprefix("is.workflow.actions.")
        p = FLOW[pc]["WFWorkflowActionParameters"]
        result = []
        if name == "text.match":
            result = [m.group(0) for m in re.finditer(p["WFMatchTextPattern"], string(p["text"]), re.I)]
        elif name == "getitemfromlist":
            index = 1 if p["WFItemSpecifier"] == "First Item" else int(items(p["WFItemIndex"])[0])
            result = [items(p["WFInput"])[index - 1]]
        elif name == "conditional":
            mode = p["WFControlFlowMode"]
            if mode == 0:
                value, code = token(p["WFInput"]["Variable"]["Value"]), p["WFCondition"]
                if code == 2:
                    limit = p["WFNumberValue"]
                    ok = int(value[0]) > int(limit if isinstance(limit, str) else items(limit)[0])
                else:
                    ok = {100: bool(value), 101: not value, 999: p.get("WFConditionalActionString", "") not in "".join(map(str, value))}[code]
                if not ok:
                    pc = jump(pc, (1, 2))
            elif mode == 1:
                pc = jump(pc, (2,))
        elif name == "repeat.each":
            if p["WFControlFlowMode"] == 0:
                loops.append({"start": pc, "left": len(items(p["WFInput"])), "results": []})
                variables["Repeat Index"] = [1]
            else:
                loop = loops[-1]
                loop["results"] += last
                if variables["Repeat Index"][0] < loop["left"]:
                    variables["Repeat Index"] = [variables["Repeat Index"][0] + 1]
                    pc = loop["start"]
                else:
                    result = loops.pop()["results"]
        elif name == "downloadurl":
            log.append(("get", string(p["WFURL"])))
            result = [fetch(string(p["WFURL"]))]
        elif name == "gettext":
            result = [string(p["WFTextActionText"])]
        elif name == "getvalueforkey":
            result = items(p["WFInput"])[0][p["WFDictionaryKey"]]
        elif name == "count":
            result = [len(items(p["Input"]))]
        elif name == "number":
            result = [p["WFNumberActionNumber"]]
        elif name == "detect.number":
            result = [int(re.search(r"\d+", str(items(p["WFInput"])[0])).group())]
        elif name == "setvariable":
            variables[p["WFVariableName"]] = items(p["WFInput"])
        elif name == "choosefromlist":
            log.append(("choose", items(p["WFInput"])))
            result = [items(p["WFInput"])[choose - 1]]
        elif name == "alert":
            log.append(("alert", string(p["WFAlertActionMessage"])))
        elif name == "exit":
            break
        elif name == "savetocameraroll":
            log.append(("saved", items(p["WFInput"])[0]))
        elif name == "notification":
            log.append(("notified", p["WFNotificationActionBody"]))
        else:
            raise AssertionError(f"unknown action {name}")
        outputs[p["UUID"]] = last = result
        pc += 1
    return log


ONE, TWO = "https://video.twimg.com/a/vid/1280x720/one.mp4?tag=12", "https://video.twimg.com/a/vid/1280x720/two.mp4"
LINK = "https://x.com/some_user/status/1234567890123456789"


def resolver(*urls):
    return lambda url: {"mediaURLs": list(urls)} if "vxtwitter" in url else f"bytes:{url}"


class ShortcutTest(unittest.TestCase):
    def saved(self, log):
        self.assertEqual(log[-1], ("notified", "Video saved to Photos."))
        return next(v for k, v in log if k == "saved")

    def test_accepted_inputs(self):
        for shared in (LINK + "?s=46", f"Look at this {LINK}?s=20 wow", LINK.replace("x.com", "twitter.com"), "https://x.com/i/status/1234567890123456789", "https://mobile.twitter.com/a/status/1234567890123456789"):
            log = run(shared, resolver(ONE))
            self.assertEqual(log[0], ("get", "https://api.vxtwitter.com/Twitter/status/1234567890123456789"))
            self.assertEqual(self.saved(log), f"bytes:{ONE}")

    def test_attachment_selection(self):
        self.assertEqual(self.saved(run(LINK + "/video/2?s=46", resolver(ONE, TWO))), f"bytes:{TWO}")
        log = run(LINK, resolver(ONE, TWO), choose=2)
        self.assertIn(("choose", ["Video 1", "Video 2"]), log)
        self.assertEqual(self.saved(log), f"bytes:{TWO}")
        self.assertEqual(run(LINK + "/video/3", resolver(ONE, TWO))[-1], ("alert", "That link asks for video 3, but this post has 2."))

    def test_photos_are_ignored(self):
        self.assertEqual(self.saved(run(LINK + "/video/2", resolver("https://pbs.twimg.com/media/a.jpg", ONE))), f"bytes:{ONE}")

    def test_errors_stop_before_saving(self):
        for shared, fetch, words in (("https://example.org", None, "No X post link"), ("https://notx.com/a/status/1", None, "No X post link"),
                                     (LINK, lambda _: "<html>redirect</html>", "Could not look up"), (LINK, resolver(), "no downloadable video"),
                                     (LINK, resolver("https://evil.example/a.mp4"), "no downloadable video")):
            kind, message = run(shared, fetch)[-1]
            self.assertEqual(kind, "alert")
            self.assertIn(words, message)


if __name__ == "__main__":
    if "--live" in sys.argv:
        def fetch(url):
            request = urllib.request.Request(url, headers={"User-Agent": "BackgroundShortcutRunner/3607 CFNetwork/1568 Darwin/24.0.0"})
            body = urllib.request.urlopen(request).read()
            return json.loads(body) if "vxtwitter" in url else f"{len(body)} bytes, mp4={body[4:8] == b'ftyp'}"
        for step in run(sys.argv[-1], fetch):
            print(*step)
    else:
        unittest.main()
