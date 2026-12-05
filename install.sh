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
echo "==> Usage tracking (5-hour and weekly limits)"
# Claude Code gives its status line the usage numbers; ours saves them per account
# for the menu bar app. Only set if you don't already have a status line.
python3 - "$NODE_BIN" "$SCRIPT_DIR/dist/cli.js" <<'PY'
import json, os, shutil, sys
p = os.path.expanduser("~/.claude/settings.json")
cmd = f'"{sys.argv[1]}" "{sys.argv[2]}" statusline'
d = {}
if os.path.exists(p):
    try:
        d = json.load(open(p))
    except ValueError:
        sys.exit("   ~/.claude/settings.json isn't valid JSON; skipped. Fix it and run ./install.sh again.")
cur = d.get("statusLine")
ours = isinstance(cur, dict) and str(cur.get("command", "")).endswith(" statusline") and "cli.js" in str(cur.get("command", ""))
if cur and not ours:
    print("   You already have a status line, so it was left alone.")
    print("   To track usage too, have your status line script pass its input on, e.g.:")
    print("     input=$(cat)")
    print(f"     echo \"$input\" | {cmd} >/dev/null")
    sys.exit(0)
if cur and cur.get("command") == cmd:
    print("   Already set.")
    sys.exit(0)
if os.path.exists(p):
    shutil.copy2(p, p + ".bak-claude-account-switcher")
d["statusLine"] = {"type": "command", "command": cmd}
os.makedirs(os.path.dirname(p), exist_ok=True)
tmp = p + ".tmp"
with open(tmp, "w") as f:
    json.dump(d, f, indent=2)
os.replace(tmp, p)
print("   Set Claude Code's status line (backup: ~/.claude/settings.json.bak-claude-account-switcher).")
PY

echo
echo "==> Menu bar app"
SUPPORT="$HOME/Library/Application Support/ClaudeAccountSwitcher"
MENU_APP="$HOME/Applications/Claude Account Switcher.app"
mkdir -p "$SUPPORT"
# Tells the menu bar app where node and the CLI are (it has no shell PATH).
python3 - "$NODE_BIN" "$SCRIPT_DIR/dist/cli.js" "$SUPPORT/menubar.json" <<'PY'
import json, os, sys
tmp = sys.argv[3] + ".tmp"
json.dump({"node": sys.argv[1], "cli": sys.argv[2]}, open(tmp, "w"))
os.chmod(tmp, 0o600)
os.replace(tmp, sys.argv[3])
PY
if xcrun --find swiftc >/dev/null 2>&1; then
  osascript -e 'if application id "io.github.mannudev97.claude-account-switcher" is running then tell application id "io.github.mannudev97.claude-account-switcher" to quit' >/dev/null 2>&1 || true
  if "$SCRIPT_DIR/menubar/build.sh" "$MENU_APP" >/dev/null; then
    open "$MENU_APP"
    echo "   Installed: ~/Applications/Claude Account Switcher.app (look for the icon in the menu bar)."
  else
    echo "   Couldn't build the menu bar app; the CLI works without it."
  fi
else
  echo "   Skipped: needs Apple's command line tools (run: xcode-select --install, then ./install.sh again)."
  echo "   The CLI works without it."
fi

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
