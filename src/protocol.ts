/**
 * phone-remote control protocol, version 1.
 *
 * The version is negotiated with the WebSocket subprotocol
 * (`Sec-WebSocket-Protocol: phone-remote.v1`). Messages are JSON objects
 * discriminated by `t`. Unknown types, unknown fields, and out-of-range
 * values are rejected, and the connection is closed.
 *
 * The Swift agent mirrors these definitions in
 * mac-agent/Sources/AgentCore/Protocol.swift. Keep them in sync and bump the
 * subprotocol for breaking changes.
 */
import { z } from "zod";

export const SUBPROTOCOL = "phone-remote.v1";
export const MAX_MESSAGE_BYTES = 4096;
export const MAX_TEXT_LENGTH = 200;
export const MAX_MOVE = 1000;
export const MAX_SCROLL = 2000;

export const BUTTONS = ["left", "right"] as const;
export const MODIFIERS = ["cmd", "shift", "alt", "ctrl"] as const;

const LETTERS = "abcdefghijklmnopqrstuvwxyz".split("");
const DIGITS = "0123456789".split("");
export const KEY_NAMES = [
  "return", "tab", "space", "delete", "forwardDelete", "escape",
  "left", "right", "up", "down", "home", "end", "pageUp", "pageDown",
  "minus", "equal", "bracketLeft", "bracketRight", "backslash", "semicolon",
  "quote", "comma", "period", "slash", "grave",
  ...LETTERS,
  ...DIGITS,
] as const;
export type KeyName = (typeof KEY_NAMES)[number];
export type Modifier = (typeof MODIFIERS)[number];
export type Button = (typeof BUTTONS)[number];

const int = (min: number, max: number) => z.number().int().min(min).max(max);
// Text must be printable: control characters are sent as named keys.
const printable = z
  .string()
  .min(1)
  .max(MAX_TEXT_LENGTH)
  .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), "control characters not allowed");

const Move = z.strictObject({ t: z.literal("move"), dx: int(-MAX_MOVE, MAX_MOVE), dy: int(-MAX_MOVE, MAX_MOVE) });
const ButtonMsg = z.strictObject({ t: z.literal("button"), button: z.enum(BUTTONS), down: z.boolean() });
const Click = z.strictObject({ t: z.literal("click"), button: z.enum(BUTTONS), count: int(1, 2) });
const Scroll = z.strictObject({ t: z.literal("scroll"), dx: int(-MAX_SCROLL, MAX_SCROLL), dy: int(-MAX_SCROLL, MAX_SCROLL) });
const Text = z.strictObject({ t: z.literal("text"), text: printable });
const Key = z.strictObject({
  t: z.literal("key"),
  key: z.enum(KEY_NAMES),
  mods: z.array(z.enum(MODIFIERS)).max(4).refine((m) => new Set(m).size === m.length, "duplicate modifier"),
});
const Release = z.strictObject({ t: z.literal("release") });
const Ping = z.strictObject({ t: z.literal("ping") });

/** Input commands: browser -> service, and forwarded unchanged service -> agent. */
export const InputCommand = z.discriminatedUnion("t", [Move, ButtonMsg, Click, Scroll, Text, Key, Release]);
export type InputCommand = z.infer<typeof InputCommand>;

/** Everything a browser may send. */
export const BrowserMessage = z.discriminatedUnion("t", [Move, ButtonMsg, Click, Scroll, Text, Key, Release, Ping]);
export type BrowserMessage = z.infer<typeof BrowserMessage>;

/** Everything the agent may send. */
export const AgentMessage = z.discriminatedUnion("t", [
  z.strictObject({ t: z.literal("status"), accessibility: z.boolean(), paused: z.boolean() }),
  z.strictObject({ t: z.literal("pong") }),
]);
export type AgentMessage = z.infer<typeof AgentMessage>;

/** Service -> browser. */
export type StatusMessage = {
  t: "status";
  /** A paired agent is connected. */
  agent: boolean;
  /** Agent has macOS Accessibility (event posting) permission; null when unknown. */
  accessibility: boolean | null;
  /** The agent's local Stop is engaged. */
  paused: boolean;
  /** This browser holds the control session and input is being delivered. */
  controlling: boolean;
};
export type EndedReason = "superseded" | "timeout" | "invalid" | "rate_limited" | "shutdown";
export type ServiceToBrowser = StatusMessage | { t: "pong" } | { t: "ended"; reason: EndedReason };

/** Service -> agent: input commands plus session/keepalive control. */
export type ServiceToAgent = InputCommand | { t: "session"; active: boolean } | { t: "ping" };

/** Parse a raw frame; returns null for oversized, non-JSON, or invalid input. */
export function parseFrame<T>(schema: z.ZodType<T>, raw: string | Buffer): T | null {
  const text = typeof raw === "string" ? raw : raw.toString("utf8");
  if (Buffer.byteLength(text, "utf8") > MAX_MESSAGE_BYTES) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const result = schema.safeParse(value);
  return result.success ? result.data : null;
}
