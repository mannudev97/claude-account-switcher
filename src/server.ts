#!/usr/bin/env node
/**
 * claude-account-switcher — MCP server (stdio).
 * Uses the same core (and profile store) as the claude-switch CLI.
 * Tool calls run one at a time so overlapping requests can't interleave.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import * as core from "./core.js";
import * as app from "./app.js";

const server = new Server(
  { name: "claude-account-switcher", version: "0.7.1" },
  { capabilities: { tools: {} } },
);

const obj = (properties: Record<string, unknown> = {}, required: string[] = []) => ({
  type: "object",
  properties,
  ...(required.length ? { required } : {}),
});

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "current_account",
      description: "Show the signed-in Claude Code account, the active profile, and Keychain status.",
      inputSchema: obj(),
    },
    { name: "list_profiles", description: "List saved account profiles.", inputSchema: obj() },
    {
      name: "save_profile",
      description:
        "Save the signed-in account as a named profile (config, conversations, and the login token, which is kept in the macOS Keychain).",
      inputSchema: obj(
        {
          name: { type: "string" },
          description: { type: "string" },
          includeData: { type: "boolean", default: true, description: "Copy conversations (projects + sessions)." },
          includeKeychain: { type: "boolean", default: true },
        },
        ["name"],
      ),
    },
    {
      name: "switch_profile",
      description:
        "Switch to a saved profile. By default only the login changes; conversations, memory, settings and MCP servers stay. full=true also swaps conversations (the current ones are saved to the outgoing profile first). restart=true (default) closes the Claude Desktop app and reopens it on the new account a few seconds later, which ends this conversation's current turn; tell the user before calling. With restart=false the user must quit and reopen Claude Code themselves.",
      inputSchema: obj(
        {
          name: { type: "string" },
          full: { type: "boolean", default: false },
          backup: { type: "boolean", default: true },
          restart: { type: "boolean", default: true },
        },
        ["name"],
      ),
    },
    {
      name: "backup_current",
      description: "Back up config and conversations now (login token goes to a Keychain slot).",
      inputSchema: obj({ label: { type: "string" } }),
    },
    {
      name: "delete_profile",
      description: "Delete a saved profile and its saved login. Refuses the active profile unless force=true.",
      inputSchema: obj({ name: { type: "string" }, force: { type: "boolean", default: false } }, ["name"]),
    },
    { name: "list_projects", description: "List Claude Code projects in ~/.claude.", inputSchema: obj() },
    {
      name: "list_sessions",
      description: "List conversation files in a project.",
      inputSchema: obj({ projectId: { type: "string" } }, ["projectId"]),
    },
    {
      name: "clear_keychain",
      description:
        "Sign Claude Code out by removing its login from the Keychain. Requires confirm=true; only do this when the user explicitly asks.",
      inputSchema: obj({ confirm: { type: "boolean" } }, ["confirm"]),
    },
  ],
}));

async function runTool(name: string, a: Record<string, any>): Promise<string> {
  const json = (v: unknown) => JSON.stringify(v, null, 2);
  switch (name) {
    case "current_account":
      return json(await core.currentInfo());
    case "list_profiles":
      return json(await core.listProfiles());
    case "save_profile":
      return core.saveProfile({
        name: String(a.name),
        description: a.description,
        includeData: a.includeData !== false,
        includeKeychain: a.includeKeychain !== false,
      });
    case "switch_profile":
    {
      const opts = { full: a.full === true, backup: a.backup !== false };
      return a.restart === false
        ? core.switchProfile(String(a.name), opts)
        : app.switchWithRestartInBackground(String(a.name), opts);
    }
    case "backup_current":
      return `Backup created: ${await core.backupCurrent(a.label)}`;
    case "delete_profile":
      return core.deleteProfile(String(a.name), a.force === true);
    case "list_projects":
      return json(await core.listProjects());
    case "list_sessions":
      return json(await core.listSessions(String(a.projectId)));
    case "clear_keychain":
      if (a.confirm !== true) throw new Error("Pass confirm=true to sign out.");
      return (await core.clearClaudeKeychain()).join("\n") || "Nothing to clear.";
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// One tool call at a time.
let queue: Promise<unknown> = Promise.resolve();

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params;
  const run = queue.then(() => runTool(name, args as Record<string, any>));
  queue = run.catch(() => undefined);
  try {
    return { content: [{ type: "text", text: await run }] };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { content: [{ type: "text", text: `Error: ${msg}` }], isError: true };
  }
});

async function main() {
  await core.init();
  await server.connect(new StdioServerTransport());
  console.error("claude-account-switcher MCP running on stdio");
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
