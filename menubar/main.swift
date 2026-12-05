// Claude Account Switcher: menu bar app.
// A thin front end for the `claude-switch` CLI: every action runs the CLI,
// so the menu does exactly what the terminal commands do. It never reads
// or handles login tokens itself.
//
// Built locally by install.sh with swiftc; it has no network access.

import AppKit
import ServiceManagement

let supportDir = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Application Support/ClaudeAccountSwitcher")
let repoURL = URL(string: "https://github.com/mannudev97/claude-account-switcher#readme")!

/// Where node and the CLI live, written by install.sh.
struct Paths: Decodable { let node: String; let cli: String }

struct UsageWindow: Decodable { let used_percentage: Double; let resets_at: Double }
struct Usage: Decodable { let five_hour: UsageWindow?; let seven_day: UsageWindow?; let updatedAt: Double }
struct Profile: Decodable { let name: String; let accountHint: String?; let active: Bool; let usage: Usage? }
struct State: Decodable { let email: String?; let activeProfile: String?; let mismatch: Bool?; let profiles: [Profile] }

func isSafeName(_ s: String) -> Bool {
    s != "." && s != ".." && !s.isEmpty && s.range(of: "^[A-Za-z0-9._-]+$", options: .regularExpression) != nil
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private var statusItem: NSStatusItem!
    private var busyText: String?

    func applicationDidFinishLaunching(_ notification: Notification) {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        statusItem.button?.image = NSImage(systemSymbolName: "person.2.circle",
                                           accessibilityDescription: "Claude account switcher")
        let menu = NSMenu()
        menu.delegate = self
        statusItem.menu = menu
    }

    // MARK: running the CLI

    private func loadPaths() -> Paths? {
        let url = supportDir.appendingPathComponent("menubar.json")
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(Paths.self, from: data)
    }

    /// Runs `node cli.js <args>` and returns (exit code, combined output).
    private func runCLI(_ args: [String]) -> (Int32, String) {
        guard let paths = loadPaths() else {
            return (1, "Setup file not found. Run ./install.sh again in the claude-account-switcher folder.")
        }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: paths.node)
        p.arguments = [paths.cli] + args
        let pipe = Pipe()
        p.standardOutput = pipe
        p.standardError = pipe
        do { try p.run() } catch { return (1, "Couldn't run claude-switch: \(error.localizedDescription)") }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        return (p.terminationStatus, String(decoding: data, as: UTF8.self))
    }

    // MARK: menu

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()

        if let busy = busyText {
            menu.addItem(disabled(busy))
            menu.addItem(.separator())
        }

        let (code, out) = runCLI(["list", "--json"])
        if code == 0, let state = try? JSONDecoder().decode(State.self, from: Data(out.utf8)) {
            menu.addItem(disabled("Terminal claude: \(state.email ?? "not signed in")"))
            let desktop = disabled("Claude app (chat, Code tab): uses its own sign-in")
            desktop.toolTip = "The Claude Desktop app always uses the account it's signed into. "
                + "Switch it with Log out in the app; this menu can't change it."
            menu.addItem(desktop)
            if state.mismatch == true, let active = state.activeProfile {
                menu.addItem(disabled("⚠︎ Account changed since your switch. Click \"\(active)\" to switch back."))
            }
            menu.addItem(.separator())
            if state.profiles.isEmpty {
                menu.addItem(disabled("No saved accounts yet"))
            } else {
                menu.addItem(disabled("Switch terminal claude to"))
                for p in state.profiles {
                    let title = p.accountHint.map { "\(p.name)  (\($0))" } ?? p.name
                    let item = NSMenuItem(title: title, action: #selector(switchTo(_:)), keyEquivalent: "")
                    item.target = self
                    item.representedObject = p.name
                    item.state = p.active ? .on : .off
                    item.isEnabled = busyText == nil
                    menu.addItem(item)
                    for line in usageLines(p.usage) {
                        let u = disabled(line)
                        u.indentationLevel = 1
                        menu.addItem(u)
                    }
                }
            }
        } else {
            menu.addItem(disabled("claude-switch isn't working"))
            menu.addItem(disabled(String(out.prefix(80))))
        }

        menu.addItem(.separator())
        let check = action("Check Usage in Terminal", #selector(checkUsage))
        check.toolTip = "Opens terminal claude's /usage for the account shown at the top. "
            + "For the Claude app's own account, type /usage in its Code tab."
        check.isEnabled = busyText == nil
        menu.addItem(check)
        menu.addItem(action("Save Current Account As…", #selector(saveCurrent)))
        let login = action("Open at Login", #selector(toggleLogin(_:)))
        login.state = SMAppService.mainApp.status == .enabled ? .on : .off
        menu.addItem(login)
        menu.addItem(action("Help", #selector(openHelp)))
        menu.addItem(.separator())
        menu.addItem(action("Quit Account Switcher", #selector(quit)))
    }

    /// "5-hour: 23% · resets 3:40 PM" etc. Numbers come from Claude Code's status line.
    private func usageLines(_ usage: Usage?) -> [String] {
        guard let usage else { return ["usage: not recorded yet (run `claude` in Terminal on this account)"] }
        let now = Date()
        func line(_ label: String, _ w: UsageWindow?, _ format: String) -> String? {
            guard let w else { return nil }
            let reset = Date(timeIntervalSince1970: w.resets_at)
            // After a reset we don't know how much was used since (e.g. in the Desktop app).
            if reset <= now { return "\(label): window reset, new usage not recorded yet" }
            let f = DateFormatter()
            f.dateFormat = Calendar.current.isDateInToday(reset) ? "h:mm a" : format
            return "\(label): \(Int(w.used_percentage.rounded()))% used · resets \(f.string(from: reset))"
        }
        var lines = [line("5-hour", usage.five_hour, "EEE h:mm a"), line("Weekly", usage.seven_day, "EEE d MMM, h:mm a")]
            .compactMap { $0 }
        let ago = RelativeDateTimeFormatter().localizedString(
            for: Date(timeIntervalSince1970: usage.updatedAt / 1000), relativeTo: now)
        let updated = Date(timeIntervalSince1970: usage.updatedAt / 1000)
        // Older than 30 minutes: probably out of date (Desktop app use isn't counted).
        lines.append(now.timeIntervalSince(updated) > 30 * 60 ? "updated \(ago), may be out of date" : "updated \(ago)")
        return lines
    }

    private func disabled(_ title: String) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        item.isEnabled = false
        return item
    }

    private func action(_ title: String, _ sel: Selector) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: sel, keyEquivalent: "")
        item.target = self
        return item
    }

    // MARK: actions

    @objc private func switchTo(_ sender: NSMenuItem) {
        guard let name = sender.representedObject as? String, isSafeName(name), busyText == nil else { return }
        let confirm = NSAlert()
        confirm.messageText = "Switch terminal claude to \"\(name)\"?"
        confirm.informativeText = "Start any open terminal claude sessions again afterwards. Conversations and memory are kept.\n\n"
            + "The Claude Desktop app (chat and Code tab) isn't changed: it always uses its own sign-in. To switch it, use Log out in the app."
        confirm.addButton(withTitle: "Switch")
        confirm.addButton(withTitle: "Cancel")
        NSApp.activate(ignoringOtherApps: true)
        guard confirm.runModal() == .alertFirstButtonReturn else { return }

        busyText = "Switching to \(name)…"
        DispatchQueue.global(qos: .userInitiated).async {
            let (code, out) = self.runCLI([name])
            DispatchQueue.main.async {
                self.busyText = nil
                if code != 0 { self.show("Switch failed", out) }
            }
        }
    }

    @objc private func saveCurrent() {
        let alert = NSAlert()
        alert.messageText = "Save the signed-in account"
        alert.informativeText = "Name for this account (letters, digits, dot, dash, underscore):"
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 240, height: 24))
        field.placeholderString = "work"
        alert.accessoryView = field
        alert.addButton(withTitle: "Save")
        alert.addButton(withTitle: "Cancel")
        NSApp.activate(ignoringOtherApps: true)
        alert.window.initialFirstResponder = field
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        let name = field.stringValue.trimmingCharacters(in: .whitespaces)
        guard isSafeName(name) else {
            show("Invalid name", "Use only letters, digits, dot, dash and underscore.")
            return
        }
        let (code, out) = runCLI(["save", name])
        show(code == 0 ? "Saved" : "Save failed", out)
    }

    /// Opens Terminal running `claude "/usage"` for the signed-in account. Uses a .command file,
    /// so it needs no permission to control Terminal. Falls back to the Desktop app's bundled
    /// Claude Code if `claude` isn't on your PATH.
    @objc private func checkUsage() {
        let dir = supportDir.appendingPathComponent("usage-check")
        let script = supportDir.appendingPathComponent("check-usage.command")
        let body = """
        #!/bin/zsh -l
        clear
        echo "Usage for the account terminal claude is signed into. Type /exit (or close the window) when done."
        echo "(For the Claude Desktop app's own account, type /usage in its Code tab.)"
        echo "Sending any message here also refreshes the numbers in the menu bar."
        echo
        CLAUDE="$(command -v claude)"
        if [ -z "$CLAUDE" ]; then
          CLAUDE="$(ls -t "$HOME/Library/Application Support/Claude/claude-code"/*/*/claude.app/Contents/MacOS/claude 2>/dev/null | head -1)"
        fi
        if [ -z "$CLAUDE" ]; then
          echo "Claude Code wasn't found. In the Claude app's Code tab, type /usage instead."
          exit 1
        fi
        mkdir -p "\(dir.path)" && cd "\(dir.path)"
        exec "$CLAUDE" "/usage"

        """
        do {
            try FileManager.default.createDirectory(at: supportDir, withIntermediateDirectories: true)
            try body.write(to: script, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: script.path)
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
            p.arguments = ["-a", "Terminal", script.path]
            try p.run()
        } catch {
            show("Couldn't open Terminal", error.localizedDescription)
        }
    }

    @objc private func toggleLogin(_ sender: NSMenuItem) {
        do {
            if SMAppService.mainApp.status == .enabled {
                try SMAppService.mainApp.unregister()
            } else {
                try SMAppService.mainApp.register()
            }
        } catch {
            show("Couldn't change Open at Login",
                 "\(error.localizedDescription)\n\nYou can add the app yourself in System Settings > General > Login Items.")
        }
    }

    @objc private func openHelp() { NSWorkspace.shared.open(repoURL) }

    @objc private func quit() { NSApp.terminate(nil) }

    private func show(_ title: String, _ text: String) {
        let a = NSAlert()
        a.messageText = title
        a.informativeText = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(1500))
        NSApp.activate(ignoringOtherApps: true)
        a.runModal()
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
