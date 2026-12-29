#!/usr/bin/env bash
# Renders the mini app icon and splash image (public/app-icon.png, public/splash.png) from the SVGs next to
# this script: the `#tag` mark of app/icon.svg. Run once after changing an SVG, then commit the PNGs.
# Needs rsvg-convert (librsvg) and Python 3 with Pillow. The icon must have no alpha channel (Farcaster
# manifest rule), so the PNGs are flattened to RGB; lib/__tests__/farcaster-manifest.test.ts checks this.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
public="$(cd "$here/../../public" && pwd)"

flatten='
import io, sys
from PIL import Image
Image.open(io.BytesIO(sys.stdin.buffer.read())).convert("RGB").save(sys.argv[1], optimize=True)
print(sys.argv[1])
'

# -P: do not put the current directory on the module path.
rsvg-convert -w 1024 -h 1024 "$here/app-icon.svg" | python3 -P -c "$flatten" "$public/app-icon.png"
rsvg-convert -w 200 -h 200 "$here/splash.svg" | python3 -P -c "$flatten" "$public/splash.png"
