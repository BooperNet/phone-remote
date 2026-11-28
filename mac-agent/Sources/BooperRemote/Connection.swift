import AgentCore
import Foundation

/// Outbound WebSocket to the relay's agent endpoint, with reconnect backoff.
final class Connection: NSObject, URLSessionWebSocketDelegate {
    enum State: Equatable { case disconnected, connecting, connected, unauthorized }

    var onState: ((State) -> Void)?
    var onMessage: ((ServiceMessage) -> Void)?
    private(set) var state: State = .disconnected { didSet { if state != oldValue { onState?(state) } } }

    private let url: URL
    private lazy var session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: .main)
    private var task: URLSessionWebSocketTask?
    private var backoff: TimeInterval = 1
    private var enabled = false

    init(url: URL) { self.url = url }

    func start() {
        enabled = true
        open()
    }

    func stop() {
        enabled = false
        task?.cancel(with: .goingAway, reason: nil)
        task = nil
        state = .disconnected
    }

    func send(_ data: Data) {
        guard let s = String(data: data, encoding: .utf8) else { return }
        task?.send(.string(s)) { _ in }
    }

    private func open() {
        guard enabled, task == nil else { return }
        guard let token = AgentCredential.load() else {
            state = .unauthorized
            return
        }
        var req = URLRequest(url: url)
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue(ProtocolV1.subprotocol, forHTTPHeaderField: "Sec-WebSocket-Protocol")
        req.timeoutInterval = 10
        let t = session.webSocketTask(with: req)
        t.maximumMessageSize = ProtocolV1.maxMessageBytes
        task = t
        state = .connecting
        t.resume()
        receive(t)
    }

    private func receive(_ t: URLSessionWebSocketTask) {
        t.receive { [weak self] result in
            guard let self, t === self.task else { return }
            switch result {
            case .success(let msg):
                let data: Data? = switch msg {
                case .string(let s): Data(s.utf8)
                case .data: nil // binary frames are not part of the protocol
                @unknown default: nil
                }
                guard let data, let decoded = try? decodeServiceMessage(data) else {
                    // Unexpected input from the service: drop the link (and with it, all held input).
                    t.cancel(with: .policyViolation, reason: nil)
                    self.closed(t, unauthorized: false)
                    return
                }
                self.onMessage?(decoded)
                self.receive(t)
            case .failure:
                let code = (t.response as? HTTPURLResponse)?.statusCode
                self.closed(t, unauthorized: code == 401)
            }
        }
    }

    private func closed(_ t: URLSessionWebSocketTask, unauthorized: Bool) {
        guard t === task else { return }
        task = nil
        state = unauthorized ? .unauthorized : .disconnected
        guard enabled else { return }
        let delay = unauthorized ? 30 : backoff
        backoff = min(backoff * 2, 30)
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in self?.open() }
    }

    func urlSession(_ s: URLSession, webSocketTask t: URLSessionWebSocketTask, didOpenWithProtocol p: String?) {
        guard t === task else { return }
        if p != ProtocolV1.subprotocol {
            t.cancel(with: .protocolError, reason: nil)
            closed(t, unauthorized: false)
            return
        }
        backoff = 1
        state = .connected
    }

    func urlSession(_ s: URLSession, webSocketTask t: URLSessionWebSocketTask,
                    didCloseWith code: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        closed(t, unauthorized: false)
    }

    /// Network changes (sleep/wake, Wi-Fi switch) can leave the socket half-open;
    /// the service pings every 5s, so silence means the link is dead.
    func reconnectNow() {
        task?.cancel(with: .goingAway, reason: nil)
        if let t = task { closed(t, unauthorized: false) }
        backoff = 1
    }
}
