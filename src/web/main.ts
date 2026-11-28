import {
  MAX_TEXT_LENGTH,
  SUBPROTOCOL,
  type BrowserMessage,
  type KeyName,
  type Modifier,
  type ServiceToBrowser,
  type StatusMessage,
} from "../protocol.ts";
import { Touchpad } from "./gestures.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const pad = $<HTMLElement>("pad");
const dot = $<HTMLElement>("dot");
const statusText = $<HTMLElement>("statusText");
const notice = $<HTMLElement>("notice");
const connectBtn = $<HTMLButtonElement>("connect");
const stopBtn = $<HTMLButtonElement>("stop");
const kbd = $<HTMLTextAreaElement>("kbd");
const speedInput = $<HTMLInputElement>("speed");
const scrollSpeedInput = $<HTMLInputElement>("scrollSpeed");
const invertInput = $<HTMLInputElement>("invert");

// ---------------------------------------------------------------- settings

const SETTINGS_KEY = "booper-remote.settings";
function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}");
    if (typeof s.speed === "number") speedInput.value = String(s.speed);
    if (typeof s.scrollSpeed === "number") scrollSpeedInput.value = String(s.scrollSpeed);
    if (typeof s.invert === "boolean") invertInput.checked = s.invert;
  } catch {
    /* storage unavailable: defaults */
  }
}
function saveSettings() {
  try {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ speed: +speedInput.value, scrollSpeed: +scrollSpeedInput.value, invert: invertInput.checked }),
    );
  } catch {
    /* ignore */
  }
}
loadSettings();
for (const el of [speedInput, scrollSpeedInput, invertInput]) el.addEventListener("change", saveSettings);

// -------------------------------------------------------------- connection

let ws: WebSocket | null = null;
let wantConnected = false;
let opened = false;
let pingTimer: number | undefined;
let lastStatus: StatusMessage | null = null;

function send(msg: BrowserMessage): void {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function connect(): void {
  if (ws) return;
  wantConnected = true;
  opened = false;
  showNotice(null);
  render("connecting");
  const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/control`;
  const sock = new WebSocket(url, SUBPROTOCOL);
  ws = sock;
  sock.onopen = () => {
    opened = true;
    pingTimer = window.setInterval(() => send({ t: "ping" }), 5000);
    render();
  };
  sock.onmessage = (ev) => {
    let msg: ServiceToBrowser;
    try {
      msg = JSON.parse(ev.data as string);
    } catch {
      return;
    }
    if (msg.t === "status") {
      lastStatus = msg;
      render();
    } else if (msg.t === "ended") {
      wantConnected = false;
      showNotice(
        {
          superseded: "Another device or tab took control.",
          timeout: "Session timed out.",
          invalid: "Session ended: the service rejected a message.",
          rate_limited: "Session ended: too many events.",
          shutdown: "The service is restarting.",
        }[msg.reason],
      );
    }
  };
  sock.onclose = () => {
    window.clearInterval(pingTimer);
    ws = null;
    lastStatus = null;
    resetLocalInput();
    if (!opened && wantConnected) {
      // Upgrade refused before open: most likely the Access session expired.
      wantConnected = false;
      showNotice("Couldn't connect. Your sign-in may have expired. Reload the page to sign in again.", true);
    }
    render();
  };
}

function disconnect(): void {
  wantConnected = false;
  send({ t: "release" });
  ws?.close(1000, "client disconnect");
}

function emergencyStop(): void {
  send({ t: "release" });
  resetLocalInput();
  disconnect();
  showNotice("Stopped. All input released.");
}

connectBtn.addEventListener("click", () => (ws ? disconnect() : connect()));
stopBtn.addEventListener("click", emergencyStop);

// iOS suspends background pages; release proactively and resume on return.
let resumeOnVisible = false;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    resumeOnVisible = wantConnected;
    if (ws) {
      send({ t: "release" });
      ws.close(1000, "hidden");
    }
  } else if (resumeOnVisible) {
    resumeOnVisible = false;
    connect();
  }
});
window.addEventListener("pagehide", () => send({ t: "release" }));

// ---------------------------------------------------------------- status UI

function showNotice(text: string | null | undefined, withReload = false): void {
  notice.hidden = !text;
  notice.textContent = text ?? "";
  if (text && withReload) {
    const b = document.createElement("button");
    b.className = "btn";
    b.textContent = "Reload";
    b.style.marginLeft = "8px";
    b.onclick = () => location.reload();
    notice.append(b);
  }
}

function render(phase?: "connecting"): void {
  connectBtn.textContent = ws ? "Disconnect" : "Connect";
  let cls = "";
  let text = "Disconnected";
  if (phase === "connecting" || (ws && !opened)) {
    cls = "warn";
    text = "Connecting…";
  } else if (ws && lastStatus) {
    const s = lastStatus;
    if (!s.agent) [cls, text] = ["bad", "Mac agent offline"];
    else if (s.accessibility === false) [cls, text] = ["bad", "Mac: Accessibility permission missing"];
    else if (s.paused) [cls, text] = ["warn", "Paused on the Mac"];
    else if (s.controlling) [cls, text] = ["ok", "Controlling"];
    else [cls, text] = ["warn", "Waiting for Mac…"];
  } else if (ws) {
    [cls, text] = ["warn", "Connected…"];
  }
  dot.className = `dot ${cls}`;
  statusText.textContent = text;
  pad.classList.toggle("active", lastStatus?.controlling === true);
}
render();

// ----------------------------------------------------------------- touchpad

const touchpad = new Touchpad(send, {
  speed: () => +speedInput.value,
  scroll: () => +scrollSpeedInput.value * (invertInput.checked ? -1 : 1),
});

pad.addEventListener("pointerdown", (e) => {
  pad.setPointerCapture(e.pointerId);
  touchpad.down(e.pointerId, e.clientX, e.clientY, e.timeStamp);
  e.preventDefault();
});
pad.addEventListener("pointermove", (e) => {
  touchpad.move(e.pointerId, e.clientX, e.clientY);
  e.preventDefault();
});
pad.addEventListener("pointerup", (e) => touchpad.up(e.pointerId, e.timeStamp));
pad.addEventListener("pointercancel", () => touchpad.cancel());
// Block iOS's own multi-finger gestures (e.g. three-finger undo) on the pad.
pad.addEventListener("touchstart", (e) => e.preventDefault(), { passive: false });

function frame(t: number) {
  touchpad.frame(t);
  pad.classList.toggle("dragging", touchpad.dragging);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

function resetLocalInput() {
  clearMods();
  touchpad.reset();
}

// ---------------------------------------------------------- keys and mods

const mods = new Set<Modifier>();
const modButtons = document.querySelectorAll<HTMLButtonElement>("[data-mod]");
function clearMods() {
  mods.clear();
  for (const b of modButtons) b.setAttribute("aria-pressed", "false");
}
for (const b of modButtons) {
  b.addEventListener("click", () => {
    const m = b.dataset.mod as Modifier;
    if (mods.has(m)) mods.delete(m);
    else mods.add(m);
    b.setAttribute("aria-pressed", String(mods.has(m)));
  });
}

function sendKey(key: KeyName, extra: Modifier[] = []) {
  const all = new Set<Modifier>([...mods, ...extra]);
  send({ t: "key", key, mods: [...all] });
  clearMods();
}
for (const b of document.querySelectorAll<HTMLButtonElement>("[data-key]")) {
  const preset = (b.dataset.mods?.split(",").filter(Boolean) ?? []) as Modifier[];
  b.addEventListener("click", () => sendKey(b.dataset.key as KeyName, preset));
}

const PUNCT: Record<string, KeyName> = {
  "-": "minus", "=": "equal", "[": "bracketLeft", "]": "bracketRight", "\\": "backslash",
  ";": "semicolon", "'": "quote", ",": "comma", ".": "period", "/": "slash", "`": "grave", " ": "space",
};
function charToKey(ch: string): { key: KeyName; shift: boolean } | null {
  if (/^[a-z0-9]$/.test(ch)) return { key: ch as KeyName, shift: false };
  if (/^[A-Z]$/.test(ch)) return { key: ch.toLowerCase() as KeyName, shift: true };
  const k = PUNCT[ch];
  return k ? { key: k, shift: false } : null;
}

function typeText(text: string) {
  if (!text) return;
  // With a modifier armed, a single mappable character becomes a shortcut (⌘C).
  if (mods.size > 0 && [...text].length === 1) {
    const k = charToKey(text);
    if (k) return sendKey(k.key, k.shift ? ["shift"] : []);
  }
  clearMods();
  const chars = [...text];
  for (let i = 0; i < chars.length; i += MAX_TEXT_LENGTH / 2) {
    send({ t: "text", text: chars.slice(i, i + MAX_TEXT_LENGTH / 2).join("") });
  }
}

// iOS keyboards: handle beforeinput and keep the field empty, so every
// keystroke (including backspace on an "empty" field) produces an event.
// Composition (dictation, IME) is delivered on compositionend.
const SENTINEL = "​";
const resetField = () => {
  kbd.value = SENTINEL;
  kbd.setSelectionRange(1, 1);
};
kbd.addEventListener("focus", resetField);
const clean = (t: string) => t.replace(/[\u0000-\u001f\u007f\u200b]/g, "");

/** Returns true if the input type was handled. */
function handleInput(inputType: string, data: string): boolean {
  switch (inputType) {
    case "insertText":
    case "insertReplacementText":
    case "insertFromPaste":
      typeText(clean(data));
      return true;
    case "insertLineBreak":
    case "insertParagraph":
      sendKey("return");
      return true;
    case "deleteContentBackward":
      sendKey("delete");
      return true;
    case "deleteWordBackward":
      sendKey("delete", ["alt"]);
      return true;
    case "deleteContentForward":
      sendKey("forwardDelete");
      return true;
  }
  return false;
}

// Primary path: cancelable beforeinput. We cancel it so the field stays at the
// sentinel and no `input` event follows.
kbd.addEventListener("beforeinput", (e) => {
  if (e.isComposing || !e.cancelable) return;
  handleInput(e.inputType, e.data ?? e.dataTransfer?.getData("text/plain") ?? "");
  e.preventDefault();
});
// Fallback path: the edit already happened (non-cancelable beforeinput).
kbd.addEventListener("input", (e) => {
  const ie = e as InputEvent;
  if (ie.isComposing) return;
  const landed = clean(kbd.value);
  if (ie.inputType.startsWith("insert")) handleInput(ie.inputType, landed || (ie.data ?? ""));
  else handleInput(ie.inputType, "");
  resetField();
});
kbd.addEventListener("compositionend", (e) => {
  typeText(clean(e.data));
  resetField();
});
// Hardware keyboards (iPad/desktop testing): map named keys.
kbd.addEventListener("keydown", (e) => {
  const named: Record<string, KeyName> = {
    Escape: "escape", Tab: "tab", ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down",
    Home: "home", End: "end", PageUp: "pageUp", PageDown: "pageDown",
  };
  const k = named[e.key];
  if (k) {
    e.preventDefault();
    sendKey(k);
  }
});
