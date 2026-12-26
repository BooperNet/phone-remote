# phone-remote

Use an iPhone as a touchpad and keyboard for the logged-in session on the Mac,
in Safari, through the BooperNet Cloudflare Tunnel. Input only: no screen
streaming. Design: [iphone-machine-control-plan](https://github.com/BooperNet/docs/blob/main/iphone-machine-control-plan.md).

```text
iPhone Safari ──HTTPS/WSS──▶ Cloudflare Access (control.boopernet.dev)
                              │ Tunnel
                              ▼
                 relay service (Podman, http://control:8080)
                              ▲  ws://127.0.0.1:8765/agent (loopback only,
                              │  Keychain bearer token)
                 Booper Remote.app (menu bar, your login session)
                   └─ CoreGraphics events, Accessibility permission
```

The container never touches the Mac's input. It only relays validated
messages. The menu-bar agent runs in your session, connects out to the
container on loopback, and injects the events locally. Input reaches the
agent only from an authenticated browser session, and only while the agent
has Accessibility permission and isn't paused.

## Layout

| Path | What |
| --- | --- |
| `src/protocol.ts` | Protocol v1: zod schemas shared by server and web |
| `src/server/` | Fastify relay: Access JWT auth, agent auth, relay state machine |
| `src/web/` | Touchpad UI (Vite, no framework) |
| `mac-agent/` | Swift menu-bar agent. `AgentCore` holds the testable logic, `BooperRemote` the AppKit/CGEvent app |
| `scripts/` | `pair.sh` (pair/rotate), `smoke-local.mjs` (end-to-end check) |

## Develop

```sh
npm install
npm test                 # vitest: protocol, relay, server integration
npm run typecheck
npm run test:coverage    # same, with a v8 coverage report
mac-agent/scripts/test.sh  # Swift tests
```

`npm test` also covers the browser wiring (`test/main.dom.test.ts` runs
`src/web/main.ts` under happy-dom with a fake WebSocket) and checks the
protocol against golden vectors in `protocol/fixtures/`, which the Swift tests
load too. The modifier sequence for shortcuts is a pure function
(`keySequence` in `KeyMap.swift`) with Swift unit tests.

Without a Mac, the web, server and agent path can be checked with a fake agent
(it does not move a cursor):

```sh
T=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')
mkdir -p .dev && printf %s "$T" | sha256sum | cut -d' ' -f1 > .dev/agent-token.sha256
npm run build:web && npm run dev:server &
AGENT_TOKEN=$T node scripts/smoke-local.mjs --fake-agent
```

`AgentCore` builds on Linux, and there `swift test` runs only `AgentCoreTests`
(the app target is macOS-only in `Package.swift`), e.g. in a `swift:6.0`
container. The `BooperRemote` target and `mac-agent/scripts/test.sh` still need
a Mac.

Not covered outside macOS CI: the CoreGraphics injection itself
(`CGInputSink`), the real cursor checks above, `style.css`, and the
`Containerfile` (CI builds it with podman and checks the non-root user).

Local end to end, without Cloudflare:

```sh
npm run build:web
npm run dev:server        # AUTH_MODE=dev, loopback only, serves dist/web on :8080
open "$HOME/Applications/Booper Remote.app"
node scripts/smoke-local.mjs     # moves the cursor 40px and back
node scripts/modifier-check.mjs  # no modifier stays held after a shortcut
```

Open <http://127.0.0.1:8080> on the Mac to try the UI with a mouse. The dev
server and the container both bind port 8765, so stop one before starting the
other.

## Install on a new Mac (one time)

1. **Signing identity.** Run `mac-agent/scripts/create-signing-identity.sh` and
   approve the password prompt. Builds are signed with the self-signed
   *BooperNet Local* cert, so the Accessibility grant survives rebuilds.
2. **Build and install the agent.** `mac-agent/scripts/bundle.sh` installs
   `~/Applications/Booper Remote.app`.
3. **Launch it, then grant Accessibility** in System Settings → Privacy &
   Security → Accessibility. The menu shows "Accessibility: granted" once
   that's done. Turn on *Launch at Login* from the menu if you want it.
4. **Pair.** `scripts/pair.sh` stores a new token in your Keychain and puts
   only its hash in the `phone_remote_agent_token_sha256` Podman secret.
5. **Remaining secrets**, from this directory:

   ```sh
   printf '%s' 'you@example.com' | podman secret create --replace phone_remote_allowed_emails -
   (cd ../infra && terraform output -raw control_access_aud) | podman secret create --replace phone_remote_access_aud -
   ```

6. **Route and Access**, in `infra`: add
   `control = { service = "http://control:8080" }` to `tunnel_routes` and
   apply. See the infra README.
7. **Run.** `podman compose up -d --build --force-recreate` (also how you deploy updates), then open
   <https://control.boopernet.dev> on the iPhone. Add it to the Home Screen
   for a full-screen pad.

## Using it

- **One finger** moves the pointer, **tap** clicks, and **tap twice quickly**
  double-clicks.
- **Tap, then touch again and hold or move** to drag. The second touch holds
  the left button down until you lift. The pad's border turns green while
  dragging.
- A **two-finger tap** right-clicks and a **two-finger drag** scrolls. The
  direction can be inverted in Settings.
- **Three-finger swipe**, as on a MacBook trackpad:
  - up: Mission Control (⌃↑)
  - down: App Exposé (⌃↓)
  - left/right: switch Space or full-screen app (⌃→ / ⌃←)

  These send the default macOS keyboard shortcuts. If you've changed them in
  System Settings → Keyboard → Keyboard Shortcuts → Mission Control, change
  them back or the swipes won't do anything.
- **‹ Tab / Tab ›** switch to the previous/next tab (⌃⇧⇥ / ⌃⇥).
- **⌘Z** undoes.
- **STOP** releases everything and disconnects.

iOS limits: the software keyboard can't send function keys or modifiers,
so shortcuts are dedicated buttons. Dictation and other IME input
arrives when composition ends. Text is typed as Unicode, independent of the
Mac's keyboard layout, but shortcut buttons (⌘Z) use US key positions.

## Operating

| Need | Do |
| --- | --- |
| Stop remote input **now**, on the Mac | Menu bar ✋ → **Stop Remote Control**, or quit the app |
| Stop it from the phone | **STOP** |
| Disable the service | `podman compose down` |
| Rotate the agent credential | `scripts/pair.sh`, then `podman compose up -d --force-recreate` |
| Revoke browser access | Remove the email from the Access allowlist (infra) and the `phone_remote_allowed_emails` secret; revoke sessions in Zero Trust → Users |
| Granted, but the menu still says NOT granted | Quit and reopen the app. It polls the permission live, but older builds only read it at launch |
| Permission lost (e.g. after a macOS update) | Menu → "Accessibility: NOT granted — Open Settings…" and re-enable it. If the app is listed but doesn't work, remove it with `–` and relaunch |
| Agent shows "Not paired" | No token in Keychain: run `scripts/pair.sh` |
| Check status | Menu bar icon: outline = connected, filled = controlling, orange = paused, dim = no service. `podman logs <container>` |

### Safety behaviour

- Held buttons are released when a session starts or ends, and on disconnect,
  invalid input, rate-limit violations, or 15 s of browser silence. They are
  also released when the agent's watchdog sees 12 s of service silence, and
  on sleep, screen lock, pause, or permission loss. Keys are pressed and
  released atomically, so they can't stick.
- A new browser session supersedes the old one.
- Logs contain operational events and the signed-in email, never typed text,
  input events, or credentials.
