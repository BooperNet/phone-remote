import Foundation

/// What actually injects events. Implemented with CGEvent in the app, faked in tests.
public protocol InputSink: AnyObject {
    func move(dx: Int, dy: Int, dragging: MouseButton?)
    func button(_ b: MouseButton, down: Bool)
    func click(_ b: MouseButton, count: Int)
    func scroll(dx: Int, dy: Int)
    func type(_ text: String)
    func key(_ k: KeyName, mods: Set<Modifier>)
    /// Force every modifier key up (safety net against a stuck ⌃/⌘/⌥/⇧).
    func releaseModifiers()
}

/// Applies service messages to an InputSink while enforcing the safety rules:
/// - input only while a session is active, permission is granted, and not paused
/// - track held buttons so every stop/disconnect/timeout releases them
/// - a watchdog releases held buttons if the service goes silent
public final class AgentSession {
    public private(set) var sessionActive = false
    public private(set) var held: Set<MouseButton> = []
    public var paused = false { didSet { if paused { releaseAll() } } }
    public var permitted = false { didSet { if !permitted { releaseAll() } } }
    public var onActivityChange: ((Bool) -> Void)?

    private let sink: InputSink
    private var lastMessageAt: Date
    private let watchdog: TimeInterval
    private let now: () -> Date

    public init(sink: InputSink, watchdog: TimeInterval = 12, now: @escaping () -> Date = Date.init) {
        self.sink = sink
        self.watchdog = watchdog
        self.now = now
        self.lastMessageAt = now()
    }

    /// True while a remote session can actually move the pointer.
    public var controlling: Bool { sessionActive && permitted && !paused }

    public func handle(_ msg: ServiceMessage) {
        lastMessageAt = now()
        switch msg {
        case .ping:
            return
        case .release:
            releaseAll()
            return
        case .session(let active):
            releaseAll()
            setSession(active)
            return
        default:
            break
        }
        guard controlling else { return }
        switch msg {
        case .move(let dx, let dy):
            sink.move(dx: dx, dy: dy, dragging: held.contains(.left) ? .left : (held.contains(.right) ? .right : nil))
        case .button(let b, let down):
            if down, !held.contains(b) { held.insert(b); sink.button(b, down: true) }
            if !down, held.contains(b) { held.remove(b); sink.button(b, down: false) }
        case .click(let b, let count):
            // A click while that button is held would confuse apps; release first.
            if held.contains(b) { held.remove(b); sink.button(b, down: false) }
            sink.click(b, count: count)
        case .scroll(let dx, let dy):
            sink.scroll(dx: dx, dy: dy)
        case .text(let s):
            sink.type(s)
        case .key(let k, let mods):
            sink.key(k, mods: mods)
        case .ping, .release, .session:
            break
        }
    }

    /// Connection to the service was lost or closed.
    public func disconnected() {
        releaseAll()
        setSession(false)
    }

    /// Call periodically (e.g. every second).
    public func tick() {
        if !held.isEmpty, now().timeIntervalSince(lastMessageAt) > watchdog {
            releaseAll()
        }
    }

    public func releaseAll() {
        for b in held.sorted(by: { $0.rawValue < $1.rawValue }) { sink.button(b, down: false) }
        held.removeAll()
        sink.releaseModifiers()
    }

    private func setSession(_ active: Bool) {
        guard sessionActive != active else { return }
        sessionActive = active
        onActivityChange?(active)
    }
}
