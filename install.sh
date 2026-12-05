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
npm link

echo
echo "==> Registering MCP server with Claude Code"
SERVER_PATH="$SCRIPT_DIR/dist/server.js"
# Full path to node: the Desktop app may not have Homebrew/nvm on its PATH.
NODE_BIN="$(command -v node)"
if command -v claude >/dev/null 2>&1; then
  # User scope, so the tools are available in every project (not just this folder).
  claude mcp remove -s local claude-account-switcher >/dev/null 2>&1 || true
  claude mcp remove -s user claude-account-switcher >/dev/null 2>&1 || true
  claude mcp add -s user claude-account-switcher -- "$NODE_BIN" "$SERVER_PATH"
  echo "   Registered with Claude Code (user scope)."
else
  # No `claude` CLI: add the entry to ~/.claude.json safely (backup + JSON merge),
  # instead of asking you to hand-edit the file.
  echo "   'claude' CLI not found; adding the entry to ~/.claude.json directly."
  python3 - "$NODE_BIN" "$SERVER_PATH" <<'PY'
import json, os, shutil, sys
p = os.path.expanduser("~/.claude.json")
d = {}
had_file = os.path.exists(p)
if had_file:
    shutil.copy2(p, p + ".bak-claude-account-switcher")
    try:
        d = json.load(open(p))
    except ValueError as e:
        sys.exit(f"   ~/.claude.json is not valid JSON ({e}); fix it first, then re-run.")
d.setdefault("mcpServers", {})["claude-account-switcher"] = {
    "type": "stdio", "command": sys.argv[1], "args": [sys.argv[2]], "env": {}}
tmp = p + ".tmp"
with open(tmp, "w") as f:
    json.dump(d, f, indent=2)
os.chmod(tmp, 0o600)
os.replace(tmp, p)
print("   Added" + (" (backup: ~/.claude.json.bak-claude-account-switcher)." if had_file else "."))
PY
fi
echo "   Restart Claude Code (Cmd+Q, reopen) to load it."

echo
echo "==> Done."
echo
echo "Next steps:"
echo "  1) Save the account you're signed into:"
echo "       claude-switch save work"
echo "  2) In Claude Code, sign in with your other account, then save it:"
echo "       claude-switch save personal"
echo "  3) Switch any time (closes and reopens the Claude app for you):"
echo "       claude-switch work"
echo "     Conversations and memory stay; only the login changes."
echo
echo "Inside Claude Code you can also ask: 'list my saved accounts'."
