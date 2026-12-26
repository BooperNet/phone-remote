import Foundation
import Testing
@testable import AgentCore

private func d(_ s: String) throws -> ServiceMessage { try decodeServiceMessage(Data(s.utf8)) }

@Suite struct DecoderTests {
    @Test func validMessages() throws {
        #expect(try d(#"{"t":"move","dx":3,"dy":-4}"#) == .move(dx: 3, dy: -4))
        #expect(try d(#"{"t":"key","key":"c","mods":["cmd"]}"#) == .key(.c, mods: [.cmd]))
        #expect(try d(#"{"t":"key","key":"0","mods":[]}"#) == .key(.d0, mods: []))
        #expect(try d(#"{"t":"text","text":"héllo 👋"}"#) == .text("héllo 👋"))
        #expect(try d(#"{"t":"session","active":true}"#) == .session(active: true))
        #expect(try d(#"{"t":"click","button":"right","count":2}"#) == .click(.right, count: 2))
    }

    @Test(arguments: [
        #"{"t":"exec","cmd":"ls"}"#,
        #"{"t":"move","dx":1,"dy":1,"x":1}"#,
        #"{"t":"move","dx":1001,"dy":0}"#,
        #"{"t":"move","dx":1.5,"dy":0}"#,
        #"{"t":"move","dx":true,"dy":0}"#,
        #"{"t":"click","button":"left","count":0}"#,
        #"{"t":"click","button":"middle","count":1}"#,
        #"{"t":"text","text":"a\nb"}"#,
        #"{"t":"text","text":""}"#,
        #"{"t":"key","key":"f13","mods":[]}"#,
        #"{"t":"key","key":"a","mods":["cmd","cmd"]}"#,
        #"{"t":"session","active":1}"#,
        "not json",
    ])
    func rejects(_ raw: String) {
        #expect(throws: DecodeError.self) { try d(raw) }
    }

    @Test func rejectsOversized() {
        let big = Data(repeating: 0x20, count: ProtocolV1.maxMessageBytes + 1)
        #expect(throws: DecodeError.tooLarge) { try decodeServiceMessage(big) }
    }

    @Test func keyCodesAreUnique() {
        let codes = KeyName.allCases.map(\.keyCode)
        #expect(Set(codes).count == codes.count)
    }
}

/// Golden vectors shared with the TypeScript tests (test/fixtures.test.ts).
private func fixture<T: Decodable>(_ name: String, as: T.Type) throws -> T {
    // .../mac-agent/Tests/AgentCoreTests/AgentCoreTests.swift -> repo root
    var url = URL(fileURLWithPath: #filePath)
    for _ in 0..<4 { url.deleteLastPathComponent() }
    url.appendPathComponent("protocol/fixtures/\(name)")
    return try JSONDecoder().decode(T.self, from: Data(contentsOf: url))
}

@Suite struct SharedFixtureTests {
    struct Vectors: Decodable { let valid: [String]; let invalid: [String] }

    @Test func validFixturesDecode() throws {
        for raw in try fixture("input-commands.json", as: Vectors.self).valid {
            #expect(throws: Never.self) { try d(raw) }
        }
    }

    @Test func invalidFixturesAreRejected() throws {
        for raw in try fixture("input-commands.json", as: Vectors.self).invalid {
            #expect(throws: DecodeError.self) { try d(raw) }
        }
    }

    @Test func keyNamesMatchTypeScript() throws {
        let names = try fixture("key-names.json", as: [String].self)
        #expect(KeyName.allCases.map(\.rawValue) == names)
    }
}

@Suite struct KeySequenceTests {
    @Test func plainKeyHasNoModifierEvents() {
        #expect(keySequence(.a, mods: []) == [
            .key(.a, down: true, held: [], fn: false, numpad: false),
            .key(.a, down: false, held: [], fn: false, numpad: false),
        ])
    }

    @Test func modifiersGoDownThenKeyThenUpInReverse() {
        #expect(keySequence(.escape, mods: [.cmd, .shift, .alt, .ctrl]) == [
            .modifier(.ctrl, down: true, held: [.ctrl]),
            .modifier(.alt, down: true, held: [.ctrl, .alt]),
            .modifier(.shift, down: true, held: [.ctrl, .alt, .shift]),
            .modifier(.cmd, down: true, held: [.ctrl, .alt, .shift, .cmd]),
            .key(.escape, down: true, held: [.ctrl, .alt, .shift, .cmd], fn: false, numpad: false),
            .key(.escape, down: false, held: [.ctrl, .alt, .shift, .cmd], fn: false, numpad: false),
            .modifier(.cmd, down: false, held: [.ctrl, .alt, .shift]),
            .modifier(.shift, down: false, held: [.ctrl, .alt]),
            .modifier(.alt, down: false, held: [.ctrl]),
            .modifier(.ctrl, down: false, held: []),
        ])
    }

    @Test(arguments: [[], [Modifier.ctrl], [.cmd, .shift], [.ctrl, .alt, .shift, .cmd]] as [Set<Modifier>])
    func everySequenceEndsWithNothingHeld(_ mods: Set<Modifier>) {
        for k in KeyName.allCases {
            let steps = keySequence(k, mods: mods)
            var down: Set<Modifier> = []
            for s in steps {
                switch s {
                case .modifier(let m, let isDown, let held):
                    if isDown { down.insert(m) } else { down.remove(m) }
                    #expect(Set(held) == down)
                case .key(_, _, let held, _, _):
                    #expect(Set(held) == down)
                }
            }
            #expect(down.isEmpty)
        }
    }

    @Test func navigationKeysCarryFnAndArrowsNumpad() {
        #expect(keySequence(.left, mods: []).first == .key(.left, down: true, held: [], fn: true, numpad: true))
        #expect(keySequence(.home, mods: []).first == .key(.home, down: true, held: [], fn: true, numpad: false))
    }
}

final class FakeSink: InputSink {
    var log: [String] = []
    func move(dx: Int, dy: Int, dragging: MouseButton?) { log.append("move \(dx) \(dy) \(dragging?.rawValue ?? "-")") }
    func button(_ b: MouseButton, down: Bool) { log.append("\(b.rawValue) \(down ? "down" : "up")") }
    func click(_ b: MouseButton, count: Int) { log.append("click \(b.rawValue) \(count)") }
    func scroll(dx: Int, dy: Int) { log.append("scroll \(dx) \(dy)") }
    func type(_ text: String) { log.append("type \(text)") }
    func key(_ k: KeyName, mods: Set<Modifier>) { log.append("key \(k.rawValue)") }
    var modifierReleases = 0
    func releaseModifiers() { modifierReleases += 1 }
}

@Suite struct SessionTests {
    func make(now: @escaping () -> Date = Date.init) -> (AgentSession, FakeSink) {
        let sink = FakeSink()
        let s = AgentSession(sink: sink, watchdog: 12, now: now)
        s.permitted = true
        return (s, sink)
    }

    @Test func ignoresInputWithoutSession() {
        let (s, sink) = make()
        s.handle(.move(dx: 1, dy: 1))
        s.handle(.text("x"))
        #expect(sink.log.isEmpty)
    }

    @Test func ignoresInputWithoutPermissionOrWhilePaused() {
        let (s, sink) = make()
        s.handle(.session(active: true))
        s.permitted = false
        s.handle(.move(dx: 1, dy: 1))
        s.permitted = true
        s.paused = true
        s.handle(.move(dx: 1, dy: 1))
        #expect(sink.log.isEmpty)
    }

    @Test func dragAndReleaseOnSessionEnd() {
        let (s, sink) = make()
        s.handle(.session(active: true))
        s.handle(.button(.left, down: true))
        s.handle(.move(dx: 5, dy: 0))
        s.handle(.session(active: false))
        #expect(sink.log == ["left down", "move 5 0 left", "left up"])
        #expect(s.held.isEmpty)
    }

    @Test func releasesOnDisconnectPauseAndPermissionLoss() {
        for action in [
            { (s: AgentSession) in s.disconnected() },
            { (s: AgentSession) in s.paused = true },
            { (s: AgentSession) in s.permitted = false },
            { (s: AgentSession) in s.handle(.release) },
        ] {
            let (s, sink) = make()
            s.handle(.session(active: true))
            s.handle(.button(.right, down: true))
            action(s)
            #expect(sink.log.last == "right up")
            #expect(s.held.isEmpty)
        }
    }

    @Test func everyReleasePathAlsoReleasesModifiers() {
        for action in [
            { (s: AgentSession) in s.handle(.release) },
            { (s: AgentSession) in s.handle(.session(active: false)) },
            { (s: AgentSession) in s.disconnected() },
            { (s: AgentSession) in s.paused = true },
            { (s: AgentSession) in s.permitted = false },
        ] {
            let (s, sink) = make()
            s.handle(.session(active: true))
            s.handle(.key(.tab, mods: [.ctrl]))
            let before = sink.modifierReleases
            action(s)
            #expect(sink.modifierReleases > before)
        }
    }

    @Test func duplicateButtonEventsAreIdempotent() {
        let (s, sink) = make()
        s.handle(.session(active: true))
        s.handle(.button(.left, down: true))
        s.handle(.button(.left, down: true))
        s.handle(.button(.left, down: false))
        s.handle(.button(.left, down: false))
        #expect(sink.log == ["left down", "left up"])
    }

    @Test func watchdogReleasesHeldButtons() {
        var t = Date(timeIntervalSince1970: 0)
        let (s, sink) = make(now: { t })
        s.handle(.session(active: true))
        s.handle(.button(.left, down: true))
        t = t.addingTimeInterval(13)
        s.tick()
        #expect(sink.log.last == "left up")
    }
}
