#!/usr/bin/env python3
"""Applica la firma manuale SOLO al target Release dell'app (504EC3181FED79650016851F),
lasciando intatti i target Swift Package Manager (Capacitor_Capacitor, ecc.)."""

import os
import re

pbx_path = "ios/App/App.xcodeproj/project.pbxproj"
with open(pbx_path, "r", encoding="utf-8") as f:
    txt = f.read()

team_id = os.environ["TEAM_ID"]
profile_name = os.environ["PROFILE_NAME"]

pattern = re.compile(
    r"(504EC3181FED79650016851F /\* Release \*/ = \{[\s\S]*?buildSettings = \{)([\s\S]*?)(\};)"
)

def repl(m):
    head, body, tail = m.group(1), m.group(2), m.group(3)
    body = re.sub(r"\n\s*CODE_SIGN_STYLE = .*?;", "", body)
    body = re.sub(r"\n\s*DEVELOPMENT_TEAM = .*?;", "", body)
    body = re.sub(r"\n\s*PROVISIONING_PROFILE_SPECIFIER = .*?;", "", body)
    body = re.sub(r'\n\s*"?CODE_SIGN_IDENTITY(?:\[sdk=iphoneos\*\])?"? = .*?;', "", body)
    inject = (
        f'\n\t\t\t\tCODE_SIGN_STYLE = Manual;'
        f'\n\t\t\t\tDEVELOPMENT_TEAM = "{team_id}";'
        f'\n\t\t\t\tPROVISIONING_PROFILE_SPECIFIER = "{profile_name}";'
        f'\n\t\t\t\t"CODE_SIGN_IDENTITY[sdk=iphoneos*]" = "Apple Distribution";'
        f'\n\t\t\t\tCODE_SIGN_IDENTITY = "Apple Distribution";'
    )
    return head + inject + body + tail

new_txt, count = pattern.subn(repl, txt, count=1)
if count != 1:
    raise RuntimeError(f"Impossibile aggiornare Release config in project.pbxproj (count={count})")

with open(pbx_path, "w", encoding="utf-8") as f:
    f.write(new_txt)

print(f"Updated Release signing settings for App target only (team={team_id}, profile={profile_name}).")
