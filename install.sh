#!/usr/bin/env bash
# Installer for claude-account-switcher on macOS.
# Builds the server + CLI, links `claude-switch` globally,
# and registers the MCP server with Claude Code.

set -euo pipefail

if [[ "$(uname)" != "Darwin" ]]; then
  echo "This tool is macOS only." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "==> Installing dependencies"
npm ci

echo "==> Building TypeScript"
npm run build

echo "==> Linking CLI globally (claude-switch)"
npm link --no-package-lock

echo
# MCP registration, usage status line and menu bar app (same as after npm install -g).
node "$SCRIPT_DIR/dist/cli.js" setup
