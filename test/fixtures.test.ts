import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { InputCommand, KEY_NAMES, parseFrame } from "../src/protocol.ts";

// Golden vectors shared with the Swift tests (mac-agent/Tests/AgentCoreTests).
const load = (name: string) =>
  JSON.parse(readFileSync(new URL(`../protocol/fixtures/${name}`, import.meta.url), "utf8"));

describe("shared protocol fixtures", () => {
  const { valid, invalid } = load("input-commands.json") as { valid: string[]; invalid: string[] };

  it.each(valid)("accepts %s", (raw) => {
    expect(parseFrame(InputCommand, raw)).not.toBeNull();
  });
  it.each(invalid)("rejects %s", (raw) => {
    expect(parseFrame(InputCommand, raw)).toBeNull();
  });
  it("key names match the fixture list", () => {
    expect([...KEY_NAMES]).toEqual(load("key-names.json"));
  });
});
