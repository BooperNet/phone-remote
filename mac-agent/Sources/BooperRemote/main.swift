import AgentCore
import AppKit

// `BooperRemote pair` creates a new agent token in the Keychain and prints only
// its SHA-256 hash, for the service's Podman secret. Re-running rotates it.
let args = CommandLine.arguments.dropFirst()
if args.first == "pair" {
    do {
        print(try AgentCredential.rotate())
        exit(0)
    } catch {
        FileHandle.standardError.write(Data("pairing failed: \(error)\n".utf8))
        exit(1)
    }
}

let defaultURL = "ws://127.0.0.1:8765/agent"
let urlString = UserDefaults.standard.string(forKey: "ServiceURL") ?? defaultURL
guard let url = URL(string: urlString), url.host == "127.0.0.1" || url.host == "localhost" || url.scheme == "wss" else {
    // Plain ws:// is only acceptable on loopback.
    FileHandle.standardError.write(Data("ServiceURL must be wss:// or loopback ws://\n".utf8))
    exit(2)
}

let app = NSApplication.shared
let delegate = AppDelegate(serviceURL: url)
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
