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
# The tile runs from a lighter shade at the top to a darker one at the bottom.
TOP = (58, 134, 255)
BOTTOM = (33, 94, 214)
WHITE = (255, 255, 255)
# The browser stores ask for a 128 px icon with transparent padding around the
# artwork: 96 px wide for a square shape. The smaller sizes fill their canvas.
FULL_WIDTH = 0.88  # how much of the canvas the tile spans when drawn at full size
ARTWORK_WIDTH = {128: 96 / 128}


def draw_tile(size: int) -> tuple[Image.Image, float]:
    """The rounded tile both sibling extensions share, and how much the artwork is shrunk."""
    big = size * SCALE
    shrink = ARTWORK_WIDTH.get(size, FULL_WIDTH) / FULL_WIDTH
    shade = Image.new("RGBA", (big, big))
    lines = ImageDraw.Draw(shade)
    for y in range(big):
        mix = y / (big - 1)
        colour = tuple(round(TOP[i] + (BOTTOM[i] - TOP[i]) * mix) for i in range(3))
        lines.line([(0, y), (big, y)], fill=(*colour, 255))
    low, high = big * (0.5 - 0.44 * shrink), big * (0.5 + 0.44 * shrink)
    mask = Image.new("L", (big, big), 0)
    ImageDraw.Draw(mask).rounded_rectangle((low, low, high, high), radius=big * 0.21 * shrink, fill=255)
    image = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    image.paste(shade, (0, 0), mask)
    return image, shrink


def draw_icon(size: int) -> Image.Image:
    """A ring with a dot, the shape the service worker draws for each mode, on the tile."""
    image, shrink = draw_tile(size)
    big = image.width
    draw = ImageDraw.Draw(image)
    center = big / 2
    width = round(big * 0.085 * shrink)
    edge = big * 0.235 * shrink + width / 2
    draw.ellipse((center - edge, center - edge, center + edge, center + edge), outline=(*WHITE, 255), width=width)
    dot = big * 0.095 * shrink
    draw.ellipse((center - dot, center - dot, center + dot, center + dot), fill=(*WHITE, 255))
    return image.resize((size, size), Image.LANCZOS)


def main() -> None:
    ICONS.mkdir(parents=True, exist_ok=True)
    for size in SIZES:
        draw_icon(size).save(ICONS / f"icon-{size}.png", optimize=True)
        print(f"wrote extension/icons/icon-{size}.png")


if __name__ == "__main__":
    main()
