import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import WebSocket from "ws";
import type { FastifyInstance } from "fastify";
import { buildAgentApp, buildBrowserApp } from "../src/server/app.ts";
import { makeBrowserAuthenticator, sha256Hex } from "../src/server/auth.ts";
import type { Config } from "../src/server/config.ts";
import { Relay } from "../src/server/relay.ts";
import { SUBPROTOCOL } from "../src/protocol.ts";

const TEAM = "team.cloudflareaccess.com";
const AUD = "test-aud";
const ORIGIN = "https://control.example.test";
const AGENT_TOKEN = "a".repeat(43);

let browser: FastifyInstance;
let agentApp: FastifyInstance;
let bURL: string;
let aURL: string;
let sign: (claims: Record<string, unknown>, opts?: { aud?: string; iss?: string }) => Promise<string>;

beforeAll(async () => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };
  const jwks = createLocalJWKSet({ keys: [jwk] });
  sign = (claims, o = {}) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(o.iss ?? `https://${TEAM}`)
      .setAudience(o.aud ?? AUD)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);

  const webRoot = mkdtempSync(join(tmpdir(), "pr-web-"));
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
  const cfg: Config = {
    host: "127.0.0.1",
    browserPort: 0,
    agentPort: 0,
    publicOrigin: ORIGIN,
    auth: { mode: "access", teamDomain: TEAM, audience: AUD, allowedEmails: new Set(["me@example.com"]) },
    agentTokenSha256: sha256Hex(AGENT_TOKEN),
    webRoot,
  };
  const relay = new Relay({ browserIdleMs: 15_000, agentIdleMs: 15_000, rate: { capacity: 100, refillPerSec: 100 }, log: { info() {}, warn() {} } });
  browser = await buildBrowserApp(cfg, relay, makeBrowserAuthenticator(cfg.auth, jwks));
  agentApp = await buildAgentApp(cfg, relay);
  await browser.listen({ host: "127.0.0.1", port: 0 });
  await agentApp.listen({ host: "127.0.0.1", port: 0 });
  bURL = `127.0.0.1:${(browser.server.address() as AddressInfo).port}`;
  aURL = `127.0.0.1:${(agentApp.server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await agentApp.close();
  await browser.close();
});

type Opened = { ws: WebSocket; messages: any[]; next: (t: string) => Promise<any> };
function open(url: string, headers: Record<string, string>, protocol = SUBPROTOCOL): Promise<Opened> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, protocol, { headers });
    const messages: any[] = [];
    const waiters: Array<{ t: string; fn: (m: any) => void }> = [];
    ws.on("message", (d) => {
      const m = JSON.parse(d.toString());
      messages.push(m);
      const i = waiters.findIndex((w) => w.t === m.t);
      if (i >= 0) waiters.splice(i, 1)[0]!.fn(m);
    });
    const next = (t: string) =>
      new Promise<any>((res) => {
        const i = messages.findIndex((m) => m.t === t);
        if (i >= 0) res(messages.splice(i, 1)[0]);
        else waiters.push({ t, fn: (m) => { messages.splice(messages.indexOf(m), 1); res(m); } });
      });
    ws.once("open", () => resolve({ ws, messages, next }));
    ws.once("unexpected-response", (req, res) => { req.destroy(); reject(new Error(`HTTP ${res.statusCode}`)); });
    ws.once("error", reject);
  });
}

describe("browser listener", () => {
  it("serves healthz without auth", async () => {
    const r = await fetch(`http://${bURL}/healthz`);
    expect(r.status).toBe(200);
  });

  it("rejects pages without a valid Access JWT", async () => {
    expect((await fetch(`http://${bURL}/`)).status).toBe(403);
    const wrongAud = await sign({ email: "me@example.com" }, { aud: "other" });
    expect((await fetch(`http://${bURL}/`, { headers: { "cf-access-jwt-assertion": wrongAud } })).status).toBe(403);
    const wrongIss = await sign({ email: "me@example.com" }, { iss: "https://evil.cloudflareaccess.com" });
    expect((await fetch(`http://${bURL}/`, { headers: { "cf-access-jwt-assertion": wrongIss } })).status).toBe(403);
    const notAllowed = await sign({ email: "other@example.com" });
    expect((await fetch(`http://${bURL}/`, { headers: { "cf-access-jwt-assertion": notAllowed } })).status).toBe(403);
  });

  it("serves the page with a valid JWT and sets security headers", async () => {
    const jwt = await sign({ email: "Me@Example.com" });
    const r = await fetch(`http://${bURL}/`, { headers: { "cf-access-jwt-assertion": jwt } });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });

  it("rejects WebSocket with wrong origin or protocol version", async () => {
    const jwt = await sign({ email: "me@example.com" });
    await expect(open(`ws://${bURL}/ws/control`, { "cf-access-jwt-assertion": jwt, origin: "https://evil.test" })).rejects.toThrow("403");
    await expect(open(`ws://${bURL}/ws/control`, { "cf-access-jwt-assertion": jwt, origin: ORIGIN }, "phone-remote.v0")).rejects.toThrow("400");
    await expect(open(`ws://${bURL}/ws/control`, { origin: ORIGIN })).rejects.toThrow("403");
  });

  it("drops upgrade attempts on other paths without serving anything", async () => {
    await expect(open(`ws://${bURL}/`, { origin: ORIGIN })).rejects.toThrow();
    await expect(open(`ws://${bURL}/ws/control?x=1`, { origin: ORIGIN })).rejects.toThrow();
  });
});

describe("agent listener", () => {
  it("rejects bad tokens and any browser Origin", async () => {
    await expect(open(`ws://${aURL}/agent`, { authorization: "Bearer " + "b".repeat(43) })).rejects.toThrow("401");
    await expect(open(`ws://${aURL}/agent`, {})).rejects.toThrow("401");
    await expect(open(`ws://${aURL}/agent`, { authorization: `Bearer ${AGENT_TOKEN}`, origin: "http://localhost" })).rejects.toThrow("403");
  });

  it("relays input end to end from an authorized browser to the agent", async () => {
    const agent = await open(`ws://${aURL}/agent`, { authorization: `Bearer ${AGENT_TOKEN}` });
    expect(await agent.next("release")).toEqual({ t: "release" });
    expect(await agent.next("session")).toEqual({ t: "session", active: false });
    agent.ws.send(JSON.stringify({ t: "status", accessibility: true, paused: false }));

    const jwt = await sign({ email: "me@example.com" });
    const b = await open(`ws://${bURL}/ws/control`, { "cf-access-jwt-assertion": jwt, origin: ORIGIN });
    expect(await agent.next("session")).toEqual({ t: "session", active: true });
    let status = await b.next("status");
    while (!status.controlling) status = await b.next("status");
    expect(status).toEqual({ t: "status", agent: true, accessibility: true, paused: false, controlling: true });

    b.ws.send(JSON.stringify({ t: "key", key: "c", mods: ["cmd"] }));
    expect(await agent.next("key")).toEqual({ t: "key", key: "c", mods: ["cmd"] });

    // An invalid frame ends the session and the agent is told to release.
    const closed = new Promise<number>((r) => b.ws.once("close", (code) => r(code)));
    b.ws.send(JSON.stringify({ t: "shell", cmd: "rm -rf /" }));
    expect(await closed).toBe(1008);
    expect(await agent.next("session")).toEqual({ t: "session", active: false });
    agent.ws.close();
  });
});
