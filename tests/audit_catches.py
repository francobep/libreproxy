#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 The LibreProxy authors
"""Checks that the audit catches what it says it catches.

tools/audit.py is the project's tripwire: a change that widens what the
extension can do must fail it. This script makes such changes to a throwaway
copy of the project, one at a time, and expects the audit to fail each time.
A change that slips through means the audit has a hole, and this script
fails. Standard library only.

    python3 tests/audit_catches.py
"""

from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
COPIED = ("extension", "tools", "docs", "LICENSE", "CHANGELOG.md", "package.json")

# A line added to the end of a script, and what it would be a way to do.
ADDED_TO_A_SCRIPT = {
    "new RTCPeerConnection();": "open a WebRTC connection",
    "new webkitRTCPeerConnection();": "open a WebRTC connection under its old name",
    "new WebSocket('wss://outside.example');": "open a socket",
    "navigator.sendBeacon('https://outside.example');": "send a beacon",
    "fetch('https://outside.example');": "make a request",
    "open('https://outside.example');": "open a window",
    "window.open('https://outside.example');": "open a window",
    "location = 'https://outside.example';": "send the page elsewhere",
    "window.location = 'https://outside.example';": "send the page elsewhere",
    "location.assign('https://outside.example');": "send the page elsewhere",
    "navigation.navigate('https://outside.example');": "send the page elsewhere",
    "document.querySelector('a').href = 'https://outside.example';": "repoint a link",
    "document.querySelector('a').setAttribute('href', 'https://outside.example');": "repoint a link",
    "document.createElement('a');": "make a link without link()",
    "link('https://outside.example', 'somewhere');": "link to an address that is not in the list",
    "import { link as outside } from '../lib/dom.js';": "import link() under another name",
    "import * as everything from '../lib/dom.js';": "import link() wholesale",
    "const make = link;": "hand link() around under another name",
    "const table = { go: link };": "hand link() around under another name",
    "run([link]);": "hand link() around under another name",
    "const LINKS = { help: 'https://outside.example' };": "keep a second list of addresses",
    "const browser = chrome;": "reach the extension API under another name",
    "chrome['tabs'].create({});": "reach the extension API by a computed name",
    "const { tabs } = chrome;": "reach the extension API by taking it apart",
    "chrome.tabs.create({});": "use an extension API that is not in the policy",
    "chrome.storage.sync.set({});": "put settings in synced storage",
    "document.body.innerHTML = '<b>markup</b>';": "build markup from a string",
    "eval('1');": "run code from a string",
    "import('./other.js');": "load a module at run time",
    "localStorage.setItem('a', 'b');": "keep data outside chrome.storage",
}

# A replacement in a named file, and what it would be a way to do.
REPLACED_IN_A_FILE = (
    ("extension/lib/links.js", "'https://", "'https:' + '//", "hide an address from the list of links"),
    ("extension/lib/links.js", "});", "  extra: 'https://outside.example',\n});", "add an address to link to"),
    ("extension/manifest.json", '"storage"', '"storage", "tabs"', "ask for one more permission"),
    ("extension/manifest.json", "default-src 'none'", "default-src 'self'", "loosen the content security policy"),
    ("docs/PERMISSIONS.md", "`storage.local.set`", "`storage.local.put`", "let the permissions page fall out of step"),
)


def audit_fails(copy: Path) -> bool:
    done = subprocess.run([sys.executable, "tools/audit.py"], cwd=copy, capture_output=True, text=True)
    return done.returncode != 0


def main() -> int:
    slipped = []
    with tempfile.TemporaryDirectory() as folder:
        copy = Path(folder)
        for name in COPIED:
            source = ROOT / name
            if source.is_dir():
                shutil.copytree(source, copy / name, ignore=shutil.ignore_patterns("__pycache__"))
            else:
                shutil.copy2(source, copy / name)
        if audit_fails(copy):
            print("The audit fails on the unchanged project; run tools/audit.py first.")
            return 1

        script = max((copy / "extension").rglob("*.js"), key=lambda path: (path.stat().st_size, path.name))
        original = script.read_text(encoding="utf-8")
        for line, meaning in ADDED_TO_A_SCRIPT.items():
            script.write_text(f"{original}\n{line}\n", encoding="utf-8")
            caught = audit_fails(copy)
            print(f"  {'ok  ' if caught else 'FAIL'} the audit stops an attempt to {meaning}: {line}")
            if not caught:
                slipped.append(line)
        script.write_text(original, encoding="utf-8")

        for name, old, new, meaning in REPLACED_IN_A_FILE:
            path = copy / name
            original = path.read_text(encoding="utf-8")
            if old not in original:
                print(f"  FAIL {name} no longer contains {old!r}; update this test")
                slipped.append(name)
                continue
            path.write_text(original.replace(old, new, 1), encoding="utf-8")
            caught = audit_fails(copy)
            print(f"  {'ok  ' if caught else 'FAIL'} the audit stops an attempt to {meaning} ({name})")
            if not caught:
                slipped.append(f"{name}: {meaning}")
            path.write_text(original, encoding="utf-8")

    if slipped:
        print(f"\n{len(slipped)} change(s) slipped past the audit")
        return 1
    print("\nThe audit caught every change")
    return 0


if __name__ == "__main__":
    sys.exit(main())
