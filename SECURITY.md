# Security policy

This tool handles Claude Code login tokens, so security reports are taken seriously.

## Reporting a vulnerability

Please **do not open a public issue**. Report it privately instead:
**Security → Report a vulnerability** on this repository's GitHub page.

You'll get a reply as soon as possible. Please include the steps to reproduce and the version (`claude-switch --version` or `package.json`).

## How releases are protected

- Only the owner can push to this repository. Changes from other people come in as pull requests and are reviewed before merging.
- `main` can't be force-pushed or deleted, so published history can't be rewritten.
- CI runs only GitHub's own actions, pinned to exact commits, with a read-only token. Workflows from outside contributors need the owner's approval before they run.
- Runtime dependency: only `@modelcontextprotocol/sdk`, locked in `package-lock.json`. The installer uses `npm ci`, so it installs exactly the locked versions.
- npm releases are published only by the owner, from a 2FA-protected account.

## Checking what you install

- The tool makes **no network requests**. It only reads and writes `~/.claude.json`, `~/.claude/`, its own folder in `~/Library/Application Support/ClaudeAccountSwitcher/`, and the macOS Keychain (through `/usr/bin/security`).
- All the logic is in four small files: `src/core.ts`, `src/app.ts`, `src/cli.ts` and `src/server.ts`. Read them before installing. The optional menu bar app, `menubar/main.swift`, is compiled on your own Mac and only runs the `claude-switch` CLI. `src/app.ts` only runs `/usr/bin/osascript` (to check whether the Claude app is running and ask it to quit) and `/usr/bin/open` (to reopen it).
