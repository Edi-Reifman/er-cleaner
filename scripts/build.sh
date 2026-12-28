#!/bin/bash
# Собирает ER Cleaner.app в указанную папку (по умолчанию build). Подпись ставит install.sh.
set -euo pipefail
OUT="${1:-$(cd "$(dirname "$0")/.." && pwd)/build}"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
cd "$(dirname "$0")/../src"
APP="$OUT/ER Cleaner.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
xcrun clang -O2 -fobjc-arc -mmacosx-version-min=11.0 main.m stats.m tools.m core.c \
  -framework Cocoa -framework WebKit -framework IOKit -framework ServiceManagement \
  -framework CoreServices -framework CoreGraphics -framework ImageIO -framework UserNotifications \
  -o "$APP/Contents/MacOS/ERCleaner"
cp Info.plist "$APP/Contents/Info.plist"
cp index.html widget.html style.css home.css logic.js ui.js home.js AppIcon.icns "$APP/Contents/Resources/"
xattr -cr "$APP"
