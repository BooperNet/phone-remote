# phone-remote: notes for Claude

See README.md for architecture and operations. This file covers the
non-obvious working conventions.

## Commands

- `npm test` runs vitest (protocol, relay state machine, real-socket server
  integration). `npm run typecheck`. Run both before committing.
- `mac-agent/scripts/test.sh` runs the Swift tests. Always use this, not raw
  `swift test`: cold builds under Command Line Tools hit a flaky
  "TestingMacros plugin not found" error, which the script retries, and raw
  output is thousands of lines.
- To build the Swift code alone, filter the output:
  `swift build 2>&1 | grep -E "error:"` (from `mac-agent/`).
- `mac-agent/scripts/bundle.sh` signs and installs the app to `~/Applications`.
  It quits the running agent, so relaunch it afterwards.
- Local end to end: `npm run build:web`, `npm run dev:server` (background),
  launch the app, then `node scripts/smoke-local.mjs`. The smoke test really
  moves the cursor 40px and back. Fine to run, but say so.
  `node scripts/modifier-check.mjs` (same setup) checks that no modifier stays
  held after a shortcut. Run it after any change to key injection.

- **Deploy**: `podman compose up -d --build --force-recreate`. Without
  `--force-recreate`, podman-compose rebuilds the image but keeps the old
  container running. Then confirm the agent reconnected:
  `podman logs phone-remote_control_1 | grep '"agent status"'`.
- Gesture logic lives in `src/web/gestures.ts` (pure, tested in
  `test/gestures.test.ts`). Keep DOM wiring in `main.ts` thin.

## Rules

- Inject modifiers the way a real keyboard does: flagsChanged down, then the
  key, then flagsChanged up. Flags on the key event alone leave ⌃ "held" in
  the HID state, which turns clicks into right clicks.

- **The protocol is defined twice**: `src/protocol.ts` (zod) and
  `mac-agent/Sources/AgentCore/Protocol.swift` + `KeyMap.swift`. Change both
  together, with tests on both sides. Bump `phone-remote.vN` for breaking
  changes.
- The server runs with Node type stripping in dev (`erasableSyntaxOnly`): no
  TS parameter properties, enums, or namespaces.
- Don't log message contents, headers, or tokens. The relay logs only types
  and reasons.
- In the Fastify browser app, never reject a WebSocket upgrade from a global
  `onRequest` hook: the client socket leaks. Authenticate WS routes in their
  route `preValidation` (see the comment in `src/server/app.ts`).
- Never add a generic command, shell, file, or URL-opening message. The
  protocol is closed by design.
- The agent's Accessibility grant is tied to the *BooperNet Local* signature.
  Don't change the bundle identifier or the signing identity casually: that
  resets the user's permission.

- Shared protocol golden vectors live in `protocol/fixtures/*.json`, loaded by
  both `test/fixtures.test.ts` and the Swift `SharedFixtureTests`. When you
  change the protocol or key list, update the fixtures. `npm run test:coverage`
  reports vitest coverage.
