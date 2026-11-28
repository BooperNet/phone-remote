import { beforeEach, describe, expect, it } from "vitest";
import type { BrowserMessage } from "../src/protocol.ts";
import { Touchpad } from "../src/web/gestures.ts";

let out: BrowserMessage[];
let pad: Touchpad;
beforeEach(() => {
  out = [];
  pad = new Touchpad((m) => out.push(m), { speed: () => 1, scroll: () => 2 });
});

const tap = (t: number, id = 1) => {
  pad.down(id, 100, 100, t);
  pad.up(id, t + 50);
};
const drag = (id: number, from: [number, number], to: [number, number], steps = 5) => {
  for (let i = 1; i <= steps; i++) {
    pad.move(id, from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps);
  }
};
const types = () => out.map((m) => m.t);

describe("Touchpad", () => {
  it("tap clicks; quick second tap double-clicks", () => {
    tap(0);
    tap(200);
    expect(out).toEqual([
      { t: "click", button: "left", count: 1 },
      { t: "click", button: "left", count: 2 },
    ]);
  });

  it("a slow second tap is a new single click", () => {
    tap(0);
    tap(1000);
    expect(out.map((m) => m.t === "click" && m.count)).toEqual([1, 1]);
  });

  it("tap then touch-and-move drags with the button held until lift", () => {
    tap(0);
    pad.down(1, 100, 100, 200);
    drag(1, [100, 100], [160, 100]);
    pad.frame(260);
    expect(out[1]).toEqual({ t: "button", button: "left", down: true });
    expect(out.some((m) => m.t === "move" && m.dx > 0)).toBe(true);
    pad.up(1, 400);
    expect(out.at(-1)).toEqual({ t: "button", button: "left", down: false });
    expect(pad.dragging).toBe(false);
  });

  it("tap then touch-and-hold (no movement) starts the drag after the tap window", () => {
    tap(0);
    pad.down(1, 100, 100, 200);
    pad.frame(300);
    expect(types()).toEqual(["click"]);
    pad.frame(460);
    expect(out.at(-1)).toEqual({ t: "button", button: "left", down: true });
    pad.up(1, 900);
    expect(out.at(-1)).toEqual({ t: "button", button: "left", down: false });
  });

  it("a plain one-finger drag only moves", () => {
    pad.down(1, 100, 100, 0);
    drag(1, [100, 100], [100, 200]);
    pad.frame(100);
    pad.up(1, 300);
    expect(types().every((t) => t === "move")).toBe(true);
  });

  it("two-finger tap right-clicks; two-finger drag scrolls", () => {
    pad.down(1, 100, 100, 0);
    pad.down(2, 150, 100, 10);
    pad.up(1, 60);
    pad.up(2, 70);
    expect(out).toEqual([{ t: "click", button: "right", count: 1 }]);

    out.length = 0;
    pad.down(1, 100, 100, 1000);
    pad.down(2, 150, 100, 1000);
    drag(1, [100, 100], [100, 140]);
    drag(2, [150, 100], [150, 140]);
    pad.frame(1100);
    expect(out).toEqual([{ t: "scroll", dx: 0, dy: 80 }]); // average finger travel 40 × scroll multiplier 2
  });

  it.each([
    ["up", [0, -100], "up"],
    ["down", [0, 100], "down"],
    ["left", [-100, 0], "right"],
    ["right", [100, 0], "left"],
  ] as const)("three-finger swipe %s sends ctrl+%s once", (_, [dx, dy], key) => {
    for (const id of [1, 2, 3]) pad.down(id, 100 * id, 300, 0);
    for (const id of [1, 2, 3]) drag(id, [100 * id, 300], [100 * id + dx, 300 + dy]);
    pad.frame(100);
    for (const id of [1, 2, 3]) pad.up(id, 200);
    expect(out).toEqual([{ t: "key", key, mods: ["ctrl"] }]);
  });

  it("a second touch with two fingers is not a drag", () => {
    tap(0);
    pad.down(1, 100, 100, 200);
    pad.down(2, 150, 100, 210);
    pad.frame(600);
    expect(out.some((m) => m.t === "button")).toBe(false);
  });

  it("cancel during a drag releases the button", () => {
    tap(0);
    pad.down(1, 100, 100, 200);
    pad.frame(500);
    pad.cancel();
    expect(out.at(-1)).toEqual({ t: "button", button: "left", down: false });
  });
});
