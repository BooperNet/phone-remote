#!/usr/bin/env node
// Local end-to-end check against `npm run dev:server` + a running, paired agent.
// Acts as the browser: waits until the agent is controlling, moves the pointer
// 40px right and back, and verifies the real cursor moved (via JXA).
// Usage: node scripts/smoke-local.mjs [http://127.0.0.1:8080]
//
// Fake-agent mode (no Mac needed): AGENT_TOKEN=<token whose sha256 the server
// was started with> node scripts/smoke-local.mjs --fake-agent [base-url]
// A Node WebSocket client plays the agent on AGENT_URL (default
// ws://127.0.0.1:8765/agent), and the check is that the move sent by the
// "browser" arrives there. It covers the web -> server -> agent path, not the
// real cursor.
import { execFileSync } from "node:child_process";
import WebSocket from "ws";

const args = process.argv.slice(2);
const fake = args.includes("--fake-agent");
const base = args.find((a) => !a.startsWith("--")) ?? "http://127.0.0.1:8080";
const agentMoves = [];
if (fake) {
  const token = process.env.AGENT_TOKEN;
  if (!token) { console.error("FAIL: --fake-agent needs AGENT_TOKEN"); process.exit(1); }
  const agent = new WebSocket(process.env.AGENT_URL ?? "ws://127.0.0.1:8765/agent", "phone-remote.v1", {
    headers: { authorization: `Bearer ${token}` },
  });
  agent.on("unexpected-response", (req, res) => { req.destroy(); console.error(`FAIL: agent upgrade refused: HTTP ${res.statusCode}`); process.exit(1); });
  agent.on("error", (e) => { console.error(`FAIL: agent: ${e.message}`); process.exit(1); });
  agent.on("open", () => agent.send(JSON.stringify({ t: "status", accessibility: true, paused: false })));
  agent.on("message", (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.t === "ping") agent.send(JSON.stringify({ t: "pong" }));
    if (m.t === "move") agentMoves.push(m);
  });
}
const cursorX = () =>
  Number(execFileSync("osascript", ["-l", "JavaScript", "-e", 'ObjC.import("AppKit"); $.NSEvent.mouseLocation.x']).toString());
const fail = (msg) => { console.error(`FAIL: ${msg}`); process.exit(1); };

const ws = new WebSocket(base.replace(/^http/, "ws") + "/ws/control", "phone-remote.v1", { headers: { origin: base } });
const timer = setTimeout(() => fail("timed out waiting for controlling status (is the agent running and permitted?)"), 10_000);
ws.on("unexpected-response", (req, res) => { req.destroy(); fail(`upgrade refused: HTTP ${res.statusCode}`); });
ws.on("error", (e) => fail(e.message));
ws.on("message", async (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.t !== "status") return;
  console.log("status:", JSON.stringify(m));
  if (!m.controlling) return;
  clearTimeout(timer);
  if (fake) {
    ws.send(JSON.stringify({ t: "move", dx: 40, dy: 0 }));
    await new Promise((r) => setTimeout(r, 300));
    ws.send(JSON.stringify({ t: "release" }));
    ws.close();
    const got = agentMoves.some((m) => m.dx === 40 && m.dy === 0);
    if (!got) fail("fake agent did not receive the move");
    console.log("OK: fake agent received the move");
    process.exit(0);
  }
  const x0 = cursorX();
  ws.send(JSON.stringify({ t: "move", dx: 40, dy: 0 }));
  await new Promise((r) => setTimeout(r, 300));
  const x1 = cursorX();
  ws.send(JSON.stringify({ t: "move", dx: -40, dy: 0 }));
  ws.send(JSON.stringify({ t: "release" }));
  await new Promise((r) => setTimeout(r, 200));
  ws.close();
  const moved = Math.round(x1 - x0);
  // Clamping at a screen edge can shorten the move; any rightward motion counts.
  if (moved <= 0) fail(`cursor did not move (x ${x0} -> ${x1})`);
  console.log(`OK: cursor moved ${moved}px and back`);
  process.exit(0);
});
