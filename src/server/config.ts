import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface Config {
  host: string;
  browserPort: number;
  agentPort: number;
  /** Exact Origin the browser WebSocket must present, e.g. https://control.boopernet.dev */
  publicOrigin: string;
  auth:
    | { mode: "access"; teamDomain: string; audience: string; allowedEmails: Set<string> }
    | { mode: "dev"; email: string };
  /** Lowercase hex SHA-256 of the agent's bearer token. */
  agentTokenSha256: string;
  webRoot: string;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const v = env[name]?.trim();
  if (!v) throw new Error(`missing required env ${name}`);
  return v;
}

/** Read a value from NAME, or from the file at NAME_FILE (for Podman secrets). */
function fromEnvOrFile(env: NodeJS.ProcessEnv, name: string): string {
  const file = env[`${name}_FILE`]?.trim();
  if (file) return readFileSync(file, "utf8").trim();
  return required(env, name);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const host = env.HOST ?? "0.0.0.0";
  const mode = env.AUTH_MODE ?? "access";

  let auth: Config["auth"];
  if (mode === "dev") {
    // Dev mode skips Cloudflare Access. Only allowed on loopback, so it can't
    // be enabled by accident in the container (which binds 0.0.0.0).
    if (host !== "127.0.0.1" && host !== "::1") {
      throw new Error("AUTH_MODE=dev is only allowed with HOST=127.0.0.1");
    }
    auth = { mode: "dev", email: env.DEV_EMAIL ?? "dev@localhost" };
  } else if (mode === "access") {
    const allowed = fromEnvOrFile(env, "ALLOWED_EMAILS")
      .split(/[\s,]+/)
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    if (allowed.length === 0) throw new Error("ALLOWED_EMAILS is empty");
    auth = {
      mode: "access",
      teamDomain: required(env, "CF_ACCESS_TEAM_DOMAIN").replace(/^https?:\/\//, "").replace(/\/$/, ""),
      audience: fromEnvOrFile(env, "CF_ACCESS_AUD"),
      allowedEmails: new Set(allowed),
    };
  } else {
    throw new Error(`unknown AUTH_MODE ${mode}`);
  }

  const agentTokenSha256 = fromEnvOrFile(env, "AGENT_TOKEN_SHA256").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(agentTokenSha256)) {
    throw new Error("AGENT_TOKEN_SHA256 must be 64 hex characters");
  }

  return {
    host,
    browserPort: Number(env.BROWSER_PORT ?? 8080),
    agentPort: Number(env.AGENT_PORT ?? 8765),
    publicOrigin: required(env, "PUBLIC_ORIGIN").replace(/\/$/, ""),
    auth,
    agentTokenSha256,
    webRoot: resolve(env.WEB_ROOT ?? new URL("../../web/", import.meta.url).pathname),
  };
}
