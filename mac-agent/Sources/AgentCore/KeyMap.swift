/// Named keys accepted by the protocol, with their macOS virtual key codes
/// (ANSI layout, from HIToolbox Events.h). Letter/punctuation codes are
/// physical positions, so shortcuts like ⌘C follow the US key position.
public enum KeyName: String, Sendable, CaseIterable {
    case `return`, tab, space, delete, forwardDelete, escape
    case left, right, up, down, home, end, pageUp, pageDown
    case minus, equal, bracketLeft, bracketRight, backslash, semicolon, quote, comma, period, slash, grave
    case a, b, c, d, e, f, g, h, i, j, k, l, m, n, o, p, q, r, s, t, u, v, w, x, y, z
    case d0 = "0", d1 = "1", d2 = "2", d3 = "3", d4 = "4", d5 = "5", d6 = "6", d7 = "7", d8 = "8", d9 = "9"

    public var keyCode: UInt16 {
        switch self {
        case .return: 36; case .tab: 48; case .space: 49; case .delete: 51; case .forwardDelete: 117; case .escape: 53
        case .left: 123; case .right: 124; case .down: 125; case .up: 126
        case .home: 115; case .end: 119; case .pageUp: 116; case .pageDown: 121
        case .minus: 27; case .equal: 24; case .bracketLeft: 33; case .bracketRight: 30; case .backslash: 42
        case .semicolon: 41; case .quote: 39; case .comma: 43; case .period: 47; case .slash: 44; case .grave: 50
        case .a: 0; case .s: 1; case .d: 2; case .f: 3; case .h: 4; case .g: 5; case .z: 6; case .x: 7; case .c: 8; case .v: 9
        case .b: 11; case .q: 12; case .w: 13; case .e: 14; case .r: 15; case .y: 16; case .t: 17
        case .o: 31; case .u: 32; case .i: 34; case .p: 35; case .l: 37; case .j: 38; case .k: 40; case .n: 45; case .m: 46
        case .d1: 18; case .d2: 19; case .d3: 20; case .d4: 21; case .d6: 22; case .d5: 23; case .d9: 25; case .d7: 26
        case .d8: 28; case .d0: 29
        }
    }
}

/// One event in the sequence a real keyboard produces for a shortcut.
public enum KeyStep: Equatable, Sendable {
    /// A modifier key changed state (flagsChanged); `held` is every modifier down afterwards.
    case modifier(Modifier, down: Bool, held: [Modifier])
    /// The key itself, with the modifiers held while it is pressed. `fn` and `numpad`
    /// are the extra flags macOS sets for navigation and arrow keys.
    case key(KeyName, down: Bool, held: [Modifier], fn: Bool, numpad: Bool)
}

/// Press requested modifiers (ctrl, alt, shift, cmd order), press and release the
/// key, then release the modifiers in reverse. Flags on the key event alone
/// leave a modifier "held" in the HID state, so the sequence must be explicit.
/// CGInputSink executes this; it is pure so it can be tested without a Mac.
public func keySequence(_ k: KeyName, mods: Set<Modifier>) -> [KeyStep] {
    let order: [Modifier] = [.ctrl, .alt, .shift, .cmd]
    let used = order.filter { mods.contains($0) }
    let navigation: Set<KeyName> = [.left, .right, .up, .down, .home, .end, .pageUp, .pageDown, .forwardDelete]
    let arrows: Set<KeyName> = [.left, .right, .up, .down]
    var steps: [KeyStep] = []
    var held: [Modifier] = []
    for m in used {
        held.append(m)
        steps.append(.modifier(m, down: true, held: held))
    }
    for down in [true, false] {
        steps.append(.key(k, down: down, held: held, fn: navigation.contains(k), numpad: arrows.contains(k)))
    }
    for m in used.reversed() {
        held.removeAll { $0 == m }
        steps.append(.modifier(m, down: false, held: held))
    }
    return steps
}
