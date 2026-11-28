import { beforeEach, describe, expect, it } from "vitest";
import { Relay, type Conn } from "../src/server/relay.ts";

class FakeConn<T> implements Conn<T> {
  sent: T[] = [];
  closed: { code: number; reason: string } | null = null;
  send(m: T) { this.sent.push(m); }
  close(code: number, reason: string) { this.closed = { code, reason }; }
  types() { return this.sent.map((m) => (m as { t: string }).t); }
  clear() { this.sent = []; }
}

let now = 0;
const silent = { info() {}, warn() {} };
const mk = () => new Relay({ browserIdleMs: 15_000, agentIdleMs: 15_000, rate: { capacity: 5, refillPerSec: 1 }, log: silent, now: () => now });

describe("Relay", () => {
  let relay: Relay;
  let agent: FakeConn<any>;
  beforeEach(() => {
    now = 0;
    relay = mk();
    agent = new FakeConn();
    relay.attachAgent(agent);
    relay.onAgentMessage(agent, { t: "status", accessibility: true, paused: false });
    agent.clear();
  });

  it("does not deliver input without a browser session (agent auth alone never authorizes input)", () => {
    expect(agent.sent).toEqual([]);
    expect(relay.status()).toMatchObject({ agent: true, accessibility: true });
  });

  it("releases before and after a session and forwards input in between", () => {
    const b = new FakeConn<any>();
    relay.openBrowser(b, "me@example.com");
    expect(agent.types()).toEqual(["release", "session"]);
    expect(b.sent.at(-1)).toMatchObject({ t: "status", controlling: true });
    agent.clear();
    relay.onBrowserMessage(b, { t: "move", dx: 1, dy: 2 });
    expect(agent.sent).toEqual([{ t: "move", dx: 1, dy: 2 }]);
    agent.clear();
    relay.closeBrowser(b);
    expect(agent.sent).toEqual([{ t: "release" }, { t: "session", active: false }]);
  });

  it("a new browser supersedes the old one, and the old one can no longer send", () => {
    const a = new FakeConn<any>();
    const b = new FakeConn<any>();
    relay.openBrowser(a, "me@example.com");
    relay.openBrowser(b, "me@example.com");
    expect(a.sent).toContainEqual({ t: "ended", reason: "superseded" });
    expect(a.closed).not.toBeNull();
    agent.clear();
    relay.onBrowserMessage(a, { t: "click", button: "left", count: 1 });
    expect(agent.sent).toEqual([]);
  });

  it("ends the session on invalid input and releases", () => {
    const b = new FakeConn<any>();
    relay.openBrowser(b, "me@example.com");
    agent.clear();
    relay.onBrowserMessage(b, null);
    expect(b.closed?.code).toBe(1008);
    expect(agent.types()).toEqual(["release", "session"]);
  });

  it("rate limits", () => {
    const b = new FakeConn<any>();
    relay.openBrowser(b, "me@example.com");
    for (let i = 0; i < 6; i++) relay.onBrowserMessage(b, { t: "move", dx: 1, dy: 1 });
    expect(b.sent).toContainEqual({ t: "ended", reason: "rate_limited" });
  });

  it("times out an idle browser and releases", () => {
    const b = new FakeConn<any>();
    relay.openBrowser(b, "me@example.com");
    agent.clear();
    now = 16_000;
    relay.tick();
    expect(b.sent).toContainEqual({ t: "ended", reason: "timeout" });
    expect(agent.types()).toContain("release");
  });

  it("drops input while the agent is paused or lacks permission", () => {
    const b = new FakeConn<any>();
    relay.openBrowser(b, "me@example.com");
    relay.onAgentMessage(agent, { t: "status", accessibility: true, paused: true });
    expect(b.sent.at(-1)).toMatchObject({ t: "status", paused: true, controlling: false });
    agent.clear();
    relay.onBrowserMessage(b, { t: "text", text: "secret" });
    expect(agent.sent).toEqual([]);
    relay.onAgentMessage(agent, { t: "status", accessibility: false, paused: false });
    relay.onBrowserMessage(b, { t: "text", text: "secret" });
    expect(agent.sent).toEqual([]);
  });

  it("a reconnecting agent starts released and learns the session state", () => {
    const b = new FakeConn<any>();
    relay.openBrowser(b, "me@example.com");
    const agent2 = new FakeConn<any>();
    relay.attachAgent(agent2);
    expect(agent.closed).not.toBeNull();
    expect(agent2.sent).toEqual([{ t: "release" }, { t: "session", active: true }]);
  });

  it("drops a silent agent", () => {
    now = 16_000;
    relay.tick();
    expect(agent.closed).not.toBeNull();
    expect(relay.status().agent).toBe(false);
  });
});
