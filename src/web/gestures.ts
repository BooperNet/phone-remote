import { MAX_MOVE, MAX_SCROLL, type BrowserMessage, type KeyName } from "../protocol.ts";

/**
 * Touchpad gesture recognizer. Pure: it's fed pointer events with timestamps
 * and emits protocol messages, so it can be unit-tested without a DOM.
 *
 * - 1 finger: move. Tap: left click. Tap, tap: double click.
 * - Tap, then touch again and hold or move: drag (left button held until lift).
 * - 2 fingers: scroll. Two-finger tap: right click.
 * - 3-finger swipe: Mission Control (up), App Exposé (down), switch Space
 *   (left/right), sent as the default macOS ⌃+arrow shortcuts.
 */
export interface GestureOptions {
  speed: () => number;
  /** Scroll multiplier; negative inverts direction. */
  scroll: () => number;
  tapMs?: number;
  slopPx?: number;
  doubleTapMs?: number;
  swipePx?: number;
}

type Pt = { x: number; y: number; sx: number; sy: number };

// Fingers moving left reveal the Space to the right, as on a MacBook trackpad.
const SWIPE_KEYS = { up: "up", down: "down", left: "right", right: "left" } as const satisfies Record<string, KeyName>;

export class Touchpad {
  private readonly emit: (m: BrowserMessage) => void;
  private readonly o: Required<GestureOptions>;
  private readonly pointers = new Map<number, Pt>();
  private start = 0;
  private maxPointers = 0;
  private moved = false;
  /** This gesture began soon after a tap: a candidate for double click or drag. */
  private secondTouch = false;
  private lastTapAt: number | null = null;
  private swipe = { x: 0, y: 0, fired: false };
  private accMove = { x: 0, y: 0 };
  private accScroll = { x: 0, y: 0 };
  private _dragging = false;

  constructor(emit: (m: BrowserMessage) => void, opts: GestureOptions) {
    this.emit = emit;
    this.o = { tapMs: 250, slopPx: 10, doubleTapMs: 350, swipePx: 60, ...opts };
  }

  get dragging(): boolean {
    return this._dragging;
  }

  down(id: number, x: number, y: number, t: number): void {
    if (this.pointers.size === 0) {
      this.start = t;
      this.maxPointers = 0;
      this.moved = false;
      this.swipe = { x: 0, y: 0, fired: false };
      this.secondTouch = this.lastTapAt !== null && t - this.lastTapAt < this.o.doubleTapMs;
    }
    this.pointers.set(id, { x, y, sx: x, sy: y });
    this.maxPointers = Math.max(this.maxPointers, this.pointers.size);
    if (this.maxPointers > 1) this.secondTouch = false;
  }

  move(id: number, x: number, y: number): void {
    const p = this.pointers.get(id);
    if (!p) return;
    const dx = x - p.x;
    const dy = y - p.y;
    p.x = x;
    p.y = y;
    if (Math.hypot(p.x - p.sx, p.y - p.sy) > this.o.slopPx) this.moved = true;

    if (this.maxPointers === 1) {
      if (this.secondTouch && this.moved && !this._dragging) this.startDrag();
      const accel = 1 + Math.min(Math.hypot(dx, dy), 40) * 0.06;
      this.accMove.x += dx * this.o.speed() * accel;
      this.accMove.y += dy * this.o.speed() * accel;
    } else if (this.maxPointers === 2 && this.pointers.size === 2) {
      const k = this.o.scroll() / 2; // each finger contributes half
      this.accScroll.x += dx * k;
      this.accScroll.y += dy * k;
    } else if (this.maxPointers >= 3) {
      this.swipe.x += dx / this.pointers.size;
      this.swipe.y += dy / this.pointers.size;
      this.maybeSwipe();
    }
  }

  up(id: number, t: number): void {
    if (!this.pointers.delete(id) || this.pointers.size > 0) return;
    if (this._dragging) {
      this.stopDrag();
      this.lastTapAt = null;
      return;
    }
    const tap = !this.moved && t - this.start < this.o.tapMs;
    if (tap && this.maxPointers === 1) {
      if (this.secondTouch) {
        this.emit({ t: "click", button: "left", count: 2 });
        this.lastTapAt = null;
      } else {
        this.emit({ t: "click", button: "left", count: 1 });
        this.lastTapAt = t;
      }
    } else if (tap && this.maxPointers === 2) {
      this.emit({ t: "click", button: "right", count: 1 });
      this.lastTapAt = null;
    } else {
      this.lastTapAt = null;
    }
  }

  /** The OS took the touch (system gesture, incoming call): drop everything. */
  cancel(): void {
    this.pointers.clear();
    this.accMove = { x: 0, y: 0 };
    this.accScroll = { x: 0, y: 0 };
    this.lastTapAt = null;
    if (this._dragging) this.stopDrag();
  }

  /** Call every frame: starts a press-and-hold drag and flushes accumulated motion. */
  frame(t: number): void {
    if (
      this.secondTouch && !this._dragging && !this.moved &&
      this.pointers.size === 1 && t - this.start >= this.o.tapMs
    ) {
      this.startDrag();
    }
    const mx = Math.trunc(this.accMove.x);
    const my = Math.trunc(this.accMove.y);
    if (mx || my) {
      this.emit({ t: "move", dx: clamp(mx, MAX_MOVE), dy: clamp(my, MAX_MOVE) });
      this.accMove.x -= mx;
      this.accMove.y -= my;
    }
    const sx = Math.trunc(this.accScroll.x);
    const sy = Math.trunc(this.accScroll.y);
    if (sx || sy) {
      this.emit({ t: "scroll", dx: clamp(sx, MAX_SCROLL), dy: clamp(sy, MAX_SCROLL) });
      this.accScroll.x -= sx;
      this.accScroll.y -= sy;
    }
  }

  /** Forget local state without emitting (the connection is gone). */
  reset(): void {
    this.pointers.clear();
    this.accMove = { x: 0, y: 0 };
    this.accScroll = { x: 0, y: 0 };
    this.lastTapAt = null;
    this._dragging = false;
  }

  private maybeSwipe(): void {
    if (this.swipe.fired) return;
    const { x, y } = this.swipe;
    if (Math.max(Math.abs(x), Math.abs(y)) < this.o.swipePx) return;
    this.swipe.fired = true; // one command per swipe
    const dir = Math.abs(x) > Math.abs(y) ? (x < 0 ? "left" : "right") : y < 0 ? "up" : "down";
    this.emit({ t: "key", key: SWIPE_KEYS[dir], mods: ["ctrl"] });
  }

  private startDrag(): void {
    this._dragging = true;
    this.emit({ t: "button", button: "left", down: true });
  }

  private stopDrag(): void {
    this._dragging = false;
    this.emit({ t: "button", button: "left", down: false });
  }
}

const clamp = (v: number, m: number) => Math.max(-m, Math.min(m, v));
