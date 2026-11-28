#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 The LibreProxy authors
"""Builds the release archive: dist/libreproxy-<version>.zip.

The archive is the extension/ folder and nothing else, with no build step in
between. It is reproducible: the same commit gives the same bytes on any
machine, so anyone can rebuild a release and compare checksums.

    python3 tools/package.py            # writes the zip and dist/SHA256SUMS
    python3 tools/package.py --notes    # also writes dist/NOTES.md for the release page

What makes it reproducible: entries are sorted, every timestamp is the zip
epoch, permissions are fixed and nothing is compressed (so the result does not
depend on the zlib version at hand).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXTENSION = ROOT / "extension"
DIST = ROOT / "dist"
NAME = "libreproxy"
REPOSITORY = "francobep/libreproxy"

ZIP_EPOCH = (1980, 1, 1, 0, 0, 0)
REGULAR_FILE = 0o100644 << 16  # -rw-r--r--, as a Unix zip stores it


def extension_files() -> list[Path]:
    return sorted(path for path in EXTENSION.rglob("*") if path.is_file())


def build(target: Path) -> None:
    with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_STORED) as archive:
        for path in extension_files():
            info = zipfile.ZipInfo(path.relative_to(EXTENSION).as_posix(), date_time=ZIP_EPOCH)
            info.create_system = 3  # Unix, whatever the build machine is
            info.external_attr = REGULAR_FILE
            info.compress_type = zipfile.ZIP_STORED
            archive.writestr(info, path.read_bytes())


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def changelog_section(version: str) -> str:
    """The body of the CHANGELOG.md section for `version` ('' when there is none)."""
    text = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    match = re.search(rf"^## \[{re.escape(version)}\][^\n]*\n(.*?)(?=^## \[|\Z)", text, re.MULTILINE | re.DOTALL)
    return match.group(1).strip() if match else ""


def release_notes(version: str, archive: Path, digest: str) -> str:
    return "\n".join(
        [
            changelog_section(version) or f"See CHANGELOG.md for what changed in {version}.",
            "",
            "## Verifying this release",
            "",
            f"`{archive.name}` is the `extension/` folder of this tag, byte for byte.",
            "",
            "```sh",
            f"sha256sum {archive.name}   # {digest}",
            f"gh attestation verify {archive.name} --repo {REPOSITORY}   # built by this repository's workflow",
            f"git checkout v{version} && python3 tools/package.py   # rebuild it yourself: same checksum",
            "```",
            "",
        ]
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--notes", action="store_true", help="also write dist/NOTES.md")
    args = parser.parse_args()

    version = json.loads((EXTENSION / "manifest.json").read_text(encoding="utf-8"))["version"]
    DIST.mkdir(exist_ok=True)
    archive = DIST / f"{NAME}-{version}.zip"
    build(archive)
    digest = sha256(archive)
    (DIST / "SHA256SUMS").write_text(f"{digest}  {archive.name}\n", encoding="utf-8")
    if args.notes:
        (DIST / "NOTES.md").write_text(release_notes(version, archive, digest), encoding="utf-8")

    print(f"{digest}  dist/{archive.name}  ({len(extension_files())} files, {archive.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
