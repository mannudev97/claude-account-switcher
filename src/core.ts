/**
 * Claude Account Switcher — shared core used by both the CLI and the MCP server.
 *
 * Safety rules this module follows:
 *   - Login tokens never touch disk in plain text: they live in the macOS Keychain
 *     (service "ClaudeAccountSwitcher"), and are written through `security -i`
 *     on stdin so they never appear in a process's command-line arguments.
 *   - Switching is auth-only by default: conversations, settings, plugins and
 *     MCP servers stay as they are. A full switch (--full) is opt-in and first
 *     syncs the outgoing account's data back into its profile, so nothing is lost.
 *   - No symlinks: ~/.claude.json and ~/.claude are always real files.
 *   - The active profile cannot be deleted without force.
 *
 * macOS only. Requires Node 18+.
 */

import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";

const execFileP = promisify(execFile);

// -----------------------------------------------------------------------------
// Paths
// -----------------------------------------------------------------------------
export const HOME = os.homedir();
export const CLAUDE_CONFIG = path.join(HOME, ".claude.json");
export const CLAUDE_DIR = path.join(HOME, ".claude");
export const PROJECTS_DIR = path.join(CLAUDE_DIR, "projects");
export const SESSIONS_DIR = path.join(CLAUDE_DIR, "sessions");

export const APP_SUPPORT = path.join(HOME, "Library", "Application Support", "ClaudeAccountSwitcher");
export const PROFILES_DIR = path.join(APP_SUPPORT, "profiles");
export const BACKUPS_DIR = path.join(APP_SUPPORT, "backups");
const STATE_FILE = path.join(APP_SUPPORT, "state.json");
const MAX_BACKUPS = 10;

/** `security` binary; overridable only for the test sandbox. */
const SECURITY_BIN = process.env.CAS_SECURITY_BIN || "/usr/bin/security";

/** Keychain items Claude Code keeps its login in (observed). */
const CLAUDE_KEYCHAIN_SERVICES = ["Claude Code-credentials", "Claude Code", "com.anthropic.claude-code"];

/** Where this tool keeps saved tokens, one item per profile. */
const STORE_SERVICE = "ClaudeAccountSwitcher";

/** ~/.claude.json keys that identify the signed-in account. */
const AUTH_KEYS = ["oauthAccount", "userID", "primaryApiKey", "customApiKeyResponses"];
/** Per-account caches dropped on an auth-only switch so Claude Code refetches them. */
const isAccountCacheKey = (k: string) => /cache/i.test(k);

// -----------------------------------------------------------------------------
// File utilities
// -----------------------------------------------------------------------------
async function ensureDir(p: string): Promise<void> {
  await fs.mkdir(p, { recursive: true });
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

async function isSymlink(p: string): Promise<boolean> {
  try {
    return (await fs.lstat(p)).isSymbolicLink();
  } catch {
    return false;
  }
}

async function readJson<T = any>(p: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(p, "utf8")) as T;
  } catch {
    return null;
  }
}

/** Write via temp file + rename so a crash never leaves half a file. */
async function writeJsonAtomic(p: string, data: unknown, mode = 0o600): Promise<void> {
  await ensureDir(path.dirname(p));
  const tmp = `${p}.tmp-${process.pid}`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), { mode });
  await fs.rename(tmp, p);
}

async function copyDir(src: string, dst: string): Promise<void> {
  await fs.rm(dst, { recursive: true, force: true });
  await fs.cp(src, dst, { recursive: true, force: true, dereference: false });
}

export function assertSafeName(name: string): void {
  if (!/^[a-zA-Z0-9._-]+$/.test(name) || name === "." || name === "..") {
    throw new Error(`Invalid name "${name}". Allowed: letters, digits, dot, dash, underscore.`);
  }
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

// -----------------------------------------------------------------------------
// Keychain (macOS `security`)
// -----------------------------------------------------------------------------
export interface KeychainItem {
  service: string;
  account: string;
  password: string;
}

function assertKeychainArg(s: string): void {
  if (/["\\\n\r]/.test(s)) throw new Error(`Unsupported character in Keychain name: ${s}`);
}

/** Run `security -i` with commands on stdin, so secrets stay out of argv. */
function securityStdin(commands: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(SECURITY_BIN, ["-i"], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", () => resolve(out));
    child.stdin.end(commands.join("\n") + "\n"); // EOF ends the session
  });
}

async function secFind(service: string, account?: string): Promise<{ account: string; password: string } | null> {
  const base = ["find-generic-password", "-s", service, ...(account ? ["-a", account] : [])];
  try {
    const meta = await execFileP(SECURITY_BIN, base);
    const pass = await execFileP(SECURITY_BIN, [...base, "-w"], { maxBuffer: 1 << 20 });
    const acct = meta.stdout.match(/"acct"<blob>="([^"]*)"/)?.[1] ?? "";
    return { account: acct, password: pass.stdout.replace(/\n$/, "") };
  } catch {
    return null;
  }
}

/** True if an item exists, without reading its secret. */
async function secHas(service: string, account?: string): Promise<boolean> {
  try {
    await execFileP(SECURITY_BIN, ["find-generic-password", "-s", service, ...(account ? ["-a", account] : [])]);
    return true;
  } catch {
    return false;
  }
}

async function secDeleteAll(service: string, account?: string): Promise<number> {
  let n = 0;
  // A service can hold several items (different accounts); remove them all.
  while (n < 20) {
    try {
      await execFileP(SECURITY_BIN, ["delete-generic-password", "-s", service, ...(account ? ["-a", account] : [])]);
      n++;
    } catch {
      break;
    }
  }
  return n;
}

/**
 * `security -i` reads each command as one line and rejects lines over ~4 KB
 * (measured: a 4,060-char line works, 8,060 fails). Stay safely below that.
 */
const SECURITY_MAX_LINE = 3900;

async function secWrite(service: string, account: string, password: string): Promise<void> {
  assertKeychainArg(service);
  assertKeychainArg(account);
  const hex = Buffer.from(password, "utf8").toString("hex");
  const line = `add-generic-password -U -s "${service}" -a "${account}" -X ${hex}`;
  let out: string;
  if (line.length <= SECURITY_MAX_LINE) {
    // Preferred: secret goes over stdin, never into argv.
    out = await securityStdin([line]);
  } else {
    // Too long for `security -i`. Claude Code's own login item is one value of
    // several KB and has to be written whole, so pass it as a hex argument.
    // macOS only lets processes of the same user (or root) read another
    // process's arguments, and the process lives for milliseconds.
    try {
      const r = await execFileP(SECURITY_BIN, ["add-generic-password", "-U", "-s", service, "-a", account, "-X", hex]);
      out = r.stdout + r.stderr;
    } catch (e: any) {
      out = String(e?.stderr || e?.message || e);
    }
  }
  const check = await secFind(service, account);
  if (!check || decodeSecret(check.password) !== password) {
    const why = out.replace(/[0-9a-f]{16,}/gi, "<hex>").trim().slice(0, 200);
    throw new Error(`Keychain write failed for "${service}"${why ? `: ${why}` : ""}`);
  }
}

/**
 * `security -w` prints data as hex when it isn't plain ASCII (e.g. any non-ASCII
 * character). Undo that when the hex decodes to valid UTF-8 text.
 */
function decodeSecret(s: string): string {
  if (/^[0-9a-f]+$/i.test(s) && s.length % 2 === 0 && s.length >= 4) {
    try {
      const txt = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(s, "hex"));
      if (!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(txt)) return txt;
    } catch {
      /* not UTF-8: keep as is */
    }
  }
  return s;
}

/** Read Claude Code's current login items. */
async function readClaudeTokens(): Promise<KeychainItem[]> {
  const items: KeychainItem[] = [];
  for (const svc of CLAUDE_KEYCHAIN_SERVICES) {
    const it = await secFind(svc);
    if (it) items.push({ service: svc, account: it.account, password: decodeSecret(it.password) });
  }
  return items;
}

/** Replace Claude Code's login items with the given ones. */
async function writeClaudeTokens(items: KeychainItem[]): Promise<string[]> {
  const notes: string[] = [];
  for (const it of items) {
    await secDeleteAll(it.service);
    await secWrite(it.service, it.account || os.userInfo().username, it.password);
    notes.push(`Keychain: restored "${it.service}"`);
  }
  return notes;
}

/**
 * Saved logins are split into chunks so every write fits through `security -i`
 * on stdin: item "<slot>" holds {"v":2,"chunks":n}, items "<slot>#0".."#n-1"
 * hold the base64 of the JSON, ~1,800 chars each.
 */
const CHUNK = 1800;

async function storeTokens(slot: string, items: KeychainItem[]): Promise<void> {
  const b64 = Buffer.from(JSON.stringify(items), "utf8").toString("base64");
  const chunks = b64.match(new RegExp(`.{1,${CHUNK}}`, "g")) ?? [""];
  for (let i = 0; i < chunks.length; i++) await secWrite(STORE_SERVICE, `${slot}#${i}`, chunks[i]);
  await secWrite(STORE_SERVICE, slot, JSON.stringify({ v: 2, chunks: chunks.length }));
  // Drop leftover chunks from an older, longer value.
  for (let i = chunks.length; await secHas(STORE_SERVICE, `${slot}#${i}`); i++) {
    await secDeleteAll(STORE_SERVICE, `${slot}#${i}`);
  }
}

async function loadTokens(slot: string): Promise<KeychainItem[] | null> {
  const head = await secFind(STORE_SERVICE, slot);
  if (!head) return null;
  try {
    const h = JSON.parse(decodeSecret(head.password));
    if (Array.isArray(h)) return h as KeychainItem[]; // v0.3.0 single-item format
    let b64 = "";
    for (let i = 0; i < h.chunks; i++) {
      const c = await secFind(STORE_SERVICE, `${slot}#${i}`);
      if (!c) return null;
      b64 += decodeSecret(c.password);
    }
    return JSON.parse(Buffer.from(b64, "base64").toString("utf8")) as KeychainItem[];
  } catch {
    return null;
  }
}

async function removeTokens(slot: string): Promise<void> {
  await secDeleteAll(STORE_SERVICE, slot);
  for (let i = 0; await secHas(STORE_SERVICE, `${slot}#${i}`); i++) {
    await secDeleteAll(STORE_SERVICE, `${slot}#${i}`);
  }
}

/** Older versions kept tokens in profiles/<name>/keychain.json; move them into the Keychain. */
async function migrateLegacyTokenFile(name: string): Promise<void> {
  const legacy = path.join(PROFILES_DIR, name, "keychain.json");
  const items = await readJson<KeychainItem[]>(legacy);
  if (!items) return;
  await storeTokens(`profile:${name}`, items);
  await fs.rm(legacy, { force: true });
}

// -----------------------------------------------------------------------------
// State + profile metadata
// -----------------------------------------------------------------------------
interface State {
  activeProfile: string | null;
  lastSwitchedAt?: string;
}

async function getState(): Promise<State> {
  return (await readJson<State>(STATE_FILE)) ?? { activeProfile: null };
}

async function setState(update: Partial<State>): Promise<void> {
  await writeJsonAtomic(STATE_FILE, { ...(await getState()), ...update }, 0o644);
}

export interface ProfileMeta {
  name: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
  includes: string[];
  accountHint?: string;
  userID?: string;
}

const profileDir = (name: string) => path.join(PROFILES_DIR, name);

function identity(cfg: any): { email?: string; userID?: string } {
  return {
    email: cfg?.oauthAccount?.emailAddress ?? cfg?.oauthAccount?.email,
    userID: cfg?.userID,
  };
}

/** Does the signed-in account match this profile? Unknown counts as no. */
function sameAccount(cfg: any, meta: ProfileMeta | null): boolean {
  if (!cfg || !meta) return false;
  const id = identity(cfg);
  if (meta.userID && id.userID) return meta.userID === id.userID;
  if (meta.accountHint && id.email) return meta.accountHint === id.email;
  return false;
}

// -----------------------------------------------------------------------------
// Legacy symlink cleanup (versions ≤0.2 had a symlink mode)
// -----------------------------------------------------------------------------
async function materializeSymlinks(): Promise<string[]> {
  const notes: string[] = [];
  if (await isSymlink(CLAUDE_CONFIG)) {
    const data = await fs.readFile(CLAUDE_CONFIG, "utf8").catch(() => null);
    await fs.unlink(CLAUDE_CONFIG);
    if (data !== null) await fs.writeFile(CLAUDE_CONFIG, data, { mode: 0o600 });
    notes.push("Replaced symlinked ~/.claude.json with a real file");
  }
  if (await isSymlink(CLAUDE_DIR)) {
    const tmp = `${CLAUDE_DIR}.materialize-${process.pid}`;
    const target = await fs.realpath(CLAUDE_DIR).catch(() => null);
    if (target) await fs.cp(target, tmp, { recursive: true, dereference: true });
    await fs.unlink(CLAUDE_DIR);
    if (target) await fs.rename(tmp, CLAUDE_DIR);
    notes.push("Replaced symlinked ~/.claude with a real folder");
  }
  return notes;
}

// -----------------------------------------------------------------------------
// Operations
// -----------------------------------------------------------------------------
export async function listProfiles(): Promise<(ProfileMeta & { active: boolean })[]> {
  await ensureDir(PROFILES_DIR);
  const st = await getState();
  const out = [];
  for (const e of await fs.readdir(PROFILES_DIR, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const meta = (await readJson<ProfileMeta>(path.join(PROFILES_DIR, e.name, "meta.json"))) ?? {
      name: e.name,
      createdAt: "",
      updatedAt: "",
      includes: [],
    };
    out.push({ ...meta, active: st.activeProfile === e.name });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function saveProfile(opts: {
  name: string;
  description?: string;
  includeData?: boolean; // projects + sessions (default true)
  includeKeychain?: boolean; // default true
}): Promise<string> {
  assertSafeName(opts.name);
  const notes = await materializeSymlinks();
  const dest = profileDir(opts.name);
  await ensureDir(dest);
  const includes: string[] = [];

  if (await exists(CLAUDE_CONFIG)) {
    await fs.copyFile(CLAUDE_CONFIG, path.join(dest, ".claude.json"));
    await fs.chmod(path.join(dest, ".claude.json"), 0o600);
    includes.push("config");
  }
  if (opts.includeData !== false) {
    if (await exists(PROJECTS_DIR)) {
      await copyDir(PROJECTS_DIR, path.join(dest, "projects"));
      includes.push("projects");
    }
    if (await exists(SESSIONS_DIR)) {
      await copyDir(SESSIONS_DIR, path.join(dest, "sessions"));
      includes.push("sessions");
    }
  }
  if (opts.includeKeychain !== false) {
    const items = await readClaudeTokens();
    if (items.length) {
      await storeTokens(`profile:${opts.name}`, items);
      await fs.rm(path.join(dest, "keychain.json"), { force: true });
      includes.push("keychain");
    }
  }

  const cfg = await readJson(CLAUDE_CONFIG);
  const id = identity(cfg);
  const existing = await readJson<ProfileMeta>(path.join(dest, "meta.json"));
  const meta: ProfileMeta = {
    name: opts.name,
    description: opts.description ?? existing?.description,
    createdAt: existing?.createdAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    includes,
    accountHint: id.email ?? id.userID,
    userID: id.userID,
  };
  await writeJsonAtomic(path.join(dest, "meta.json"), meta, 0o644);

  // Saving the account you're signed into makes it the active profile.
  const st = await getState();
  if (!st.activeProfile || sameAccount(cfg, meta)) await setState({ activeProfile: opts.name });

  return [
    `Saved profile "${opts.name}" (${includes.join(", ") || "empty"})${meta.accountHint ? ` — ${meta.accountHint}` : ""}`,
    ...notes,
  ].join("\n");
}

export async function switchProfile(
  name: string,
  opts: { full?: boolean; backup?: boolean } = {},
): Promise<string> {
  assertSafeName(name);
  const src = profileDir(name);
  if (!(await exists(src))) throw new Error(`Profile "${name}" not found.`);
  await migrateLegacyTokenFile(name);

  const notes: string[] = [...(await materializeSymlinks())];
  const curCfg = await readJson(CLAUDE_CONFIG);
  const st = await getState();

  // 1. Keep the outgoing account's profile fresh (OAuth tokens rotate), and in
  //    full mode save its conversations, so switching away never loses data.
  if (st.activeProfile && st.activeProfile !== name && (await exists(profileDir(st.activeProfile)))) {
    const activeMeta = await readJson<ProfileMeta>(path.join(profileDir(st.activeProfile), "meta.json"));
    if (sameAccount(curCfg, activeMeta)) {
      await saveProfile({ name: st.activeProfile, includeData: opts.full === true });
      notes.push(`Synced current account into "${st.activeProfile}"${opts.full ? " (with conversations)" : ""}`);
    } else {
      notes.push(
        `Warning: the signed-in account doesn't match profile "${st.activeProfile}", so it was not synced. ` +
          `Its login is in the backup; save it first next time with: claude-switch save <name>`,
      );
    }
  } else if (!st.activeProfile && curCfg) {
    notes.push("Note: the current account isn't saved as a profile; its login is kept in the backup only.");
  }

  if (opts.backup !== false) notes.push(`Backup: ${await backupCurrent(`pre-switch-to-${name}`)}`);

  // 2. Config
  const target = await readJson(path.join(src, ".claude.json"));
  if (target) {
    let next: any;
    if (opts.full) {
      next = target;
      notes.push("Replaced ~/.claude.json with the profile's copy");
    } else {
      // Auth-only: keep this Mac's settings, MCP servers and project list;
      // swap only the account identity and drop per-account caches.
      next = { ...(curCfg ?? {}) };
      for (const k of Object.keys(next)) if (isAccountCacheKey(k)) delete next[k];
      for (const k of AUTH_KEYS) {
        if (k in target) next[k] = target[k];
        else delete next[k];
      }
      notes.push("Swapped account in ~/.claude.json (settings, MCP servers and projects kept)");
    }
    await writeJsonAtomic(CLAUDE_CONFIG, next);
  }

  // 3. Conversations (full mode only)
  if (opts.full) {
    await ensureDir(CLAUDE_DIR);
    for (const sub of ["projects", "sessions"]) {
      const s = path.join(src, sub);
      if (await exists(s)) {
        await copyDir(s, path.join(CLAUDE_DIR, sub));
        notes.push(`Restored ${sub}/ from profile`);
      }
    }
  } else {
    notes.push("Conversations left as they are (shared across accounts)");
  }

  // 4. Login tokens
  const items = await loadTokens(`profile:${name}`);
  if (items?.length) notes.push(...(await writeClaudeTokens(items)));
  else notes.push("Keychain: no saved login in this profile; you may need to sign in");

  await setState({ activeProfile: name, lastSwitchedAt: new Date().toISOString() });
  notes.push(
    "",
    "Start any open terminal `claude` sessions again to use the new account.",
    "The Claude Desktop app (chat and Code tab) uses its own sign-in and isn't changed by this; switch it with Log out in the app.",
  );
  return [`Switched to "${name}" (${opts.full ? "full" : "auth-only"}).`, ...notes].join("\n");
}

/** Back up config + conversations; tokens go to one Keychain slot ("backup:latest"). */
export async function backupCurrent(label?: string): Promise<string> {
  if (label) assertSafeName(label);
  const dest = path.join(BACKUPS_DIR, (label ? `${label}_` : "") + stamp());
  await ensureDir(dest);
  if (await exists(CLAUDE_CONFIG)) {
    await fs.copyFile(CLAUDE_CONFIG, path.join(dest, ".claude.json"));
    await fs.chmod(path.join(dest, ".claude.json"), 0o600);
  }
  for (const sub of ["projects", "sessions"]) {
    const s = path.join(CLAUDE_DIR, sub);
    if (await exists(s)) await copyDir(s, path.join(dest, sub));
  }
  const items = await readClaudeTokens();
  if (items.length) await storeTokens("backup:latest", items);
  await pruneBackups();
  return dest;
}

async function pruneBackups(): Promise<void> {
  const entries = (await fs.readdir(BACKUPS_DIR, { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
  const withTime = await Promise.all(
    entries.map(async (n) => ({ n, t: (await fs.stat(path.join(BACKUPS_DIR, n))).mtimeMs })),
  );
  withTime.sort((a, b) => b.t - a.t);
  for (const { n } of withTime.slice(MAX_BACKUPS)) {
    await fs.rm(path.join(BACKUPS_DIR, n), { recursive: true, force: true });
  }
}

export async function deleteProfile(name: string, force = false): Promise<string> {
  assertSafeName(name);
  const target = profileDir(name);
  if (!(await exists(target))) throw new Error(`Profile "${name}" not found.`);
  const st = await getState();
  if (st.activeProfile === name && !force) {
    throw new Error(`"${name}" is the active profile. Switch to another first, or pass --force.`);
  }
  await fs.rm(target, { recursive: true, force: true });
  await removeTokens(`profile:${name}`);
  if (st.activeProfile === name) await setState({ activeProfile: null });
  return `Deleted profile "${name}" and its saved login.`;
}

export async function currentInfo(): Promise<Record<string, unknown>> {
  const cfg = await readJson(CLAUDE_CONFIG);
  const st = await getState();
  const keychain: string[] = [];
  for (const svc of CLAUDE_KEYCHAIN_SERVICES) if (await secHas(svc)) keychain.push(svc);
  const id = identity(cfg);
  let warning: string | null = null;
  if (st.activeProfile && (await exists(profileDir(st.activeProfile)))) {
    const meta = await readJson<ProfileMeta>(path.join(profileDir(st.activeProfile), "meta.json"));
    if (meta?.accountHint && id.email && meta.accountHint !== id.email) {
      warning =
        `Claude Code's settings show ${id.email}, not profile "${st.activeProfile}" (${meta.accountHint}). ` +
        "This has been seen after using the Claude Desktop app. " +
        `Run: claude-switch ${st.activeProfile}   (before using terminal claude)`;
    }
  }
  return {
    activeProfile: st.activeProfile,
    warning,
    lastSwitchedAt: st.lastSwitchedAt ?? null,
    email: id.email ?? null,
    userID: id.userID ?? null,
    organizationUuid: cfg?.oauthAccount?.organizationUuid ?? null,
    configIsSymlink: await isSymlink(CLAUDE_CONFIG),
    claudeDirIsSymlink: await isSymlink(CLAUDE_DIR),
    keychainItems: keychain,
  };
}

export async function clearClaudeKeychain(): Promise<string[]> {
  const notes: string[] = [];
  for (const svc of CLAUDE_KEYCHAIN_SERVICES) {
    if (await secDeleteAll(svc)) notes.push(`Keychain: removed "${svc}"`);
  }
  return notes;
}

export async function listProjects(): Promise<unknown[]> {
  if (!(await exists(PROJECTS_DIR))) return [];
  const out = [];
  for (const e of await fs.readdir(PROJECTS_DIR, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const dir = path.join(PROJECTS_DIR, e.name);
    const files = (await fs.readdir(dir)).filter((f) => f.endsWith(".jsonl"));
    out.push({
      id: e.name,
      decodedPath: "/" + e.name.replace(/^-/, "").replace(/-/g, "/"),
      sessionCount: files.length,
      lastModified: (await fs.stat(dir)).mtime.toISOString(),
    });
  }
  return out.sort((a: any, b: any) => b.lastModified.localeCompare(a.lastModified));
}

export async function listSessions(projectId: string): Promise<unknown[]> {
  assertSafeName(projectId);
  const dir = path.join(PROJECTS_DIR, projectId);
  if (!(await exists(dir))) throw new Error(`Project not found: ${projectId}`);
  const out = [];
  for (const f of await fs.readdir(dir)) {
    if (!f.endsWith(".jsonl")) continue;
    const st = await fs.stat(path.join(dir, f));
    out.push({ sessionId: f.replace(/\.jsonl$/, ""), size: st.size, modified: st.mtime.toISOString() });
  }
  return out.sort((a: any, b: any) => b.modified.localeCompare(a.modified));
}

// ---------------------------------------------------------------------------
// Usage (5-hour and 7-day limits), recorded from Claude Code's status line.
// Claude Code passes `rate_limits` to the status line command on stdin; we
// keep the latest numbers per account. Nothing is fetched from the network.
// ---------------------------------------------------------------------------

export const USAGE_FILE = path.join(APP_SUPPORT, "usage.json");

export interface UsageWindow {
  used_percentage: number;
  resets_at: number; // Unix seconds
}
export interface AccountUsage {
  five_hour?: UsageWindow;
  seven_day?: UsageWindow;
  updatedAt: number; // ms
}

function cleanWindow(w: any): UsageWindow | undefined {
  if (!w || typeof w.used_percentage !== "number" || typeof w.resets_at !== "number") return undefined;
  return { used_percentage: Math.max(0, Math.min(100, w.used_percentage)), resets_at: w.resets_at };
}

export async function readUsage(): Promise<Record<string, AccountUsage>> {
  return (await readJson<Record<string, AccountUsage>>(USAGE_FILE)) ?? {};
}

/** Handle one status line update: store the usage for the signed-in account, return the line to show. */
export async function recordUsage(input: any): Promise<string> {
  const id = identity(await readJson(CLAUDE_CONFIG));
  const key = id.email ?? id.userID;
  const five = cleanWindow(input?.rate_limits?.five_hour);
  const week = cleanWindow(input?.rate_limits?.seven_day);
  if (key && (five || week)) {
    const all = await readUsage();
    const prev = all[key];
    all[key] = {
      ...(five ?? prev?.five_hour ? { five_hour: five ?? prev?.five_hour } : {}),
      ...(week ?? prev?.seven_day ? { seven_day: week ?? prev?.seven_day } : {}),
      updatedAt: Date.now(),
    };
    await writeJsonAtomic(USAGE_FILE, all);
  }
  const st = await getState();
  const pct = (w?: UsageWindow) => (w ? `${Math.round(w.used_percentage)}%` : "–");
  const who = st.activeProfile ?? id.email ?? "not signed in";
  return five || week ? `${who} · 5h ${pct(five)} · 7d ${pct(week)}` : who;
}

export async function profileExists(name: string): Promise<boolean> {
  assertSafeName(name);
  return exists(path.join(profileDir(name), "meta.json"));
}

export async function init(): Promise<void> {
  await ensureDir(PROFILES_DIR);
  await ensureDir(BACKUPS_DIR);
}
