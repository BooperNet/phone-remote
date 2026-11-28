#!/usr/bin/env node
// Local end-to-end check against `npm run dev:server` + a running, paired agent.
// Acts as the browser: waits until the agent is controlling, moves the pointer
// 40px right and back, and verifies the real cursor moved (via JXA).
// Usage: node scripts/smoke-local.mjs [http://127.0.0.1:8080]
import { execFileSync } from "node:child_process";
import WebSocket from "ws";

const base = process.argv[2] ?? "http://127.0.0.1:8080";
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
