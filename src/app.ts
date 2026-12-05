/**
 * Close and reopen the Claude Desktop app around a switch, so one command is enough.
 * Uses only /usr/bin/osascript and /usr/bin/open (overridable for tests).
 */

import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as core from "./core.js";

const execFileP = promisify(execFile);
const OSASCRIPT = process.env.CAS_OSASCRIPT_BIN || "/usr/bin/osascript";
const OPEN = process.env.CAS_OPEN_BIN || "/usr/bin/open";
const QUIT_TIMEOUT_MS = Number(process.env.CAS_QUIT_TIMEOUT_MS) || 30_000;
export const APP_ID = "com.anthropic.claudefordesktop";
export const SWITCH_LOG = path.join(core.APP_SUPPORT, "last-switch.log");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Is the Claude Desktop app running? (Asking doesn't launch it.) */
export async function appRunning(): Promise<boolean> {
  try {
    const r = await execFileP(OSASCRIPT, ["-e", `application id "${APP_ID}" is running`]);
    return r.stdout.trim() === "true";
  } catch {
    return false;
  }
}

/** Ask the app to quit normally and wait until it has. Returns false on timeout. */
async function quitApp(): Promise<boolean> {
  await execFileP(OSASCRIPT, ["-e", `tell application id "${APP_ID}" to quit`]).catch(() => undefined);
  for (let waited = 0; waited < QUIT_TIMEOUT_MS; waited += 500) {
    if (!(await appRunning())) return true;
    await sleep(500);
  }
  return !(await appRunning());
}

async function openApp(): Promise<void> {
  await execFileP(OPEN, ["-b", APP_ID]);
}

/**
 * Quit the Desktop app (if it's running), switch, then reopen it.
 * If the app won't quit, nothing is switched. The app is reopened even if the switch fails.
 */
export async function switchWithRestart(
  name: string,
  opts: { full?: boolean; backup?: boolean; delayMs?: number } = {},
): Promise<string> {
  core.assertSafeName(name);
  if (!(await core.profileExists(name))) throw new Error(`Profile "${name}" not found.`);

  const wasRunning = await appRunning();
  if (wasRunning) {
    if (opts.delayMs) await sleep(opts.delayMs);
    if (!(await quitApp())) {
      throw new Error(
        "The Claude app didn't quit within 30 seconds (a task may still be running, or a dialog is open). " +
          "Nothing was switched. Quit it yourself and run the command again.",
      );
    }
  }
  try {
    const out = await core.switchProfile(name, opts);
    const tail = wasRunning
      ? "Claude app closed and reopened on the new account. Close any terminal `claude` sessions and start them again."
      : "The Claude app wasn't running; open it when you like. Restart any terminal `claude` sessions.";
    return out.replace(/Quit Claude Code completely.*$/s, tail);
  } finally {
    if (wasRunning) await openApp().catch(() => undefined);
  }
}

/**
 * For the MCP server, which runs inside the app: quitting the app would kill this
 * process mid-switch, so hand the work to a detached `claude-switch` process.
 * If the app isn't running (e.g. terminal `claude`), switch right away instead.
 */
export async function switchWithRestartInBackground(
  name: string,
  opts: { full?: boolean; backup?: boolean } = {},
): Promise<string> {
  core.assertSafeName(name);
  if (!(await core.profileExists(name))) throw new Error(`Profile "${name}" not found.`);
  if (!(await appRunning())) return switchWithRestart(name, opts);

  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), "cli.js");
  const args = [cli, "use", name, "--restart", "--delay=2000"];
  if (opts.full) args.push("--full");
  if (opts.backup === false) args.push("--no-backup");
  await core.init();
  const log = fs.openSync(SWITCH_LOG, "w");
  const child = spawn(process.execPath, args, { detached: true, stdio: ["ignore", log, log] });
  child.unref();
  fs.closeSync(log);
  return [
    `Switching to "${name}". The Claude app will close in about 2 seconds and reopen on the new account.`,
    "Any task running in the app will stop. Conversations and memory are kept.",
    `If it doesn't reopen, see ${SWITCH_LOG}.`,
  ].join("\n");
}
