import { createHash, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { Config } from "./config.ts";

export type BrowserAuthResult = { ok: true; email: string } | { ok: false; reason: string };
export type BrowserAuthenticator = (headers: Record<string, string | string[] | undefined>) => Promise<BrowserAuthResult>;

/**
 * Verifies the Cloudflare Access JWT that Access adds to every proxied request
 * (`Cf-Access-Jwt-Assertion`). Checks the signature against the team's JWKS,
 * the issuer, the application audience (AUD tag), and the email allowlist, as
 * defense in depth behind the Access policy.
 */
export function makeBrowserAuthenticator(auth: Config["auth"], jwks?: JWTVerifyGetKey): BrowserAuthenticator {
  if (auth.mode === "dev") {
    return async () => ({ ok: true, email: auth.email });
  }
  const issuer = `https://${auth.teamDomain}`;
  const keys = jwks ?? createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
  return async (headers) => {
    const token = headers["cf-access-jwt-assertion"];
    if (typeof token !== "string" || token.length === 0) return { ok: false, reason: "missing access token" };
    try {
      const { payload } = await jwtVerify(token, keys, { issuer, audience: auth.audience, algorithms: ["RS256"] });
      const email = typeof payload.email === "string" ? payload.email.toLowerCase() : "";
      if (!email) return { ok: false, reason: "token has no email" };
      if (!auth.allowedEmails.has(email)) return { ok: false, reason: "email not allowed" };
      return { ok: true, email };
    } catch {
      return { ok: false, reason: "invalid access token" };
    }
  };
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** Constant-time check of `Authorization: Bearer <token>` against the paired token hash. */
export function checkAgentToken(authorization: string | undefined, expectedSha256: string): boolean {
  const m = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(authorization ?? "");
  if (!m?.[1]) return false;
  const got = Buffer.from(sha256Hex(m[1]), "hex");
  const want = Buffer.from(expectedSha256, "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}
