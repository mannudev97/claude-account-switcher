#!/usr/bin/env node
/**
 * claude-switch — Terminal CLI for claude-account-switcher.
 * Uses the same core (and profile store) as the MCP server.
 */

import * as core from "./core.js";
import { setup } from "./setup.js";

const HELP = `claude-switch — switch between your own Claude Code accounts on macOS
Your conversations and memory stay on this Mac; by default only the login changes.

Quick switch:
  <name>                       switch terminal claude to profile <name>
                               (same as: use <name>)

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
                                      --no-backup
  backup [label]               back up config + conversations now
  statusline                   status line command for Claude Code (records
                               5-hour / weekly usage per account; set up by
                               install.sh)
  delete <name> [--force]      remove a profile and its saved login

Switching changes the login used by terminal claude. The Claude Desktop app
(chat and Code tab) always uses its own sign-in: switch it with Log out in the app.
`;

async function main(): Promise<void> {
  const [, , cmd, ...rest] = process.argv;
  const flags = new Set(rest.filter((a) => a.startsWith("--")).map((a) => a.split("=")[0]));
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
        const active = profiles.find((p) => p.active);
        console.log(
          JSON.stringify({
            email: info.email ?? null,
            activeProfile: info.activeProfile ?? null,
            // ~/.claude.json's account no longer matches the active profile (seen after
            // using the Desktop app). Tell the menu so it can warn.
            mismatch: Boolean(active?.accountHint && info.email && active.accountHint !== info.email),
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
        const name = need("use <name> [--full] [--no-backup]");
        console.log(await core.switchProfile(name, { full: flags.has("--full"), backup: !flags.has("--no-backup") }));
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
      // `claude-switch <profile>` = `claude-switch use <profile>`.
      if (cmd && !cmd.startsWith("-") && (await safeProfileExists(cmd))) {
        console.log(await core.switchProfile(cmd, { full: flags.has("--full"), backup: !flags.has("--no-backup") }));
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
