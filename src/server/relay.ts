import type {
  AgentMessage,
  BrowserMessage,
  EndedReason,
  ServiceToAgent,
  ServiceToBrowser,
  StatusMessage,
} from "../protocol.ts";
import { TokenBucket } from "./ratelimit.ts";

/** Minimal connection surface so the relay can be tested without sockets. */
export interface Conn<Out> {
  send(msg: Out): void;
  close(code: number, reason: string): void;
}

export interface RelayOptions {
  /** Browser session ends if nothing (input or ping) arrives for this long. */
  browserIdleMs: number;
  /** Agent connection is dropped if nothing arrives for this long. */
  agentIdleMs: number;
  rate: { capacity: number; refillPerSec: number };
  log: { info(obj: object, msg: string): void; warn(obj: object, msg: string): void };
  now?: () => number;
}

interface BrowserSession {
  id: number;
  email: string;
  conn: Conn<ServiceToBrowser>;
  lastSeen: number;
  bucket: TokenBucket;
}

interface AgentState {
  conn: Conn<ServiceToAgent>;
  lastSeen: number;
  accessibility: boolean | null;
  paused: boolean;
}

// WebSocket close codes.
const POLICY_VIOLATION = 1008;
const NORMAL = 1000;
const GOING_AWAY = 1001;

/**
 * Relays input from the one active browser session to the one paired agent.
 *
 * Invariants:
 * - Input reaches the agent only from the current, authenticated browser session.
 * - A new browser session supersedes the old one. The agent is told to release
 *   all held input whenever a session starts or ends, so stale state can't
 *   carry over across reconnects.
 * - Agent authentication alone never authorizes input.
 */
export class Relay {
  private agent: AgentState | null = null;
  private session: BrowserSession | null = null;
  private nextId = 1;
  private readonly now: () => number;
  private readonly opts: RelayOptions;

  constructor(opts: RelayOptions) {
    this.opts = opts;
    this.now = opts.now ?? Date.now;
  }

  // ---- agent side -------------------------------------------------------

  attachAgent(conn: Conn<ServiceToAgent>): void {
    if (this.agent) {
      this.opts.log.info({}, "agent replaced by new connection");
      this.agent.conn.close(NORMAL, "replaced");
    }
    this.agent = { conn, lastSeen: this.now(), accessibility: null, paused: false };
    this.opts.log.info({}, "agent connected");
    // Fresh agent connection: make sure nothing is held, then tell it whether
    // a session is active.
    conn.send({ t: "release" });
    conn.send({ t: "session", active: this.session !== null });
    this.broadcastStatus();
  }

  detachAgent(conn: Conn<ServiceToAgent>): void {
    if (this.agent?.conn !== conn) return;
    this.agent = null;
    this.opts.log.info({}, "agent disconnected");
    this.broadcastStatus();
  }

  onAgentMessage(conn: Conn<ServiceToAgent>, msg: AgentMessage | null): void {
    const agent = this.agent;
    if (agent?.conn !== conn) return;
    if (msg === null) {
      this.opts.log.warn({}, "invalid agent message; closing");
      conn.close(POLICY_VIOLATION, "invalid message");
      this.detachAgent(conn);
      return;
    }
    agent.lastSeen = this.now();
    if (msg.t === "status") {
      const changed = agent.accessibility !== msg.accessibility || agent.paused !== msg.paused;
      agent.accessibility = msg.accessibility;
      agent.paused = msg.paused;
      if (changed) {
        this.opts.log.info({ accessibility: msg.accessibility, paused: msg.paused }, "agent status");
        this.broadcastStatus();
      }
    }
  }

  // ---- browser side -----------------------------------------------------

  openBrowser(conn: Conn<ServiceToBrowser>, email: string): number {
    if (this.session) this.endSession("superseded");
    const id = this.nextId++;
    this.session = {
      id,
      email,
      conn,
      lastSeen: this.now(),
      bucket: new TokenBucket(this.opts.rate.capacity, this.opts.rate.refillPerSec, this.now),
    };
    this.opts.log.info({ session: id, email }, "control session started");
    this.sendAgent({ t: "release" });
    this.sendAgent({ t: "session", active: true });
    this.broadcastStatus();
    return id;
  }

  closeBrowser(conn: Conn<ServiceToBrowser>): void {
    if (this.session?.conn !== conn) return;
    this.endSession(null);
  }

  onBrowserMessage(conn: Conn<ServiceToBrowser>, msg: BrowserMessage | null): void {
    const s = this.session;
    if (s?.conn !== conn) return;
    if (msg === null) {
      // Log only that it was invalid, never the content.
      this.opts.log.warn({ session: s.id }, "invalid browser message; ending session");
      this.endSession("invalid");
      return;
    }
    if (!s.bucket.take()) {
      this.opts.log.warn({ session: s.id }, "browser rate limit exceeded; ending session");
      this.endSession("rate_limited");
      return;
    }
    s.lastSeen = this.now();
    if (msg.t === "ping") {
      conn.send({ t: "pong" });
      return;
    }
    if (this.deliverable()) this.sendAgent(msg);
  }

  // ---- housekeeping -----------------------------------------------------

  /** Call periodically. Enforces idle timeouts and keeps the agent link alive. */
  tick(): void {
    const t = this.now();
    if (this.session && t - this.session.lastSeen > this.opts.browserIdleMs) {
      this.opts.log.info({ session: this.session.id }, "control session timed out");
      this.endSession("timeout");
    }
    if (this.agent) {
      if (t - this.agent.lastSeen > this.opts.agentIdleMs) {
        this.opts.log.warn({}, "agent timed out");
        const conn = this.agent.conn;
        this.detachAgent(conn);
        conn.close(GOING_AWAY, "timeout");
      } else {
        this.sendAgent({ t: "ping" });
      }
    }
  }

  shutdown(): void {
    if (this.session) this.endSession("shutdown");
    this.agent?.conn.close(GOING_AWAY, "shutdown");
    this.agent = null;
  }

  status(): Omit<StatusMessage, "t" | "controlling"> {
    return {
      agent: this.agent !== null,
      accessibility: this.agent?.accessibility ?? null,
      paused: this.agent?.paused ?? false,
    };
  }

  // ---- internals --------------------------------------------------------

  private deliverable(): boolean {
    return this.agent !== null && this.agent.accessibility === true && !this.agent.paused;
  }

  private endSession(reason: EndedReason | null): void {
    const s = this.session;
    if (!s) return;
    this.session = null;
    this.sendAgent({ t: "release" });
    this.sendAgent({ t: "session", active: false });
    this.opts.log.info({ session: s.id, reason: reason ?? "closed" }, "control session ended");
    if (reason) {
      s.conn.send({ t: "ended", reason });
      s.conn.close(reason === "invalid" || reason === "rate_limited" ? POLICY_VIOLATION : NORMAL, reason);
    }
  }

  private sendAgent(msg: ServiceToAgent): void {
    this.agent?.conn.send(msg);
  }

  private broadcastStatus(): void {
    if (!this.session) return;
    this.session.conn.send({ t: "status", ...this.status(), controlling: this.deliverable() });
  }
}
