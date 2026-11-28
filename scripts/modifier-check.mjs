#!/usr/bin/env node
// Regression check for stuck modifiers, against `npm run dev:server` + a running agent.
// Sends ⌃⌥⇧⌘+Esc through the real agent, then reads the Mac's modifier state.
// A stuck ⌃ makes every later click a right click.
// Usage: node scripts/modifier-check.mjs [http://127.0.0.1:8080]
import { execFileSync } from "node:child_process";
import WebSocket from "ws";

const base = process.argv[2] ?? "http://127.0.0.1:8080";
const MODS = (1 << 17) | (1 << 18) | (1 << 19) | (1 << 20); // shift, ctrl, alt, cmd
const held = () =>
  (Number(execFileSync("osascript", ["-l", "JavaScript", "-e", 'ObjC.import("AppKit"); $.NSEvent.modifierFlags'])) & MODS) !== 0;

const ws = new WebSocket(base.replace(/^http/, "ws") + "/ws/control", "phone-remote.v1", { headers: { origin: base } });
const timer = setTimeout(() => { console.error("FAIL: timed out waiting for controlling status"); process.exit(1); }, 15_000);
ws.on("unexpected-response", (req, res) => { req.destroy(); console.error(`FAIL: HTTP ${res.statusCode}`); process.exit(1); });
ws.on("message", async (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.t !== "status" || !m.controlling) return;
  clearTimeout(timer);
  if (held()) console.warn("note: a modifier was already held before the test");
  ws.send(JSON.stringify({ t: "key", key: "escape", mods: ["ctrl", "shift", "alt", "cmd"] }));
  await new Promise((r) => setTimeout(r, 500));
  const stuck = held();
  ws.close();
  console.log(stuck ? "FAIL: a modifier is still held after the key" : "OK: no modifiers held after ⌃⌥⇧⌘+Esc");
  process.exit(stuck ? 1 : 0);
});
