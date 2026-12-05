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
npm install

echo "==> Building TypeScript"
npm run build

echo "==> Linking CLI globally (claude-switch)"
npm link

echo
echo "==> Registering MCP server with Claude Code"
SERVER_PATH="$SCRIPT_DIR/dist/server.js"
if command -v claude >/dev/null 2>&1; then
  claude mcp remove claude-account-switcher 2>/dev/null || true
  claude mcp add claude-account-switcher -- node "$SERVER_PATH"
  echo "   Registered with Claude Code CLI."
else
  echo "   'claude' CLI not found. Add this manually to ~/.claude.json mcpServers:"
  cat <<JSON

  "claude-account-switcher": {
    "command": "node",
    "args": ["$SERVER_PATH"]
  }

JSON
fi

echo
echo "==> Done."
echo
echo "Next steps:"
echo "  1) Save the account you're signed into:"
echo "       claude-switch save work"
echo "  2) In Claude Code, sign in with your other account, then save it:"
echo "       claude-switch save personal"
echo "  3) Switch any time (quit Claude Code first, reopen after):"
echo "       claude-switch use work"
echo "     Conversations and memory stay; only the login changes."
echo
echo "Inside Claude Code you can also ask: 'list my saved accounts'."
