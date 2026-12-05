#!/usr/bin/env bash
# Sandbox tests for claude-account-switcher.
# Runs the built CLI and MCP server against a throwaway HOME and a fake
# `security` command, so your real ~/.claude and Keychain are never touched.
#
#   npm run build && ./test/run.sh
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$(mktemp -d "${TMPDIR:-/tmp}/cas-test.XXXXXX")"
export HOME="$T/home" FAKE_KC="$T/kc" CAS_SECURITY_BIN="$ROOT/test/fake-security"
# Never touch the real Claude app: app control goes to fakes too.
export FAKE_APP="$T/app" CAS_OSASCRIPT_BIN="$ROOT/test/fake-osascript" CAS_OPEN_BIN="$ROOT/test/fake-open"
mkdir -p "$HOME/.claude/projects/-Users-me-app/memory" "$HOME/.claude/sessions" "$FAKE_KC" "$FAKE_APP"
chmod +x "$CAS_SECURITY_BIN"
STORE="$HOME/Library/Application Support/ClaudeAccountSwitcher"
PASS=0 FAIL=0

cs() { node "$ROOT/dist/cli.js" "$@" 2>&1; }
ok() { if eval "$2"; then PASS=$((PASS + 1)); echo "  ok   $1"; else FAIL=$((FAIL + 1)); echo "  FAIL $1"; fi; }
email() { python3 -c "import json;print(json.load(open('$HOME/.claude.json')).get('oauthAccount',{}).get('emailAddress',''))"; }
cfgkey() { python3 -c "import json;print('yes' if '$1' in json.load(open('$HOME/.claude.json')) else 'no')"; }
token() { python3 -c "
import json;items=json.load(open('$FAKE_KC/items.json'))
p=next((i['p'] for i in items if i['s']=='$1' and ('${2:-}'=='' or i['a']=='${2:-}')),'')
# Saved logins are chunked: reassemble {\"v\":2,\"chunks\":n} + slot#i (base64)
if '$1'=='ClaudeAccountSwitcher' and p.startswith('{'):
    import base64; h=json.loads(p); acct='${2:-}'
    b=''.join(next(i['p'] for i in items if i['s']=='$1' and i['a']==f'{acct}#{n}') for n in range(h['chunks']))
    p=base64.b64decode(b).decode()
print(p)"; }
signin() { # simulate /login in Claude Code as $1 with token $2
  python3 - "$1" <<'EOF'
import json,os,sys
p=os.path.expanduser('~/.claude.json')
try: d=json.load(open(p))
except Exception: d={}
d['oauthAccount']={'emailAddress':sys.argv[1]+'@example.test'}; d['userID']='uid-'+sys.argv[1]
d['cachedGrowthBookFeatures']={'for':sys.argv[1]}
json.dump(d,open(p,'w'))
EOF
  python3 - "$2" <<'EOF'
import json,os,sys
p=os.path.join(os.environ['FAKE_KC'],'items.json')
try: items=json.load(open(p))
except Exception: items=[]
items=[i for i in items if i['s']!='Claude Code-credentials']
items.append({'s':'Claude Code-credentials','a':os.environ.get('USER','me'),'p':sys.argv[1]})
json.dump(items,open(p,'w'))
EOF
}
chats() { ls "$HOME/.claude/projects/-Users-me-app" | grep jsonl | tr '\n' ' '; }

echo "1. Save the first account"
signin alice '{"claudeAiOauth":{"accessToken":"TOKEN-ALICE"}}'
python3 -c "import json,os;p=os.path.expanduser('~/.claude.json');d=json.load(open(p));d['mcpServers']={'mine':{'command':'x'}};json.dump(d,open(p,'w'))"
echo '{"m":"alice chat"}' > "$HOME/.claude/projects/-Users-me-app/s1.jsonl"
echo "remember: alice" > "$HOME/.claude/projects/-Users-me-app/memory/MEMORY.md"
cs save work >/dev/null
ok "profile saved"                      '[ -f "$STORE/profiles/work/meta.json" ]'
ok "no plain token file in profile"     '[ ! -e "$STORE/profiles/work/keychain.json" ]'
ok "token kept in Keychain slot"        '[[ "$(token ClaudeAccountSwitcher profile:work)" == *TOKEN-ALICE* ]]'
ok "work is active"                     '[[ "$(cs list)" == *"* work"* ]]'

echo "2. Sign into a second account, keep working, save it"
signin bob '{"claudeAiOauth":{"accessToken":"TOKEN-BOB"}}'
echo '{"m":"bob chat"}' > "$HOME/.claude/projects/-Users-me-app/s2.jsonl"
cs save personal >/dev/null
ok "personal is now active"             '[[ "$(cs list)" == *"* personal"* ]]'
echo '{"m":"new chat after save"}' > "$HOME/.claude/projects/-Users-me-app/s3.jsonl"
echo "remember: bob too" >> "$HOME/.claude/projects/-Users-me-app/memory/MEMORY.md"
signin bob '{"claudeAiOauth":{"accessToken":"TOKEN-BOB-ROTATED"}}'   # Claude Code refreshed the token

echo "3. Default switch (login only)"
cs use work >/dev/null
ok "account is alice"                   '[ "$(email)" = alice@example.test ]'
ok "Claude login token is alice"        '[[ "$(token "Claude Code-credentials")" == *TOKEN-ALICE* ]]'
ok "all conversations kept"             '[ "$(chats)" = "s1.jsonl s2.jsonl s3.jsonl " ]'
ok "memory kept"                        'grep -q "bob too" "$HOME/.claude/projects/-Users-me-app/memory/MEMORY.md"'
ok "MCP servers kept in config"         '[ "$(cfgkey mcpServers)" = yes ]'
ok "account caches dropped"             '[ "$(cfgkey cachedGrowthBookFeatures)" = no ]'
ok "outgoing rotated token synced"      '[[ "$(token ClaudeAccountSwitcher profile:personal)" == *TOKEN-BOB-ROTATED* ]]'
cs use personal >/dev/null
ok "switch back gets rotated token"     '[[ "$(token "Claude Code-credentials")" == *TOKEN-BOB-ROTATED* ]]'

echo "4. Full switch never loses conversations"
echo '{"m":"bob only"}' > "$HOME/.claude/projects/-Users-me-app/s4.jsonl"
cs use work --full >/dev/null
ok "outgoing chats saved to profile"    '[ -f "$STORE/profiles/personal/projects/-Users-me-app/s4.jsonl" ]'
ok "work's own chats restored"          '[ ! -f "$HOME/.claude/projects/-Users-me-app/s4.jsonl" ]'
cs use personal --full >/dev/null
ok "personal chats back, incl. new one" '[ -f "$HOME/.claude/projects/-Users-me-app/s4.jsonl" ]'

echo "5. Guards"
ok "deleting active profile refused"    '[[ "$(cs delete personal)" == *"active profile"* ]]'
ok "--symlink refused"                  '[[ "$(cs use work --symlink)" == *removed* ]]'
ok "bad name refused"                   '[[ "$(cs save ../evil)" == *Invalid* ]]'
ok "unknown profile refused"            '[[ "$(cs use nope)" == *"not found"* ]]'
cs delete work >/dev/null
ok "delete removes saved login"         '[ -z "$(token ClaudeAccountSwitcher profile:work)" ]'

echo "6. Upgrading from v0.2"
mkdir -p "$STORE/profiles/old"
echo '{"name":"old","createdAt":"","updatedAt":"","includes":[]}' > "$STORE/profiles/old/meta.json"
echo '{"oauthAccount":{"emailAddress":"old@example.test"},"userID":"uid-old"}' > "$STORE/profiles/old/.claude.json"
echo '[{"service":"Claude Code-credentials","account":"me","password":"TOKEN-OLD"}]' > "$STORE/profiles/old/keychain.json"
cs use old >/dev/null
ok "legacy token file migrated+removed" '[ ! -e "$STORE/profiles/old/keychain.json" ] && [ "$(token "Claude Code-credentials")" = TOKEN-OLD ]'
cp "$HOME/.claude.json" "$T/linked.json"; rm "$HOME/.claude.json"; ln -s "$T/linked.json" "$HOME/.claude.json"
cs save old >/dev/null
ok "symlinked config made a real file"  '[ -f "$HOME/.claude.json" ] && [ ! -L "$HOME/.claude.json" ]'

signin carol '{"claudeAiOauth":{"accessToken":"TOKEN-CAROL-ñ-é"}}'
cs save carol >/dev/null; cs use old >/dev/null; cs use carol >/dev/null
ok "non-ASCII token survives round trip" '[ "$(token "Claude Code-credentials")" = "{\"claudeAiOauth\":{\"accessToken\":\"TOKEN-CAROL-ñ-é\"}}" ]'

BIG="TOKEN-BIG-$(python3 -c "print('A'*4500)")"
signin dave "{\"claudeAiOauth\":{\"accessToken\":\"$BIG\"}}"
: > "$FAKE_KC/argv.log"
ok "save works with a 4.5 KB real-size token" '[[ "$(cs save dave)" == *"Saved profile"* ]]'
ok "saved login written in chunks"      '[ "$(python3 -c "import json;print(sum(1 for i in json.load(open(\"$FAKE_KC/items.json\")) if i[\"a\"].startswith(\"profile:dave#\")))")" -ge 3 ]'
ok "saving never puts token in argv"    '! grep -qiE "TOKEN-|544f4b454e2d" "$FAKE_KC/argv.log"'
cs use carol >/dev/null; cs use dave >/dev/null
ok "4.5 KB token restored whole"        '[ "$(token "Claude Code-credentials")" = "{\"claudeAiOauth\":{\"accessToken\":\"$BIG\"}}" ]'
cs delete carol >/dev/null
ok "delete removes all chunks"          '[ "$(python3 -c "import json;print(sum(1 for i in json.load(open(\"$FAKE_KC/items.json\")) if i[\"a\"].startswith(\"profile:carol\")))")" = 0 ]'

echo "7. Secrets"
ok "no token text anywhere in store"    '! grep -rq "TOKEN-" "$STORE"'
ok "argv only for Claude's own item >4KB" '! grep -iE "TOKEN-|544f4b454e2d" "$FAKE_KC/argv.log" | grep -qv "Claude Code-credentials"'
for i in $(seq 1 12); do cs backup "b$i" >/dev/null; done
ok "backups capped at 10"               '[ "$(ls "$STORE/backups" | wc -l | tr -d " ")" = 10 ]'

echo "8. MCP server"
MCP_OUT="$(python3 - "$ROOT/dist/server.js" <<'EOF'
import json, subprocess, sys
p = subprocess.Popen(["node", sys.argv[1]], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
def send(m): p.stdin.write(json.dumps(m) + "\n"); p.stdin.flush()
send({"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"1"}}})
send({"jsonrpc":"2.0","method":"notifications/initialized"})
send({"jsonrpc":"2.0","id":1,"method":"tools/list"})
call = lambda i, n, a: send({"jsonrpc":"2.0","id":i,"method":"tools/call","params":{"name":n,"arguments":a}})
call(2, "save_profile", {"name": "mcp1"})   # sent back to back: must run in order
call(3, "list_profiles", {})
call(4, "clear_keychain", {})
call(5, "current_account", {})
got = {}
while len(got) < 6:
    m = json.loads(p.stdout.readline()); got[m["id"]] = m
p.kill()
tools = [t["name"] for t in got[1]["result"]["tools"]]
listed = json.loads(got[3]["result"]["content"][0]["text"])
mcp1 = next(x for x in listed if x["name"] == "mcp1")
print("tools=%d" % len(tools))
print("ordered=%s" % ("keychain" in mcp1["includes"]))
print("clear_needs_confirm=%s" % bool(got[4]["result"].get("isError")))
print("info=%s" % ("activeProfile" in got[5]["result"]["content"][0]["text"]))
EOF
)"
ok "9 tools listed (MCP)"                     '[[ "$MCP_OUT" == *tools=9* ]]'
ok "calls run one at a time"            '[[ "$MCP_OUT" == *ordered=True* ]]'
ok "clear_keychain needs confirm"       '[[ "$MCP_OUT" == *clear_needs_confirm=True* ]]'
ok "current_account works"              '[[ "$MCP_OUT" == *info=True* ]]'

echo "9. One-command switch (closes and reopens the Claude app)"
events() { cat "$FAKE_APP/events" 2>/dev/null | tr '\n' ' '; }
cs use dave >/dev/null
rm -f "$FAKE_APP/events"; touch "$FAKE_APP/running"
OUT="$(cs personal)"
ok "shorthand switches account"         '[ "$(email)" = bob@example.test ]'
ok "app quit, then reopened"            '[ "$(events)" = "quit open " ] && [ -e "$FAKE_APP/running" ]'
ok "says the app was reopened"          '[[ "$OUT" == *"closed and reopened"* ]]'
rm -f "$FAKE_APP/events" "$FAKE_APP/running"
cs use dave --restart >/dev/null
ok "app not running: switch, no open"   '[ "$(email)" = dave@example.test ] && [ ! -e "$FAKE_APP/events" ]'
touch "$FAKE_APP/running" "$FAKE_APP/stuck"
OUT="$(CAS_QUIT_TIMEOUT_MS=600 cs personal)"; RC=$?
ok "app won't quit: nothing switched"   '[ $RC -ne 0 ] && [ "$(email)" = dave@example.test ] && [[ "$OUT" == *"didn"*"quit"* ]]'
rm -f "$FAKE_APP/stuck"
OUT="$(cs nosuchname)"; RC=$?
ok "unknown name: error, no switch"     '[ $RC -ne 0 ] && [[ "$OUT" == *"Unknown command or profile"* ]] && [ "$(email)" = dave@example.test ]'
rm -f "$FAKE_APP/events"; touch "$FAKE_APP/running"
MCP_OUT="$(python3 - "$ROOT/dist/server.js" <<'EOF2'
import json, subprocess, sys
p = subprocess.Popen(["node", sys.argv[1]], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
def send(m): p.stdin.write(json.dumps(m) + "\n"); p.stdin.flush()
send({"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"1"}}})
send({"jsonrpc":"2.0","method":"notifications/initialized"})
send({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"switch_profile","arguments":{"name":"personal"}}})
got = {}
while 1 not in got:
    m = json.loads(p.stdout.readline()); got[m["id"]] = m
p.kill()   # like the app quitting: the MCP server dies, the switch must still finish
print(got[1]["result"]["content"][0]["text"])
EOF2
)"
for _ in $(seq 1 40); do [ "$(events)" = "quit open " ] && break; sleep 0.25; done
ok "MCP: answers before the app closes" '[[ "$MCP_OUT" == *"Switching to \"personal\""* ]]'
ok "MCP: switch finishes in background" '[ "$(email)" = bob@example.test ] && [ "$(events)" = "quit open " ]'
ok "MCP: log written"                   '[ -s "$STORE/last-switch.log" ]'

echo "10. Menu bar app"
J="$(cs list --json)"
ok "list --json for the menu"           'python3 -c "import json,sys;d=json.loads(sys.argv[1]);assert d[\"email\"]==\"bob@example.test\" and any(p[\"active\"] and p[\"name\"]==\"personal\" for p in d[\"profiles\"])" "$J"'
ok "list --json has no token"           '[[ "$J" != *TOKEN* ]]'
SL="$(echo '{"rate_limits":{"five_hour":{"used_percentage":23.5,"resets_at":1999999999},"seven_day":{"used_percentage":41.2,"resets_at":1999999999}}}' | node "$ROOT/dist/cli.js" statusline)"
ok "status line shows usage"            '[[ "$SL" == "personal · 5h 24% · 7d 41%" ]]'
J="$(cs list --json)"
ok "usage stored for this account"      'python3 -c "import json,sys;d=json.loads(sys.argv[1]);u=[p for p in d[\"profiles\"] if p[\"name\"]==\"personal\"][0][\"usage\"];assert u[\"five_hour\"][\"used_percentage\"]==23.5 and u[\"seven_day\"][\"used_percentage\"]==41.2" "$J"'
ok "other accounts unaffected"          'python3 -c "import json,sys;d=json.loads(sys.argv[1]);assert all(p[\"usage\"] is None for p in d[\"profiles\"] if p[\"accountHint\"]!=\"bob@example.test\")" "$J"'
SL="$(echo 'not json' | node "$ROOT/dist/cli.js" statusline)"
ok "bad status line input: no crash"    '[ "$SL" = claude-switch ]'
echo '{}' | node "$ROOT/dist/cli.js" statusline >/dev/null
ok "no rate_limits: usage kept"         '[[ "$(cat "$STORE/usage.json")" == *41.2* ]]'
if xcrun --find swiftc >/dev/null 2>&1; then
  ok "menu bar app compiles"            'xcrun swiftc -typecheck -swift-version 5 -target "$(uname -m)-apple-macos13.0" "$ROOT/menubar/main.swift" 2>/dev/null'
else
  echo "  skip menu bar app compiles (no swiftc)"
fi

echo "11. Setup (what install.sh and npm install -g run)"
# No real `claude` CLI in PATH: setup must use its own safe JSON merge.
SPATH="/usr/bin:/bin:$(dirname "$(command -v node)")"
OUT="$(PATH="$SPATH" node "$ROOT/dist/cli.js" setup --no-menubar 2>&1)"
ok "MCP server added to ~/.claude.json" 'python3 -c "import json,os;d=json.load(open(os.path.expanduser(\"~/.claude.json\")));assert d[\"mcpServers\"][\"claude-account-switcher\"][\"args\"][0].endswith(\"dist/server.js\") and \"mine\" in d[\"mcpServers\"]"'
ok "status line set"                    'python3 -c "import json,os;c=json.load(open(os.path.expanduser(\"~/.claude/settings.json\")))[\"statusLine\"][\"command\"];assert c.endswith(\"cli.js\\\" statusline\")"'
OUT="$(PATH="$SPATH" node "$ROOT/dist/cli.js" setup --no-menubar 2>&1)"
ok "second run: already set"            '[[ "$OUT" == *"Already set"* ]]'
python3 -c "import json,os;p=os.path.expanduser('~/.claude/settings.json');json.dump({'statusLine':{'type':'command','command':'my-own-line'}},open(p,'w'))"
OUT="$(PATH="$SPATH" node "$ROOT/dist/cli.js" setup --no-menubar --no-mcp 2>&1)"
ok "own status line left alone"         'grep -q my-own-line "$HOME/.claude/settings.json" && [[ "$OUT" == *"left alone"* ]]'
PACK="$(cd "$ROOT" && npm pack --dry-run --json 2>/dev/null)"
ok "npm package has menu bar sources"   '[[ "$PACK" == *menubar/main.swift* && "$PACK" == *menubar/build.sh* && "$PACK" == *dist/setup.js* ]]'
ok "npm package has no tests or src"    '[[ "$PACK" != *test/run.sh* && "$PACK" != *src/core.ts* ]]'

[[ "$T" == */cas-test.* ]] && rm -rf "$T"
echo
echo "$PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
