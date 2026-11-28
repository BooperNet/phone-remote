import { describe, expect, it } from "vitest";
import { AgentMessage, BrowserMessage, MAX_MESSAGE_BYTES, parseFrame } from "../src/protocol.ts";

const p = (v: unknown) => parseFrame(BrowserMessage, JSON.stringify(v));

describe("browser protocol", () => {
  it("accepts valid commands", () => {
    expect(p({ t: "move", dx: 3, dy: -4 })).toEqual({ t: "move", dx: 3, dy: -4 });
    expect(p({ t: "click", button: "right", count: 1 })).not.toBeNull();
    expect(p({ t: "key", key: "c", mods: ["cmd"] })).not.toBeNull();
    expect(p({ t: "text", text: "héllo 👋" })).not.toBeNull();
    expect(p({ t: "release" })).not.toBeNull();
  });

  it("rejects unknown types, extra fields, and out-of-range values", () => {
    expect(p({ t: "exec", cmd: "ls" })).toBeNull();
    expect(p({ t: "move", dx: 1, dy: 1, extra: 1 })).toBeNull();
    expect(p({ t: "move", dx: 1001, dy: 0 })).toBeNull();
    expect(p({ t: "move", dx: 1.5, dy: 0 })).toBeNull();
    expect(p({ t: "click", button: "middle", count: 1 })).toBeNull();
    expect(p({ t: "click", button: "left", count: 3 })).toBeNull();
    expect(p({ t: "key", key: "f13", mods: [] })).toBeNull();
    expect(p({ t: "key", key: "a", mods: ["cmd", "cmd"] })).toBeNull();
  });

  it("rejects control characters and over-long text", () => {
    expect(p({ t: "text", text: "a\nb" })).toBeNull();
    expect(p({ t: "text", text: "\u001b[2J" })).toBeNull();
    expect(p({ t: "text", text: "" })).toBeNull();
    expect(p({ t: "text", text: "x".repeat(201) })).toBeNull();
  });

  it("rejects non-JSON and oversized frames", () => {
    expect(parseFrame(BrowserMessage, "{nope")).toBeNull();
    expect(parseFrame(BrowserMessage, " ".repeat(MAX_MESSAGE_BYTES + 1))).toBeNull();
  });

  it("does not accept agent messages from a browser and vice versa", () => {
    expect(p({ t: "status", accessibility: true, paused: false })).toBeNull();
    expect(parseFrame(AgentMessage, JSON.stringify({ t: "move", dx: 1, dy: 1 }))).toBeNull();
  });
});
