#!/usr/bin/env node
/**
 * claude-switch — Terminal CLI for claude-account-switcher.
 * Uses the same core (and profile store) as the MCP server.
 */

import * as core from "./core.js";

const HELP = `claude-switch — switch between your own Claude Code accounts on macOS
Your conversations and memory stay on this Mac; by default only the login changes.

Commands:
  list                         show saved profiles (* = active)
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
  delete <name> [--force]      remove a profile and its saved login

Quit Claude Code (Cmd+Q) before switching, and reopen it after.
`;

async function main(): Promise<void> {
  const [, , cmd, ...rest] = process.argv;
  const flags = new Set(rest.filter((a) => a.startsWith("--")));
  const args = rest.filter((a) => !a.startsWith("--"));
  const need = (usage: string) => {
    if (!args[0]) throw new Error(`Usage: claude-switch ${usage}`);
    return args[0];
  };

  await core.init();
  switch (cmd) {
    case "list": {
      const profiles = await core.listProfiles();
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
      console.log(
        await core.switchProfile(need("use <name> [--full] [--no-backup]"), {
          full: flags.has("--full"),
          backup: !flags.has("--no-backup"),
        }),
      );
      break;
    case "backup":
      console.log(`Backup: ${await core.backupCurrent(args[0])}`);
      break;
    case "delete":
      console.log(await core.deleteProfile(need("delete <name> [--force]"), flags.has("--force")));
      break;
    case "version":
    case "--version":
    case "-v": {
      const { createRequire } = await import("node:module");
      console.log(createRequire(import.meta.url)("../package.json").version);
      break;
    }
    default:
      console.log(HELP);
  }
}

main().catch((e) => {
  console.error("Error:", e?.message ?? e);
  process.exit(1);
});
