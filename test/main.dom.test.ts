// @vitest-environment happy-dom
// Drives the real DOM wiring in src/web/main.ts against a fake WebSocket and
// asserts the protocol messages it sends.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserMessage, SUBPROTOCOL, parseFrame } from "../src/protocol.ts";

class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket;
  readyState = 0;
  sent: any[] = [];
  closed: [number?, string?] | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  url: string;
  protocol: string;
  constructor(url: string, protocol: string) {
    this.url = url;
    this.protocol = protocol;
    FakeSocket.last = this;
  }
  send(data: string) {
    // Everything the page sends must be valid for the server's schema.
    expect(parseFrame(BrowserMessage, data)).not.toBeNull();
    this.sent.push(JSON.parse(data));
  }
  close(code?: number, reason?: string) {
    this.closed = [code, reason];
    this.readyState = 3;
    this.onclose?.();
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(m: unknown) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
}

const html = readFileSync(resolve(process.cwd(), "src/web/index.html"), "utf8");
const $ = (id: string) => document.getElementById(id)!;

async function boot() {
  vi.resetModules();
  // Load the real page, minus the script (imported below) and stylesheet.
  const page = new DOMParser().parseFromString(html, "text/html");
  for (const el of page.querySelectorAll("script, link")) el.remove();
  document.body.innerHTML = page.body.innerHTML;
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("requestAnimationFrame", () => 0);
  await import("../src/web/main.ts");
}

async function connected() {
  $("connect").click();
  const s = FakeSocket.last;
  s.open();
  s.receive({ t: "status", agent: true, accessibility: true, paused: false, controlling: true });
  return s;
}

beforeEach(async () => {
  localStorage.clear();
  await boot();
});

describe("main.ts DOM wiring", () => {
  it("connects with the protocol subprotocol and renders status", async () => {
    const s = await connected();
    expect(s.protocol).toBe(SUBPROTOCOL);
    expect($("statusText").textContent).toBe("Controlling");
    s.receive({ t: "status", agent: false, accessibility: null, paused: false, controlling: false });
    expect($("statusText").textContent).toBe("Mac agent offline");
  });

  it("sends nothing before the socket is open", () => {
    $("connect").click();
    document.querySelector<HTMLButtonElement>('[data-key="escape"]')!.click();
    expect(FakeSocket.last.sent).toEqual([]);
  });

  it("key buttons send their fixed key and modifiers", async () => {
    const s = await connected();
    document.querySelector<HTMLButtonElement>('[data-key="z"][data-mods="cmd"]')!.click();
    document.querySelector<HTMLButtonElement>('[data-key="tab"][data-mods="ctrl,shift"]')!.click();
    expect(s.sent).toEqual([
      { t: "key", key: "z", mods: ["cmd"] },
      { t: "key", key: "tab", mods: ["ctrl", "shift"] },
    ]);
  });

  it("typing maps beforeinput to text and named keys", async () => {
    const s = await connected();
    const kbd = $("kbd");
    const fire = (inputType: string, data?: string) =>
      kbd.dispatchEvent(new InputEvent("beforeinput", { inputType, data, cancelable: true }));
    fire("insertText", "hi");
    fire("insertParagraph");
    fire("deleteContentBackward");
    fire("deleteWordBackward");
    expect(s.sent).toEqual([
      { t: "text", text: "hi" },
      { t: "key", key: "return", mods: [] },
      { t: "key", key: "delete", mods: [] },
      { t: "key", key: "delete", mods: ["alt"] },
    ]);
  });

  it("STOP releases input and disconnects", async () => {
    const s = await connected();
    $("stop").click();
    expect(s.sent).toContainEqual({ t: "release" });
    expect(s.closed?.[0]).toBe(1000);
    expect($("statusText").textContent).toBe("Disconnected");
    expect($("notice").textContent).toContain("Stopped");
  });

  it("shows why a session ended", async () => {
    const s = await connected();
    s.receive({ t: "ended", reason: "superseded" });
    expect($("notice").hidden).toBe(false);
    expect($("notice").textContent).toBe("Another device or tab took control.");
  });

  it("a refused upgrade tells the user to reload", () => {
    $("connect").click();
    FakeSocket.last.close();
    expect($("notice").textContent).toContain("sign-in may have expired");
  });

  it("releases when the page is hidden", async () => {
    const s = await connected();
    window.dispatchEvent(new Event("pagehide"));
    expect(s.sent).toContainEqual({ t: "release" });
  });

  it("persists settings", () => {
    const speed = $("speed") as HTMLInputElement;
    speed.value = "3";
    speed.dispatchEvent(new Event("change"));
    expect(JSON.parse(localStorage.getItem("booper-remote.settings")!).speed).toBe(3);
  });
});
