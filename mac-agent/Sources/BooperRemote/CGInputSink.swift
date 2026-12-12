import AgentCore
import AppKit
import CoreGraphics

/// Injects input into the logged-in session with CoreGraphics events.
final class CGInputSink: InputSink {
    private let source = CGEventSource(stateID: .hidSystemState)

    private var location: CGPoint {
        CGEvent(source: nil)?.location ?? .zero
    }

    /// Clamp to the union of all displays so the pointer can't be pushed off-screen.
    private func clampToDisplays(_ p: CGPoint) -> CGPoint {
        var count: UInt32 = 0
        CGGetActiveDisplayList(0, nil, &count)
        var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
        CGGetActiveDisplayList(count, &ids, &count)
        let rects = ids.map { CGDisplayBounds($0) }
        if rects.contains(where: { $0.contains(p) }) { return p }
        // Snap to the nearest point on the nearest display.
        var best = p
        var bestDist = CGFloat.infinity
        for r in rects {
            let q = CGPoint(x: min(max(p.x, r.minX), r.maxX - 1), y: min(max(p.y, r.minY), r.maxY - 1))
            let d = hypot(q.x - p.x, q.y - p.y)
            if d < bestDist { bestDist = d; best = q }
        }
        return best
    }

    func move(dx: Int, dy: Int, dragging: MouseButton?) {
        let p = clampToDisplays(CGPoint(x: location.x + CGFloat(dx), y: location.y + CGFloat(dy)))
        let type: CGEventType
        let button: CGMouseButton
        switch dragging {
        case .left: (type, button) = (.leftMouseDragged, .left)
        case .right: (type, button) = (.rightMouseDragged, .right)
        case nil: (type, button) = (.mouseMoved, .left)
        }
        let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: button)
        e?.flags = [] // remote pointer events never carry modifiers
        e?.setIntegerValueField(.mouseEventDeltaX, value: Int64(dx))
        e?.setIntegerValueField(.mouseEventDeltaY, value: Int64(dy))
        e?.post(tap: .cghidEventTap)
    }

    private func mouse(_ b: MouseButton, down: Bool, clickState: Int64 = 1) {
        let type: CGEventType = switch (b, down) {
        case (.left, true): .leftMouseDown
        case (.left, false): .leftMouseUp
        case (.right, true): .rightMouseDown
        case (.right, false): .rightMouseUp
        }
        let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: location,
                        mouseButton: b == .left ? .left : .right)
        e?.flags = [] // never a ⌃-click by accident
        e?.setIntegerValueField(.mouseEventClickState, value: clickState)
        e?.post(tap: .cghidEventTap)
    }

    func button(_ b: MouseButton, down: Bool) { mouse(b, down: down) }

    func click(_ b: MouseButton, count: Int) {
        // For a double click the browser already sent click(1); this one carries
        // clickState 2 so macOS treats the pair as a double click.
        mouse(b, down: true, clickState: Int64(count))
        mouse(b, down: false, clickState: Int64(count))
    }

    func scroll(dx: Int, dy: Int) {
        let e = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2,
                        wheel1: Int32(dy), wheel2: Int32(dx), wheel3: 0)
        e?.post(tap: .cghidEventTap)
    }

    func type(_ text: String) {
        // keyboardSetUnicodeString handles at most ~20 UTF-16 units per event.
        let units = Array(text.utf16)
        var i = 0
        while i < units.count {
            var end = min(i + 20, units.count)
            // Don't split a surrogate pair.
            if end < units.count, UTF16.isLeadSurrogate(units[end - 1]) { end -= 1 }
            var chunk = Array(units[i..<end])
            for down in [true, false] {
                let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
                e?.flags = []
                e?.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: &chunk)
                e?.post(tap: .cghidEventTap)
            }
            i = end
        }
    }

    /// Left-hand modifier keys (virtual key code, flag), in press order.
    private static let modifierKeys: [(Modifier, CGKeyCode, CGEventFlags)] = [
        (.ctrl, 59, .maskControl), (.alt, 58, .maskAlternate), (.shift, 56, .maskShift), (.cmd, 55, .maskCommand),
    ]

    private func postModifier(_ code: CGKeyCode, down: Bool, flags: CGEventFlags) {
        let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
        e?.type = .flagsChanged
        e?.flags = flags
        e?.post(tap: .cghidEventTap)
    }

    private static func cgFlags(_ held: [Modifier]) -> CGEventFlags {
        var f: CGEventFlags = []
        for (m, _, flag) in modifierKeys where held.contains(m) { f.insert(flag) }
        return f
    }

    func key(_ k: KeyName, mods: Set<Modifier>) {
        // Behave like a real keyboard (see keySequence): modifiers down, key down
        // and up, modifiers up. Setting flags on the key event alone left the HID
        // system state believing ⌃ was still held, which turned every later
        // click into a ⌃-click (a right click).
        for step in keySequence(k, mods: mods) {
            switch step {
            case .modifier(let m, let down, let held):
                let code = Self.modifierKeys.first { $0.0 == m }!.1
                postModifier(code, down: down, flags: Self.cgFlags(held))
            case .key(let name, let down, let held, let fn, let numpad):
                var flags = Self.cgFlags(held)
                if fn { flags.insert(.maskSecondaryFn) }
                if numpad { flags.insert(.maskNumericPad) }
                let e = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(name.keyCode), keyDown: down)
                e?.flags = flags
                e?.post(tap: .cghidEventTap)
            }
        }
    }

    func releaseModifiers() {
        for (_, code, _) in Self.modifierKeys { postModifier(code, down: false, flags: []) }
    }
}

enum Permission {
    /// Event posting is governed by the Accessibility privacy setting.
    /// CGPreflightPostEventAccess() caches its first answer for the life of the
    /// process, so a grant made while the app runs went unnoticed until relaunch.
    /// AXIsProcessTrusted() reflects changes live, so poll both.
    static var granted: Bool { AXIsProcessTrusted() || CGPreflightPostEventAccess() }
    /// Shows the system prompt (once) and adds the app to the Accessibility list.
    @discardableResult static func request() -> Bool { CGRequestPostEventAccess() }
    static func openSettings() {
        NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")!)
    }
}
