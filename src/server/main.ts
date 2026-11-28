import { makeBrowserAuthenticator } from "./auth.ts";
import { buildAgentApp, buildBrowserApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { Relay } from "./relay.ts";

const cfg = loadConfig();

const relay = new Relay({
  browserIdleMs: 15_000,
  agentIdleMs: 15_000,
  rate: { capacity: 300, refillPerSec: 150 },
  log: {
    info: (o, m) => console.log(JSON.stringify({ level: "info", msg: m, ...o })),
    warn: (o, m) => console.log(JSON.stringify({ level: "warn", msg: m, ...o })),
  },
});

const browser = await buildBrowserApp(cfg, relay, makeBrowserAuthenticator(cfg.auth));
const agent = await buildAgentApp(cfg, relay);

if (cfg.auth.mode === "dev") browser.log.warn("AUTH_MODE=dev: Cloudflare Access verification is DISABLED");

await browser.listen({ host: cfg.host, port: cfg.browserPort });
await agent.listen({ host: cfg.host, port: cfg.agentPort });

const timer = setInterval(() => relay.tick(), 5_000);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.once(sig, async () => {
    clearInterval(timer);
    relay.shutdown();
    await Promise.allSettled([browser.close(), agent.close()]);
    process.exit(0);
  });
}
