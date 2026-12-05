# claude-account-switcher

Switch between **your own** Claude Code accounts on macOS (for example personal and work, or a Pro plan and a Team seat) **without losing your conversations or memory**.

Claude Code has no built-in account switcher in the Desktop app. Signing out and in again works, but it's easy to lose track of logins and settings. This tool saves each account as a named profile and swaps between them in one command.

### What follows the switch

| | Follows `claude-switch use`? |
|---|---|
| Terminal `claude` CLI | Yes |
| Claude Desktop app: **Code tab** | Yes (`claude-switch <name>` closes and reopens the app for you) |
| Claude Desktop app: its own sign-in (chat, the account shown in the app) | No. It's stored separately by the app. Switch it with **Log out** in the app. |

Both the CLI and the Code tab read `~/.claude.json`, `~/.claude/` and the Keychain item `Claude Code-credentials`, which is what this tool swaps.

> **Use it only with accounts that belong to you.** Sharing a Claude account, or signing into someone else's account to get past your usage limits, is against Anthropic's terms and can get the accounts suspended. If you keep hitting limits, look at a higher plan, extra usage, or an API key.

## Quick start

📦 npm: [@mannu1224/claude-account-switcher](https://www.npmjs.com/package/@mannu1224/claude-account-switcher) · 💻 GitHub: [mannudev97/claude-account-switcher](https://github.com/mannudev97/claude-account-switcher)

**You need:** macOS 13+ and Node 18+. Check with `node -v`; if it's missing, install it with `brew install node`.

**1. Install:**

```bash
npm install -g @mannu1224/claude-account-switcher && claude-switch setup
```

Then quit Claude (Cmd+Q) and reopen it. A menu bar icon (two people in a circle) appears.

<details>
<summary>Or install from GitHub, and what setup does</summary>

```bash
git clone https://github.com/mannudev97/claude-account-switcher.git && cd claude-account-switcher && ./install.sh
```

Both routes do the same setup: `./install.sh` builds the CLI, links `claude-switch` globally and runs `claude-switch setup`, which registers the MCP server with Claude Code for all your projects (user scope), turns on usage tracking and builds the menu bar app on your Mac (see below). If the `claude` CLI isn't on your PATH, setup adds the MCP entry to `~/.claude.json` itself, after making a backup.

</details>

**2. Save your current account:** click the icon → **Save Current Account As…** → type a name, such as `work`. (Or in Terminal: `claude-switch save work`.)

**3. Add your second account:**

- Quit Claude (Cmd+Q).
- Remove Claude Code's login from this Mac. Your saved copy from step 2 isn't touched, and the Desktop app's own sign-in stays as it is:

  ```bash
  security delete-generic-password -s "Claude Code-credentials"
  ```

- Run `claude`, type `/login`, sign in with your other account, then type `/exit`.
- Click the icon → **Save Current Account As…** → type a name, such as `personal`.

**4. Switch:** click the icon and pick an account. Claude closes and reopens on that account. You can also use Terminal (`claude-switch work`) or ask "switch to work" in the Code tab.

**5. Check usage:** click the icon → **Check Usage in Terminal**. It shows the 5-hour and weekly limits for the active account, and it works even if you only use the Desktop app. To check the other account, switch to it first.

**Update:**

```bash
npm update -g @mannu1224/claude-account-switcher && claude-switch setup
```

(For a GitHub install: `git pull && ./install.sh` in the cloned folder.)

Notes:

- Use it only with accounts that belong to you (see the warning above).
- It switches Claude Code (the Code tab and terminal `claude`). The Desktop app's chat sign-in doesn't change.
- It makes no network requests, logins stay in the macOS Keychain, and releases need 2FA.
- Building the menu bar app needs Apple's command line tools (`xcode-select --install`). Without them, the CLI still works.
- macOS may ask for Keychain access, or whether the app can control "Claude". Click **Allow** or **OK**.

### Guided setup with Claude Code

Prefer to be walked through it? Paste this into Claude Code (the Code tab or terminal `claude`):

```
Help me set up @mannu1224/claude-account-switcher (https://github.com/mannudev97/claude-account-switcher), so I can switch between my own Claude Code accounts on this Mac without losing conversations or memory.

1. Before installing, read the source on GitHub (src/*.ts, menubar/main.swift) and tell me in plain words what it changes on my Mac. Confirm it makes no network calls.
2. Check that I have macOS 13+ and Node 18+.
3. Run: npm install -g @mannu1224/claude-account-switcher && claude-switch setup
4. Walk me through saving my current account and adding my second one, one step at a time, waiting for me after each step.
5. Show me how to switch and check usage from the menu bar.
Both accounts are mine. If anything fails, run `claude-switch info` and `claude-switch --version` and fix it from that output.
```

### Share it

> Switch between your own Claude Code accounts on Mac without losing conversations. Menu bar icon, one-click switch, and a usage check per account. `npm i -g @mannu1224/claude-account-switcher && claude-switch setup`. https://github.com/mannudev97/claude-account-switcher

## Menu bar app

The installer builds **Claude Account Switcher** into `~/Applications` and starts it. Its menu shows:

- which account Claude Code is signed into,
- your saved accounts (a check mark shows the active one). Click one to switch: it asks first, then closes the Claude app, switches and reopens it,
- under each account, its **5-hour** and **weekly** usage with reset times (see below),
- **Check Usage in Terminal**: opens Terminal with Claude Code's `/usage` for the signed-in account. It works even if you only use the Desktop app (it falls back to the app's built-in Claude Code),
- **Save Current Account As…**, **Show Last Switch Log**, **Open at Login** and **Help**.

It's a small Swift app (`menubar/main.swift`) that runs the same `claude-switch` commands, so it never touches login tokens itself and makes no network requests. It's compiled on your own Mac and ad-hoc signed, so macOS doesn't block it as a download from an unknown developer. Building it needs Apple's command line tools (`xcode-select --install`); without them the installer skips it and everything else still works. It needs macOS 13 or later.

### If you quit the menu bar app

Start it again any of these ways:

1. **Spotlight:** press **Cmd+Space**, type **Claude Account Switcher**, press **Enter**.
2. **Finder:** open your home folder → **Applications** (the one inside your home folder, not the main Applications folder) → double-click **Claude Account Switcher**.
3. **Terminal:**

   ```bash
   open ~/Applications/"Claude Account Switcher.app"
   ```

The icon comes back with all your saved accounts. To have it start every time you log in, click the icon and tick **Open at Login**. If the app is missing (for example after deleting it), `claude-switch setup` rebuilds and starts it.

## How it works

- **Profiles** keep a copy of `~/.claude.json`, and optionally your conversations (`~/.claude/projects`, `~/.claude/sessions`).
- **Login tokens stay in the macOS Keychain.** They're saved under the Keychain service `ClaudeAccountSwitcher`, never in plain files. Saved logins are split into small chunks and written through `security -i` on stdin, so they never show up in a process's command-line arguments.
  One exception: when you **switch**, Claude Code's own login item (about 4–5 KB) is written back in one piece. That's too long for `security -i`, which rejects lines over about 4 KB, so it's passed to `/usr/bin/security` as a hex argument for the few milliseconds the command runs. On macOS only your own user account (or root) can read another process's arguments.
- **Default switch = login only.** Your conversations, memory, settings, plugins and MCP servers stay exactly where they are, and only the account changes. Per-account caches in `~/.claude.json` are cleared so Claude Code fetches fresh ones for the new account.
- **Tokens stay fresh.** Claude Code refreshes OAuth tokens over time. When you switch away from an account, its profile is updated with the latest token first, so switching back doesn't hand you an expired login.
- **Backups:** every switch first backs up your config and conversations to `~/Library/Application Support/ClaudeAccountSwitcher/backups/` (the latest 10 are kept).

## Usage

```bash
claude-switch save work            # save the account you're signed into
# In Claude Code, sign out and sign in with your other account, then:
claude-switch save personal

claude-switch work                 # switch: closes the Claude app, switches, reopens it
claude-switch personal             # and back

claude-switch list                 # * marks the active profile
claude-switch info                 # signed-in account + Keychain status

claude-switch use work             # switch without touching the app (quit it yourself first)
claude-switch use personal --full  # also swap conversations (see below)

claude-switch backup               # manual backup
claude-switch delete old           # remove a profile and its saved login
```

### Switching in one step

`claude-switch <name>` (the same as `claude-switch use <name> --restart`):

1. asks the Claude Desktop app to quit, the same as Cmd+Q, and waits until it has closed,
2. switches the login,
3. reopens the app.

If the app doesn't close within 30 seconds (a task is still running, or a dialog is open), **nothing is switched**. The first time, macOS may ask whether Terminal can control "Claude": click **OK**.

Restart any terminal `claude` sessions yourself after a switch. If you use `use` without `--restart`, quit Claude Code completely (Cmd+Q) first and reopen it afterwards; if it's running while you switch, it may write its old settings back over the new ones.

### Usage per account in the menu bar

Claude Code passes the 5-hour and 7-day usage percentages to its [status line](https://code.claude.com/docs/en/statusline). The installer sets the status line to `claude-switch statusline`, which saves the latest numbers for the signed-in account and shows a short line like `k · 5h 24% · 7d 41%`. The menu bar app shows them under each account.

- **They update only from terminal `claude`, not the Desktop app's Code tab.** The Code tab runs Claude Code without its terminal interface, so the status line (and the usage numbers that come with it) never runs there, and Claude Code offers no other local source for them. If you work in the Desktop app, click **Check Usage in Terminal** in the menu (or type `/usage` in the Code tab) for current numbers. Sending a message in that Terminal window also refreshes the menu.
- The numbers update while you use `claude` on that account. An account you haven't used in Terminal since installing shows "not recorded yet". The menu shows when each figure was last updated and flags figures older than 30 minutes as possibly out of date.
- Nothing is fetched from the network, and no login token is used. It only records what Claude Code already hands to the status line.
- Claude Code provides these numbers for Pro, Max and Ultra plans, after the first reply in a session.
- If you already have your own status line, the installer leaves it alone and prints a line you can add to it.

### Which account am I on, and how much is left?

- **Account:** run `claude-switch info`, or in the Desktop app's Code tab ask "which account am I using?".
- **Usage limits:** in Claude Code (the Code tab or terminal `claude`), type `/usage`. It shows the limits for the account that's signed in right now. To see another account's usage, switch to it first. This tool never contacts Anthropic, so it can't show usage itself.

### Login only (default) vs `--full`

| | Default | `--full` |
|---|---|---|
| Account / login | switched | switched |
| Conversations + memory | **kept, shared by both accounts** | replaced with the profile's copy |
| Settings, MCP servers, plugins | kept | config replaced with the profile's copy |

With `--full`, the current conversations are saved to the outgoing profile before the swap, so nothing is lost. You can switch back with `--full` to get them again.

## Inside Claude Code (MCP)

Ask things like "which account am I using?", "list my saved accounts", "save this account as work" or "switch to personal". Switching from inside the Code tab closes the app and reopens it on the new account a couple of seconds later (`restart: false` skips that). Tools: `current_account`, `list_profiles`, `save_profile`, `switch_profile`, `backup_current`, `delete_profile`, `list_projects`, `list_sessions`, `clear_keychain` (signs you out; requires `confirm: true`).

Tool calls run one at a time, so overlapping requests can't interleave. If a switch from inside the app doesn't reopen it, see `~/Library/Application Support/ClaudeAccountSwitcher/last-switch.log`.

## Keychain prompts

macOS may ask whether `security` can access a Claude Code Keychain item. Click **Allow** (or **Always Allow**). After a switch, Claude Code itself may ask once to access its login item, because the item was rewritten. No `sudo` is needed.

## Testing

The test suite runs everything against a throwaway home folder, a fake `security` command and a fake Claude app, so it never touches your real account, Keychain or app:

```bash
npm test
```

## Troubleshooting

If something goes wrong, run these two commands and include their output when you ask for help or open an issue:

```bash
claude-switch info
claude-switch --version
```

They show which account is signed in, whether its login is saved, and which version you have. They never print a login token, but `info` does show your email and account IDs: blank those out before posting the output in a public issue.

- **"Keychain write failed"**: update to v0.3.1 or later (`git pull && ./install.sh`).
- **The app didn't reopen after a switch from the Code tab**: see `~/Library/Application Support/ClaudeAccountSwitcher/last-switch.log`.
- **Claude Code shows the login screen after a switch**: that profile has no saved login. Sign in again, then `claude-switch save <name>`.

Report security problems privately, as described in [SECURITY.md](SECURITY.md), not in a public issue.

## Known limits

- macOS only.
- Profiles with `--full` copies of conversations can take a lot of disk space.
- `--symlink` mode from v0.2 was removed because it hid `~/.claude` settings and plugins. If you used it, the next `save` or `use` turns the symlinks back into real files.
- Upgrading from v0.2: old `keychain.json` token files in profiles are moved into the Keychain and deleted the first time each profile is used. Delete old backups in `~/Library/Application Support/ClaudeAccountSwitcher/backups/` yourself, because v0.2 backups may contain plain token files.

## Security

The tool makes no network requests, and the whole thing is four small files in `src/` plus the menu bar app in `menubar/main.swift`. To close and reopen the app it only runs `/usr/bin/osascript` and `/usr/bin/open`. See [SECURITY.md](SECURITY.md) to report a problem privately, and for how releases are protected.

## Uninstall

```bash
npm uninstall -g @mannu1224/claude-account-switcher   # or, for a GitHub install: npm unlink -g @mannu1224/claude-account-switcher
claude mcp remove -s user claude-account-switcher
osascript -e 'quit app "Claude Account Switcher"'; rm -rf ~/Applications/"Claude Account Switcher.app"
```

If the installer set your status line, remove the `statusLine` entry from `~/.claude/settings.json` (a backup from before is at `~/.claude/settings.json.bak-claude-account-switcher`).

Then delete `~/Library/Application Support/ClaudeAccountSwitcher`, and remove the `ClaudeAccountSwitcher` items in Keychain Access if you want the saved logins gone.
