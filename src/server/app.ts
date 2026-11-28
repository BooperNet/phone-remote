import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import websocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import type { WebSocket } from "ws";
import {
  AgentMessage,
  BrowserMessage,
  MAX_MESSAGE_BYTES,
  SUBPROTOCOL,
  parseFrame,
  type ServiceToAgent,
  type ServiceToBrowser,
} from "../protocol.ts";
import { checkAgentToken, type BrowserAuthenticator } from "./auth.ts";
import type { Config } from "./config.ts";
import { Relay, type Conn } from "./relay.ts";

declare module "fastify" {
  interface FastifyRequest {
    userEmail: string;
  }
}

const wsOptions = {
  maxPayload: MAX_MESSAGE_BYTES,
  handleProtocols: (protocols: Set<string>) => (protocols.has(SUBPROTOCOL) ? SUBPROTOCOL : false),
};

function offersSubprotocol(req: FastifyRequest): boolean {
  const header = req.headers["sec-websocket-protocol"];
  return typeof header === "string" && header.split(",").some((p) => p.trim() === SUBPROTOCOL);
}

function wrap<Out>(socket: WebSocket): Conn<Out> {
  return {
    send: (msg) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg));
    },
    close: (code, reason) => socket.close(code, reason),
  };
}

// Never log request headers (they carry the Access JWT and agent token).
const logger = {
  level: process.env.LOG_LEVEL ?? "info",
  serializers: {
    req: (req: FastifyRequest) => ({ method: req.method, url: req.url.split("?")[0] }),
  },
};

/** Public listener, reached only through Cloudflare Tunnel + Access. */
export async function buildBrowserApp(cfg: Config, relay: Relay, authenticate: BrowserAuthenticator): Promise<FastifyInstance> {
  const app = Fastify({ logger, trustProxy: false, bodyLimit: 1024, forceCloseConnections: true });
  app.decorateRequest("userEmail", "");

  const connectSrc = `'self' ${cfg.publicOrigin.replace(/^http/, "ws")}`;
  app.addHook("onSend", async (_req, reply) => {
    reply.header(
      "Content-Security-Policy",
      `default-src 'self'; connect-src ${connectSrc}; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    );
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header("Cache-Control", "no-store");
  });

  // Unauthenticated liveness for the container healthcheck; reveals nothing.
  app.get("/healthz", async () => ({ ok: true }));

  const requireIdentity = async (req: FastifyRequest, reply: FastifyReply) => {
    const result = await authenticate(req.headers);
    if (!result.ok) {
      req.log.warn({ reason: result.reason }, "browser auth rejected");
      return reply.code(403).send({ error: "forbidden" });
    }
    req.userEmail = result.email;
  };

  // Everything else requires a valid Access identity. WebSocket upgrades are
  // the exception: a reply sent from a global onRequest hook during an upgrade
  // never closes the client's socket (a leak), and `req.ws` isn't set yet here.
  // So the one WebSocket route authenticates in its own preValidation, and
  // upgrade attempts on any other path are dropped outright.
  app.addHook("onRequest", async (req, reply) => {
    if (req.headers.upgrade !== undefined) {
      if (req.url === "/ws/control") return;
      req.raw.socket.destroy();
      return reply.hijack();
    }
    if (req.url === "/healthz") return;
    return requireIdentity(req, reply);
  });

  await app.register(websocket, { options: wsOptions });

  app.get(
    "/ws/control",
    {
      websocket: true,
      preValidation: async (req, reply) => {
        await requireIdentity(req, reply);
        if (reply.sent) return;
        if (req.headers.origin !== cfg.publicOrigin) {
          req.log.warn({}, "websocket origin rejected");
          return reply.code(403).send({ error: "bad origin" });
        }
        if (!offersSubprotocol(req)) return reply.code(400).send({ error: "unsupported protocol version" });
      },
    },
    (socket, req) => {
      const conn = wrap<ServiceToBrowser>(socket);
      relay.openBrowser(conn, req.userEmail);
      socket.on("message", (data, isBinary) => {
        relay.onBrowserMessage(conn, isBinary ? null : parseFrame(BrowserMessage, data as Buffer));
      });
      socket.on("close", () => relay.closeBrowser(conn));
      socket.on("error", () => relay.closeBrowser(conn));
    },
  );

  await app.register(fastifyStatic, { root: cfg.webRoot, index: "index.html" });
  return app;
}

/** Agent listener. Published only on the Mac's loopback interface. */
export async function buildAgentApp(cfg: Config, relay: Relay): Promise<FastifyInstance> {
  const app = Fastify({ logger, trustProxy: false, bodyLimit: 1024, forceCloseConnections: true });
  await app.register(websocket, { options: wsOptions });

  app.get(
    "/agent",
    {
      websocket: true,
      preValidation: async (req, reply) => {
        // Browsers always send Origin; the native agent never does. Rejecting
        // it blocks web pages on the Mac from reaching this port.
        if (req.headers.origin !== undefined) return reply.code(403).send({ error: "forbidden" });
        if (!checkAgentToken(req.headers.authorization, cfg.agentTokenSha256)) {
          req.log.warn({}, "agent auth rejected");
          return reply.code(401).send({ error: "unauthorized" });
        }
        if (!offersSubprotocol(req)) return reply.code(400).send({ error: "unsupported protocol version" });
      },
    },
    (socket) => {
      const conn = wrap<ServiceToAgent>(socket);
      relay.attachAgent(conn);
      socket.on("message", (data, isBinary) => {
        relay.onAgentMessage(conn, isBinary ? null : parseFrame(AgentMessage, data as Buffer));
      });
      socket.on("close", () => relay.detachAgent(conn));
      socket.on("error", () => relay.detachAgent(conn));
    },
  );

  app.get("/healthz", async () => ({ ok: true }));
  return app;
}
