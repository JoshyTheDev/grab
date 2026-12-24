#!/usr/bin/env python3
"""Generate the unsigned "Grab" Apple Shortcut. Usage: python3 shortcut/build.py

iOS refuses unsigned files, so the output must be signed before import (see README.md here).
"""
import plistlib
import uuid
from pathlib import Path

OBJ = "\ufffc"
actions = []


def add(name, **params):
    ident = str(uuid.uuid5(uuid.NAMESPACE_URL, f"xgrab/{len(actions)}")).upper()
    actions.append({"WFWorkflowActionIdentifier": f"is.workflow.actions.{name}",
                    "WFWorkflowActionParameters": {**params, "UUID": ident}})
    return ident


def out(ident, name):
    return {"Type": "ActionOutput", "OutputUUID": ident, "OutputName": name}


def var(name):
    return {"Type": "Variable", "VariableName": name}


def ref(token):
    return {"Value": token, "WFSerializationType": "WFTextTokenAttachment"}


def text(*parts):
    string, attachments = "", {}
    for part in parts:
        if isinstance(part, dict):
            attachments[f"{{{len(string)}, 1}}"] = part
            string += OBJ
        else:
            string += part
    return {"Value": {"string": string, "attachmentsByRange": attachments}, "WFSerializationType": "WFTextTokenString"}


HAS_VALUE, NO_VALUE, LACKS_TEXT, GREATER = 100, 101, 999, 2


class If:
    def __init__(self, token, condition, **extra):
        self.group = str(uuid.uuid5(uuid.NAMESPACE_URL, f"xgrab/if/{len(actions)}")).upper()
        self.start = {"WFInput": {"Type": "Variable", "Variable": ref(token)}, "WFCondition": condition, **extra}

    def __enter__(self):
        add("conditional", GroupingIdentifier=self.group, WFControlFlowMode=0, **self.start)
        return self

    def otherwise(self):
        add("conditional", GroupingIdentifier=self.group, WFControlFlowMode=1)

    def __exit__(self, *_):
        add("conditional", GroupingIdentifier=self.group, WFControlFlowMode=2)


def match(pattern, subject):
    return out(add("text.match", WFMatchTextPattern=pattern, WFMatchTextCaseSensitive=False, text=text(subject)), "Matches")


def first(token):
    return out(add("getitemfromlist", WFInput=ref(token), WFItemSpecifier="First Item"), "Item from List")


def fail(*message):
    add("alert", WFAlertActionTitle="Grab", WFAlertActionMessage=text(*message), WFAlertActionCancelButtonShown=False)
    add("exit")


# 1. Find the post in whatever was shared: a URL, or text containing one.
links = match(r"https?://(?:(?:www|mobile)\.)?(?:x|twitter)\.com/(?:i/(?:web/)?|[A-Za-z0-9_]+/)status/\d{1,22}(?:/video/\d{1,2})?",
              {"Type": "ExtensionInput"})
with If(links, NO_VALUE):
    fail("No X post link found. Share a post from X, or copy its link and run Grab again.")
post = first(links)
post_id = first(match(r"(?<=/status/)\d+", post))
wanted = match(r"(?<=/video/)\d+", post)

# 2. Same public resolver as the website.
response = out(add("downloadurl", WFURL=text("https://api.vxtwitter.com/Twitter/status/", post_id), WFHTTPMethod="GET"), "Contents of URL")
with If(out(add("gettext", WFTextActionText=text(response)), "Text"), LACKS_TEXT, WFConditionalActionString="mediaURLs"):
    fail("Could not look up this post. It may be private, deleted or age-restricted, or the vxTwitter lookup service may be down. Try again in a minute.")
media = out(add("getvalueforkey", WFInput=ref(response), WFGetDictionaryValueType="Value", WFDictionaryKey="mediaURLs"), "Dictionary Value")

# 3. Keep only MP4s on X's own CDN. This also drops photos in mixed posts.
videos = match(r"https://video\.twimg\.com/[^\s\"\\]+\.mp4[^\s\"\\]*", media)
with If(videos, NO_VALUE):
    fail("This post has no downloadable video.")
count = out(add("count", Input=ref(videos), WFCountType="Items"), "Count")

# 4. /video/N wins; otherwise ask only when there is more than one.
add("setvariable", WFVariableName="Choice", WFInput=ref(out(add("number", WFNumberActionNumber=1), "Number")))
with If(count, GREATER, WFNumberValue="1"):
    with If(wanted, HAS_VALUE) as branch:
        add("setvariable", WFVariableName="Choice", WFInput=ref(out(add("detect.number", WFInput=ref(wanted)), "Numbers")))
        with If(var("Choice"), GREATER, WFNumberValue=ref(count)):
            fail("That link asks for video ", var("Choice"), ", but this post has ", count, ".")
        branch.otherwise()
        loop = "8E0B7C52-6B0E-4C3E-9B51-7D1C0F7A4E10"
        add("repeat.each", GroupingIdentifier=loop, WFControlFlowMode=0, WFInput=ref(videos))
        add("gettext", WFTextActionText=text("Video ", var("Repeat Index")))
        labels = out(add("repeat.each", GroupingIdentifier=loop, WFControlFlowMode=2), "Repeat Results")
        picked = out(add("choosefromlist", WFInput=ref(labels), WFChooseFromListActionPrompt="Which video?"), "Chosen Item")
        add("setvariable", WFVariableName="Choice", WFInput=ref(out(add("detect.number", WFInput=ref(picked)), "Numbers")))

# 5. Straight from X's CDN to Photos. If either step fails iOS stops here and shows
#    its own error, so the notification only ever appears after a real save.
url = out(add("getitemfromlist", WFInput=ref(videos), WFItemSpecifier="Item At Index", WFItemIndex=ref(var("Choice"))), "Item from List")
movie = out(add("downloadurl", WFURL=text(url), WFHTTPMethod="GET"), "Contents of URL")
add("savetocameraroll", WFInput=ref(movie))
add("notification", WFNotificationActionTitle="Grab", WFNotificationActionBody="Video saved to Photos.", WFNotificationActionSound=False)

workflow = {
    "WFWorkflowName": "Grab by Astronode",
    "WFWorkflowClientVersion": "1417.1",
    "WFWorkflowMinimumClientVersion": 1113,
    "WFWorkflowMinimumClientVersionString": "1113",
    "WFWorkflowIcon": {"WFWorkflowIconStartColor": 255, "WFWorkflowIconGlyphNumber": 61460},
    "WFWorkflowTypes": ["ActionExtension"],
    "WFWorkflowInputContentItemClasses": ["WFURLContentItem", "WFStringContentItem", "WFSafariWebPageContentItem"],
    "WFWorkflowOutputContentItemClasses": [],
    "WFWorkflowNoInputBehavior": {"Name": "WFWorkflowNoInputBehaviorGetClipboard", "Parameters": {}},
    "WFWorkflowHasShortcutInputVariables": True,
    "WFWorkflowHasOutputFallback": False,
    "WFWorkflowImportQuestions": [],
    "WFQuickActionSurfaces": [],
    "WFWorkflowActions": actions,
}

if __name__ == "__main__":
    target = Path(__file__).with_name("grab.unsigned.shortcut")
    target.write_bytes(plistlib.dumps(workflow, fmt=plistlib.FMT_XML))
    print(f"Wrote {target.name}: {len(actions)} actions")
