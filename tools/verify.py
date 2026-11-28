#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 The LibreProxy authors
"""Compares a copy of the extension with the source in this checkout.

Point it at a release zip, or at the folder a browser installed, to confirm
that what runs is exactly the extension/ folder you are looking at:

    git checkout v1.2.3
    python3 tools/verify.py libreproxy-1.2.3.zip
    python3 tools/verify.py ~/.config/google-chrome/Default/Extensions/<id>/1.2.3_0

A browser store adds two things to what it installs, and only those are
tolerated: a _metadata/ folder with its own signatures, and the "update_url"
and "key" entries in manifest.json. Any other difference is reported.
"""

from __future__ import annotations

import argparse
import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXTENSION = ROOT / "extension"
STORE_FOLDER = "_metadata/"
STORE_MANIFEST_KEYS = ("update_url", "key")


def read_folder(folder: Path) -> dict[str, bytes]:
    return {
        path.relative_to(folder).as_posix(): path.read_bytes() for path in sorted(folder.rglob("*")) if path.is_file()
    }


def read_zip(archive: Path) -> dict[str, bytes]:
    with zipfile.ZipFile(archive) as source:
        return {info.filename: source.read(info) for info in source.infolist() if not info.is_dir()}


def same_manifest(ours: bytes, theirs: bytes) -> bool:
    """True when the manifests match once the entries a store adds are set aside."""
    try:
        mine, other = json.loads(ours), json.loads(theirs)
    except ValueError:
        return False
    for key in STORE_MANIFEST_KEYS:
        other.pop(key, None)
    return mine == other


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("copy", type=Path, help="a release zip or an installed extension folder")
    args = parser.parse_args()

    if not args.copy.exists():
        print(f"not found: {args.copy}", file=sys.stderr)
        return 2
    ours = read_folder(EXTENSION)
    theirs = read_folder(args.copy) if args.copy.is_dir() else read_zip(args.copy)
    theirs = {name: data for name, data in theirs.items() if not name.startswith(STORE_FOLDER)}

    problems = []
    for name in sorted(set(ours) | set(theirs)):
        if name not in theirs:
            problems.append(f"missing from the copy: {name}")
        elif name not in ours:
            problems.append(f"not in the source:     {name}")
        elif ours[name] != theirs[name]:
            if name == "manifest.json" and same_manifest(ours[name], theirs[name]):
                continue
            problems.append(f"different content:     {name}")

    for problem in problems:
        print(problem)
    if problems:
        print(f"\n{len(problems)} difference(s): this copy is NOT the source in {EXTENSION}")
        return 1
    print(f"Identical: all {len(ours)} files match {EXTENSION}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
