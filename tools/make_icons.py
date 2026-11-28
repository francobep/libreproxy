#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 The LibreProxy authors
"""Regenerates the PNG icons in extension/icons.

The icons are drawn by this script rather than kept as opaque artwork, so
their origin is as checkable as the rest of the project. It is the only tool
here that needs a third-party package (Pillow), and it only runs when the
icon design changes; the generated files are committed.
"""

from pathlib import Path

from PIL import Image, ImageDraw

ICONS = Path(__file__).resolve().parent.parent / "extension" / "icons"
SIZES = (16, 32, 48, 128)
SCALE = 8  # draw large, then downsample for smooth edges
COLOR = (47, 128, 237, 255)
# The browser stores ask for a 128 px icon with transparent padding around the
# artwork: about 112 px wide for a round shape. The smaller sizes fill their canvas.
FULL_WIDTH = 0.89  # how much of the canvas the ring spans when drawn at full size
ARTWORK_WIDTH = {128: 112 / 128}


def draw_icon(size: int) -> Image.Image:
    """A ring with a dot: the same shape the service worker draws per profile."""
    big = size * SCALE
    image = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    shrink = ARTWORK_WIDTH.get(size, FULL_WIDTH) / FULL_WIDTH
    center = big / 2
    radius = big * 0.38 * shrink
    width = round(big * 0.13 * shrink)
    edge = radius + width / 2
    draw.ellipse((center - edge, center - edge, center + edge, center + edge), outline=COLOR, width=width)
    dot = big * 0.17 * shrink
    draw.ellipse((center - dot, center - dot, center + dot, center + dot), fill=COLOR)
    return image.resize((size, size), Image.LANCZOS)


def main() -> None:
    ICONS.mkdir(parents=True, exist_ok=True)
    for size in SIZES:
        draw_icon(size).save(ICONS / f"icon-{size}.png", optimize=True)
        print(f"wrote extension/icons/icon-{size}.png")


if __name__ == "__main__":
    main()
