#!/usr/bin/env bash
# Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
# Licensed under the MIT License. See LICENSE in the project root for details.
# SPDX-License-Identifier: MIT

# Creates all icon files in images/ from app-icon.png (the only source of the icon).
# Needs ImageMagick ("convert" or "magick"). Run it with: npm run icons
set -euo pipefail

cd "$(dirname "$0")/.."

if command -v magick >/dev/null 2>&1; then
  IM=(magick)
elif command -v convert >/dev/null 2>&1; then
  IM=(convert)
else
  echo "ImageMagick is missing. Install it first (for example: sudo apt-get install imagemagick)." >&2
  exit 1
fi

mkdir -p images
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# An image without transparency has a white background. Make the outer white area transparent, so
# the icon looks right in dark themes. White parts inside the icon stay.
if [ "$("${IM[@]}" app-icon.png -format '%[opaque]' info: | tr '[:upper:]' '[:lower:]')" = "true" ]; then
  # The mask: outer area black, icon white, made a little smaller to remove the light edge.
  "${IM[@]}" app-icon.png -bordercolor white -border 1 -fuzz 25% -fill magenta \
    -draw 'color 0,0 floodfill' -shave 1x1 -fuzz 0% -fill white +opaque magenta \
    -fill black -opaque magenta -colorspace gray -morphology Erode Disk:1.5 -blur 0x0.7 \
    "$work/mask.png"
  "${IM[@]}" app-icon.png "$work/mask.png" -alpha off -compose CopyOpacity -composite \
    "PNG32:$work/icon.png"
else
  cp app-icon.png "$work/icon.png"
fi

for size in 128 256 512; do
  "${IM[@]}" "$work/icon.png" -background none -resize "${size}x${size}" -strip \
    "PNG32:images/icon-${size}.png"
done
# Marketplace and extension list icon (package.json "icon")
cp images/icon-256.png images/icon.png
echo "Icons written to images/"
