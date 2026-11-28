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
