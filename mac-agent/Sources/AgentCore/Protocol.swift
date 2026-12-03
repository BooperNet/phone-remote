import Foundation

/// Mirror of src/protocol.ts (phone-remote.v1). Keep in sync.
public enum ProtocolV1 {
    public static let subprotocol = "phone-remote.v1"
    public static let maxMessageBytes = 4096
    public static let maxTextLength = 200
    public static let maxMove = 1000
    public static let maxScroll = 2000
}

public enum MouseButton: String, Sendable { case left, right }

public enum Modifier: String, Sendable, CaseIterable { case cmd, shift, alt, ctrl }

/// Messages the service sends to the agent.
public enum ServiceMessage: Equatable, Sendable {
    case move(dx: Int, dy: Int)
    case button(MouseButton, down: Bool)
    case click(MouseButton, count: Int)
    case scroll(dx: Int, dy: Int)
    case text(String)
    case key(KeyName, mods: Set<Modifier>)
    case release
    case session(active: Bool)
    case ping
}

public enum DecodeError: Error, Equatable {
    case tooLarge, notJSON, unknownType(String), invalid(String)
}

/// Strict decoder: rejects unknown types, unknown fields, and out-of-range values,
/// matching the service's validation (defense in depth; the service already validated).
public func decodeServiceMessage(_ data: Data) throws -> ServiceMessage {
    guard data.count <= ProtocolV1.maxMessageBytes else { throw DecodeError.tooLarge }
    guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let t = obj["t"] as? String else { throw DecodeError.notJSON }

    func only(_ keys: Set<String>) throws {
        let extra = Set(obj.keys).subtracting(keys.union(["t"]))
        if !extra.isEmpty { throw DecodeError.invalid("unexpected fields \(extra.sorted())") }
    }
    // JSONSerialization yields NSNumber for numbers and booleans alike. On Linux
    // `as? Bool` also succeeds for 0 and 1, so tell booleans apart by their
    // Objective-C type encoding ("c"), as the Linux Foundation does for JSON true/false.
    func isBool(_ v: Any?) -> Bool {
        #if canImport(Darwin)
        guard let n = v as? NSNumber else { return false }
        return CFGetTypeID(n) == CFBooleanGetTypeID()
        #else
        guard let n = v as? NSNumber else { return false }
        return String(cString: n.objCType) == "c"
        #endif
    }
    func int(_ k: String, _ limit: Int) throws -> Int {
        // JSONSerialization yields NSNumber; reject booleans and non-integers.
        guard !isBool(obj[k]), let n = obj[k] as? NSNumber,
              n.doubleValue == n.doubleValue.rounded(), abs(n.doubleValue) <= Double(limit)
        else { throw DecodeError.invalid(k) }
        return n.intValue
    }
    func bool(_ k: String) throws -> Bool {
        guard isBool(obj[k]), let n = obj[k] as? NSNumber else { throw DecodeError.invalid(k) }
        return n.boolValue
    }
    func button() throws -> MouseButton {
        guard let s = obj["button"] as? String, let b = MouseButton(rawValue: s) else { throw DecodeError.invalid("button") }
        return b
    }

    switch t {
    case "move":
        try only(["dx", "dy"])
        return .move(dx: try int("dx", ProtocolV1.maxMove), dy: try int("dy", ProtocolV1.maxMove))
    case "scroll":
        try only(["dx", "dy"])
        return .scroll(dx: try int("dx", ProtocolV1.maxScroll), dy: try int("dy", ProtocolV1.maxScroll))
    case "button":
        try only(["button", "down"])
        return .button(try button(), down: try bool("down"))
    case "click":
        try only(["button", "count"])
        let c = try int("count", 2)
        guard c >= 1 else { throw DecodeError.invalid("count") }
        return .click(try button(), count: c)
    case "text":
        try only(["text"])
        guard let s = obj["text"] as? String, !s.isEmpty, s.count <= ProtocolV1.maxTextLength,
              !s.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7f })
        else { throw DecodeError.invalid("text") }
        return .text(s)
    case "key":
        try only(["key", "mods"])
        guard let k = obj["key"] as? String, let key = KeyName(rawValue: k) else { throw DecodeError.invalid("key") }
        guard let raw = obj["mods"] as? [String], raw.count <= 4 else { throw DecodeError.invalid("mods") }
        let mods = try raw.map { s -> Modifier in
            guard let m = Modifier(rawValue: s) else { throw DecodeError.invalid("mods") }
            return m
        }
        guard Set(mods).count == mods.count else { throw DecodeError.invalid("mods") }
        return .key(key, mods: Set(mods))
    case "release":
        try only([])
        return .release
    case "session":
        try only(["active"])
        return .session(active: try bool("active"))
    case "ping":
        try only([])
        return .ping
    default:
        throw DecodeError.unknownType(t)
    }
}

/// Agent -> service messages.
public enum AgentOutbound {
    public static func status(accessibility: Bool, paused: Bool) -> Data {
        try! JSONSerialization.data(withJSONObject: ["t": "status", "accessibility": accessibility, "paused": paused])
    }
    public static let pong = Data(#"{"t":"pong"}"#.utf8)
}
