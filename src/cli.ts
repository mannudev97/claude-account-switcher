#!/usr/bin/env node
/**
 * claude-switch — Terminal CLI for claude-account-switcher.
 * Uses the same core (and profile store) as the MCP server.
 */

import * as core from "./core.js";
import * as app from "./app.js";
import { setup } from "./setup.js";

const HELP = `claude-switch — switch between your own Claude Code accounts on macOS
Your conversations and memory stay on this Mac; by default only the login changes.

Quick switch:
  <name>                       close the Claude app, switch to profile <name>,
                               and reopen it (same as: use <name> --restart)

Commands:
  setup                        after installing: register with Claude Code, turn
                               on usage tracking, build the menu bar app
                               flags: --no-mcp --no-statusline --no-menubar
  list [--json]                show saved profiles (* = active)
  info                         show the signed-in account and Keychain status
  save   <name> [flags]        save the signed-in account as a profile
                               flags: --no-data      don't copy conversations
                                      --no-keychain  don't save the login token
  use    <name> [flags]        switch to a profile (login only; conversations stay)
                               flags: --full         also swap conversations
                                                     (the current ones are saved
                                                     to the outgoing profile first)
                                      --restart     close and reopen the Claude app
                                      --no-backup
  backup [label]               back up config + conversations now
  statusline                   status line command for Claude Code (records
                               5-hour / weekly usage per account; set up by
                               install.sh)
  delete <name> [--force]      remove a profile and its saved login

Without --restart, quit Claude Code (Cmd+Q) before switching and reopen it after.
`;

async function main(): Promise<void> {
  const [, , cmd, ...rest] = process.argv;
  const flags = new Set(rest.filter((a) => a.startsWith("--")).map((a) => a.split("=")[0]));
  const delayMs = Number(rest.find((a) => a.startsWith("--delay="))?.split("=")[1]) || 0;
  const args = rest.filter((a) => !a.startsWith("--"));
  const need = (usage: string) => {
    if (!args[0]) throw new Error(`Usage: claude-switch ${usage}`);
    return args[0];
  };

  await core.init();
  switch (cmd) {
    case "list": {
      const profiles = await core.listProfiles();
      if (flags.has("--json")) {
        // Used by the menu bar app. No tokens: account email and profile names only.
        const info = await core.currentInfo();
        const usage = await core.readUsage();
        console.log(
          JSON.stringify({
            email: info.email ?? null,
            activeProfile: info.activeProfile ?? null,
            profiles: profiles.map((p) => ({
              name: p.name,
              accountHint: p.accountHint ?? null,
              active: p.active,
              usage: (p.accountHint && usage[p.accountHint]) || null,
            })),
          }),
        );
        break;
      }
      console.log(
        profiles.length
          ? profiles.map((p) => `${p.active ? "* " : "  "}${p.name}${p.accountHint ? ` (${p.accountHint})` : ""}`).join("\n")
          : "No profiles yet. Use: claude-switch save <name>",
      );
      break;
    }
    case "info": {
      const i = await core.currentInfo();
      for (const [k, v] of Object.entries(i)) {
        console.log(`${k.padEnd(18)}: ${Array.isArray(v) ? v.join(", ") || "(none)" : v ?? "(n/a)"}`);
      }
      break;
    }
    case "save":
      console.log(
        await core.saveProfile({
          name: need("save <name> [--no-data] [--no-keychain]"),
          includeData: !flags.has("--no-data") && !flags.has("--no-sessions"),
          includeKeychain: !flags.has("--no-keychain"),
        }),
      );
      break;
    case "use":
      if (flags.has("--symlink")) {
        throw new Error("--symlink was removed: it hid ~/.claude settings and plugins. Use the default or --full.");
      }
      {
        const name = need("use <name> [--full] [--restart] [--no-backup]");
        const opts = { full: flags.has("--full"), backup: !flags.has("--no-backup") };
        console.log(
          flags.has("--restart")
            ? await app.switchWithRestart(name, { ...opts, delayMs })
            : await core.switchProfile(name, opts),
        );
      }
      break;
    case "backup":
      console.log(`Backup: ${await core.backupCurrent(args[0])}`);
      break;
    case "delete":
      console.log(await core.deleteProfile(need("delete <name> [--force]"), flags.has("--force")));
      break;
    case "setup":
      await setup({
        mcp: !flags.has("--no-mcp"),
        statusLine: !flags.has("--no-statusline"),
        menuBar: !flags.has("--no-menubar"),
      });
      break;
    case "statusline": {
      // Claude Code's status line command: records usage, prints one short line.
      // Must never break the status line, so errors print a plain fallback.
      try {
        let raw = "";
        for await (const chunk of process.stdin) raw += chunk;
        console.log(await core.recordUsage(raw.trim() ? JSON.parse(raw) : {}));
      } catch {
        console.log("claude-switch");
      }
      break;
    }
    case "version":
    case "--version":
    case "-v": {
      const { createRequire } = await import("node:module");
      console.log(createRequire(import.meta.url)("../package.json").version);
      break;
    }
    default:
      // `claude-switch <profile>` = switch with restart.
      if (cmd && !cmd.startsWith("-") && (await safeProfileExists(cmd))) {
        console.log(await app.switchWithRestart(cmd, { full: flags.has("--full"), backup: !flags.has("--no-backup") }));
      } else {
        if (cmd) console.log(`Unknown command or profile: ${cmd}\n`);
        console.log(HELP);
        if (cmd) process.exitCode = 1;
      }
  }
}

async function safeProfileExists(name: string): Promise<boolean> {
  try {
    return await core.profileExists(name);
  } catch {
    return false;
  }
}

main().catch((e) => {
  console.error("Error:", e?.message ?? e);
  process.exit(1);
});
