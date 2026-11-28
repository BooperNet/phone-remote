import AgentCore
import AppKit
import ServiceManagement

final class AppDelegate: NSObject, NSApplicationDelegate {
    private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    private let sink = CGInputSink()
    private lazy var agent = AgentSession(sink: sink)
    private let connection: Connection
    private var lastServiceMessage = Date()
    private var reportedStatus: (Bool, Bool)?

    private let stateItem = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let permissionItem = NSMenuItem(title: "", action: #selector(fixPermission), keyEquivalent: "")
    private let pauseItem = NSMenuItem(title: "Stop Remote Control", action: #selector(togglePause), keyEquivalent: "s")
    private let loginItem = NSMenuItem(title: "Launch at Login", action: #selector(toggleLogin), keyEquivalent: "")

    init(serviceURL: URL) {
        connection = Connection(url: serviceURL)
        super.init()
    }

    func applicationDidFinishLaunching(_ n: Notification) {
        let menu = NSMenu()
        stateItem.isEnabled = false
        for i in [permissionItem, pauseItem, loginItem] { i.target = self }
        menu.addItem(stateItem)
        menu.addItem(permissionItem)
        menu.addItem(.separator())
        menu.addItem(pauseItem)
        menu.addItem(loginItem)
        menu.addItem(.separator())
        menu.addItem(NSMenuItem(title: "Quit Booper Remote", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))
        statusItem.menu = menu

        agent.permitted = Permission.granted
        if !agent.permitted { Permission.request() }
        agent.onActivityChange = { [weak self] _ in self?.refresh() }

        connection.onState = { [weak self] state in
            guard let self else { return }
            if state != .connected { self.agent.disconnected() }
            if state == .connected { self.reportedStatus = nil; self.reportStatus() }
            self.refresh()
        }
        connection.onMessage = { [weak self] msg in
            guard let self else { return }
            self.lastServiceMessage = Date()
            if msg == .ping { self.connection.send(AgentOutbound.pong) }
            self.agent.handle(msg)
            self.refresh()
        }
        connection.start()

        // Housekeeping: permission changes, the held-input watchdog, a dead link.
        Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.tick() }

        // Release everything when the Mac sleeps or the screen locks.
        let ws = NSWorkspace.shared.notificationCenter
        ws.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { [weak self] _ in
            self?.agent.releaseAll()
        }
        ws.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            self?.connection.reconnectNow()
        }
        DistributedNotificationCenter.default().addObserver(
            forName: .init("com.apple.screenIsLocked"), object: nil, queue: .main
        ) { [weak self] _ in self?.agent.releaseAll() }

        refresh()
    }

    func applicationWillTerminate(_ n: Notification) {
        agent.releaseAll()
        connection.stop()
    }

    private func tick() {
        let granted = Permission.granted
        if granted != agent.permitted {
            agent.permitted = granted
            reportStatus()
            refresh()
        }
        agent.tick()
        if connection.state == .connected, Date().timeIntervalSince(lastServiceMessage) > 15 {
            connection.reconnectNow()
        }
    }

    private func reportStatus() {
        let s = (agent.permitted, agent.paused)
        if let r = reportedStatus, r == s { return }
        reportedStatus = s
        connection.send(AgentOutbound.status(accessibility: s.0, paused: s.1))
    }

    private func refresh() {
        let controlling = connection.state == .connected && agent.controlling
        let symbol: String
        let tint: NSColor?
        if agent.paused {
            (symbol, tint) = ("hand.raised.slash", .systemOrange)
        } else if controlling {
            (symbol, tint) = ("hand.point.up.left.fill", .controlAccentColor)
        } else if connection.state == .connected {
            (symbol, tint) = ("hand.point.up.left", nil)
        } else {
            (symbol, tint) = ("hand.point.up.left.and.text", .tertiaryLabelColor)
        }
        let img = NSImage(systemSymbolName: symbol, accessibilityDescription: "Booper Remote")
        img?.isTemplate = tint == nil
        statusItem.button?.image = img
        statusItem.button?.contentTintColor = tint

        stateItem.title = switch (connection.state, agent.paused, controlling) {
        case (_, true, _): "Paused — remote input blocked"
        case (.connected, _, true): "● Remote control ACTIVE"
        case (.connected, _, false): "Connected — no active session"
        case (.connecting, _, _): "Connecting…"
        case (.unauthorized, _, _): "Not paired (run pair script)"
        case (.disconnected, _, _): "Service unreachable — retrying"
        }
        permissionItem.title = agent.permitted ? "Accessibility: granted" : "Accessibility: NOT granted — Open Settings…"
        permissionItem.isEnabled = !agent.permitted
        pauseItem.title = agent.paused ? "Resume Remote Control" : "Stop Remote Control"
        loginItem.state = SMAppService.mainApp.status == .enabled ? .on : .off
    }

    @objc private func togglePause() {
        agent.paused.toggle()
        reportStatus()
        refresh()
    }

    @objc private func fixPermission() {
        Permission.request()
        Permission.openSettings()
    }

    @objc private func toggleLogin() {
        do {
            if SMAppService.mainApp.status == .enabled { try SMAppService.mainApp.unregister() }
            else { try SMAppService.mainApp.register() }
        } catch {
            NSLog("Launch at login change failed: %@", error.localizedDescription)
        }
        refresh()
    }
}
