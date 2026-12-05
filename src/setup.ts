/**
 * `claude-switch setup`: everything after installing the package.
 * - registers the MCP server with Claude Code (user scope)
 * - sets the usage status line (only if you don't have one)
 * - builds and starts the menu bar app (if Apple's command line tools are present)
 * Used by install.sh and after `npm install -g`.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as core from "./core.js";

const execFileP = promisify(execFile);
const DIST = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.dirname(DIST);
// The node on your PATH (e.g. /opt/homebrew/bin/node), not process.execPath, which
// can be a versioned Cellar path that disappears on the next `brew upgrade`.
let NODE = process.execPath;
const SERVER = path.join(DIST, "server.js");
const CLI = path.join(DIST, "cli.js");
const MENU_APP_ID = "io.github.mannudev97.claude-account-switcher";
const MENU_APP = path.join(core.HOME, "Applications", "Claude Account Switcher.app");
const SETTINGS = path.join(core.CLAUDE_DIR, "settings.json");
const statusCmd = () => `"${NODE}" "${CLI}" statusline`;

const log = (s = "") => console.log(s);

async function which(cmd: string): Promise<string | null> {
  try {
    const r = await execFileP("/usr/bin/which", [cmd]);
    return r.stdout.trim() || null;
  } catch {
    return null;
  }
}

/** Read JSON; null if missing; throws if the file exists but isn't valid JSON. */
async function readJsonStrict(p: string): Promise<any | null> {
  let text: string;
  try {
    text = await fs.readFile(p, "utf8");
  } catch {
    return null;
  }
  return JSON.parse(text);
}

async function writeWithBackup(p: string, data: unknown, mode: number): Promise<string | null> {
  let backup: string | null = null;
  try {
    await fs.copyFile(p, `${p}.bak-claude-account-switcher`);
    backup = `${p}.bak-claude-account-switcher`;
  } catch {
    /* no existing file */
  }
  await fs.mkdir(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp-${process.pid}`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), { mode });
  await fs.rename(tmp, p);
  return backup;
}

async function setupMcp(): Promise<void> {
  log("==> Registering the MCP server with Claude Code");
  const claude = await which("claude");
  if (claude) {
    // User scope, so the tools work in every project, not just one folder.
    for (const scope of ["local", "user"]) {
      await execFileP(claude, ["mcp", "remove", "-s", scope, "claude-account-switcher"]).catch(() => undefined);
    }
    await execFileP(claude, ["mcp", "add", "-s", "user", "claude-account-switcher", "--", NODE, SERVER]);
    log("   Registered (user scope).");
    return;
  }
  // No `claude` CLI: merge the entry into ~/.claude.json (backup first, never on invalid JSON).
  let cfg: any;
  try {
    cfg = (await readJsonStrict(core.CLAUDE_CONFIG)) ?? {};
  } catch (e) {
    log(`   ~/.claude.json isn't valid JSON (${(e as Error).message}); skipped. Fix it and run setup again.`);
    return;
  }
  cfg.mcpServers = cfg.mcpServers ?? {};
  cfg.mcpServers["claude-account-switcher"] = { type: "stdio", command: NODE, args: [SERVER], env: {} };
  const backup = await writeWithBackup(core.CLAUDE_CONFIG, cfg, 0o600);
  log(`   Added to ~/.claude.json${backup ? " (backup: ~/.claude.json.bak-claude-account-switcher)" : ""}.`);
}

async function setupStatusLine(): Promise<void> {
  log("==> Usage tracking (5-hour and weekly limits)");
  let settings: any;
  try {
    settings = (await readJsonStrict(SETTINGS)) ?? {};
  } catch {
    log("   ~/.claude/settings.json isn't valid JSON; skipped. Fix it and run setup again.");
    return;
  }
  const cur = settings.statusLine;
  const curCmd = typeof cur?.command === "string" ? cur.command : "";
  const ours = curCmd.endsWith(" statusline") && curCmd.includes("cli.js");
  if (cur && !ours) {
    log("   You already have a status line, so it was left alone.");
    log("   To track usage too, have your status line script pass its input on, e.g.:");
    log("     input=$(cat)");
    log(`     echo "$input" | ${statusCmd()} >/dev/null`);
    return;
  }
  if (curCmd === statusCmd()) {
    log("   Already set.");
    return;
  }
  settings.statusLine = { type: "command", command: statusCmd() };
  const backup = await writeWithBackup(SETTINGS, settings, 0o644);
  log(`   Set Claude Code's status line${backup ? " (backup: ~/.claude/settings.json.bak-claude-account-switcher)" : ""}.`);
}

async function setupMenuBar(): Promise<void> {
  log("==> Menu bar app");
  // Tells the app where node and the CLI are (it has no shell PATH).
  await core.init();
  const conf = path.join(core.APP_SUPPORT, "menubar.json");
  await fs.writeFile(`${conf}.tmp`, JSON.stringify({ node: NODE, cli: CLI }), { mode: 0o600 });
  await fs.rename(`${conf}.tmp`, conf);

  const hasSwift = await execFileP("/usr/bin/xcrun", ["--find", "swiftc"]).then(() => true, () => false);
  if (!hasSwift) {
    log("   Skipped: needs Apple's command line tools (run: xcode-select --install, then: claude-switch setup).");
    log("   The CLI works without it.");
    return;
  }
  await execFileP("/usr/bin/osascript", [
    "-e",
    `if application id "${MENU_APP_ID}" is running then tell application id "${MENU_APP_ID}" to quit`,
  ]).catch(() => undefined);
  try {
    await execFileP("/bin/bash", [path.join(PKG_ROOT, "menubar", "build.sh"), MENU_APP], { maxBuffer: 1 << 22 });
    await execFileP("/usr/bin/open", [MENU_APP]);
    log("   Installed ~/Applications/Claude Account Switcher.app (look for the icon in the menu bar).");
  } catch (e) {
    const msg = String((e as any)?.stderr || (e as Error).message).split("\n").slice(-3).join("\n   ");
    log(`   Couldn't build the menu bar app; the CLI works without it.\n   ${msg}`);
  }
}

export async function setup(opts: { mcp?: boolean; statusLine?: boolean; menuBar?: boolean } = {}): Promise<void> {
  if (process.platform !== "darwin") throw new Error("This tool is macOS only.");
  const onPath = await which("node");
  if (onPath && (await fs.realpath(onPath).catch(() => "")) === (await fs.realpath(process.execPath))) NODE = onPath;
  if (opts.mcp !== false) await setupMcp();
  log();
  if (opts.statusLine !== false) await setupStatusLine();
  log();
  if (opts.menuBar !== false) await setupMenuBar();
  log();
  log("Done. Start terminal `claude` again (and restart the Claude app) to load it.");
  log();
  log("Next steps:");
  log("  1) Save the account you're signed into:      claude-switch save work");
  log("  2) Sign in with your other account, then:    claude-switch save personal");
  log("  3) Switch terminal claude (menu bar icon, or): claude-switch work");
  log("     Conversations and memory stay; only the login changes.");
  log("     The Claude Desktop app keeps its own sign-in: switch it with Log out in the app.");
}
