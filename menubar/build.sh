#!/usr/bin/env bash
# Builds the menu bar app from main.swift into the given .app path.
#   menubar/build.sh "$HOME/Applications/Claude Account Switcher.app"
# Built on your own Mac (no download), ad-hoc signed, so Gatekeeper doesn't block it.
set -euo pipefail
APP="${1:?usage: build.sh <path/to/App.app>}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VERSION="$(node -p "require('$HERE/../package.json').version")"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

xcrun swiftc -O -swift-version 5 -target "$(uname -m)-apple-macos13.0" \
  -o "$TMP/ClaudeAccountSwitcher" "$HERE/main.swift"

mkdir -p "$TMP/App.app/Contents/MacOS"
mv "$TMP/ClaudeAccountSwitcher" "$TMP/App.app/Contents/MacOS/"
cat > "$TMP/App.app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Claude Account Switcher</string>
  <key>CFBundleIdentifier</key><string>io.github.mannudev97.claude-account-switcher</string>
  <key>CFBundleExecutable</key><string>ClaudeAccountSwitcher</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>NSAppleEventsUsageDescription</key><string>Used to close and reopen the Claude app when you switch accounts.</string>
</dict></plist>
PLIST
codesign --force --sign - "$TMP/App.app" >/dev/null 2>&1 || { echo "codesign failed" >&2; exit 1; }

mkdir -p "$(dirname "$APP")"
rm -rf "$APP"
mv "$TMP/App.app" "$APP"
echo "$APP"
