// What the page is made of: elements, icons, colours, times and log text.
"use strict";

globalThis.aspireUi = (() => {
const ICONS = globalThis.aspireIcons;
const SVG = "http://www.w3.org/2000/svg";

/** Text always goes in as text: logs and names are not ours. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "style") for (const [k, v] of Object.entries(value)) node.style.setProperty(k, v);
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return node;
}

function shape(tag, attributes, ...children) {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

function icon(name, size) {
  const [box, d] = ICONS[name];
  return shape("svg", { viewBox: `0 0 ${box} ${box}`, width: size || box, height: size || box, "aria-hidden": "true" }, shape("path", { d }));
}
const forever = () =>
  el("span", { class: "forever", title: "Keeps running when the AppHost stops" },
    shape("svg", { viewBox: "0 0 16 10", width: 16, height: 10 }, shape("path", { d: "M8 5C6.8 3.3 5.9 2.4 4.7 2.4a2.6 2.6 0 0 0 0 5.2C5.9 7.6 6.8 6.7 8 5s2.1-2.6 3.3-2.6a2.6 2.6 0 0 1 0 5.2C10.1 7.6 9.2 6.7 8 5z" })));

/** Rebuilds `host` only when `key` changed; keeps the focus and the scroll position. */
function draw(host, key, build) {
  const text = JSON.stringify(key);
  if (host.drawn === text) return false;
  host.drawn = text;
  const focused = host.contains(document.activeElement) ? document.activeElement.dataset.id : null;
  const top = host.scrollTop;
  host.replaceChildren(...[build()].flat(Infinity).filter(Boolean));
  host.scrollTop = top;
  if (focused) host.querySelector(`[data-id="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  return true;
}

// ------------------------------------------------------------------- words

const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
const words = (s) => s.replace(/([a-z])([A-Z])/g, (_, a, b) => `${a} ${b.toLowerCase()}`);
const ms = (n) => (n == null ? "" : n >= 60000 ? `${(n / 60000).toFixed(1)} min` : n >= 1000 ? `${(n / 1000).toFixed(2)} s` : `${+Number(n).toFixed(n < 10 ? 2 : 0)} ms`);
function ago(iso) {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (Number.isNaN(s)) return "";
  if (s < 60) return "just now";
  return s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`;
}
const valid = (iso) => iso && !Number.isNaN(Date.parse(iso));
const clock = (iso) => (valid(iso) ? new Date(iso).toLocaleTimeString() : "");
const moment = (iso) => {
  if (!valid(iso)) return "";
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString() : `${d.toLocaleDateString()} ${d.toLocaleTimeString()}`;
};
const precise = (iso) => (valid(iso) ? new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit", fractionalSecondDigits: 3 }) : "");
/** `09:42:04.305`, today, as the time of this locale. */
const precisely = (time) => precise(`${new Date().toLocaleDateString("sv")}T${time}`);

// ------------------------------------------------------------------ status

const DOING = { start: "Starting", stop: "Stopping", restart: "Restarting", rebuild: "Rebuilding" };
/** One of good, done, busy, warn, bad, off; and what to call it. */
function status(r) {
  if (r.pending) return { tone: "busy", text: DOING[r.pending] };
  const s = r.state || "Unknown";
  if (r.style === "error" || /fail|unhealthy|missing/i.test(s)) return { tone: "bad", text: words(s) };
  if (s === "Running") {
    if (r.health === "Unhealthy") return { tone: "bad", text: "Unhealthy" };
    return r.health && r.health !== "Healthy" ? { tone: "warn", text: words(r.health) } : { tone: "good", text: "Running" };
  }
  if (s === "Finished") return r.exit ? { tone: "bad", text: `Exited with code ${r.exit}` } : { tone: "done", text: "Finished" };
  if (/^(Exited|Stopped|NotStarted|Not started)$/.test(s)) return r.exit ? { tone: "bad", text: `Exited with code ${r.exit}` } : { tone: "off", text: words(s) };
  if (/wait|start|stopp|building|creating/i.test(s)) return { tone: "busy", text: words(s) };
  return { tone: r.style === "warning" ? "warn" : "off", text: words(s) };
}
const TONE_ICON = { good: "ok", done: "ok", busy: "busy", warn: "warning", bad: "error", off: "circle" };
const TONE_COLOR = { good: "var(--good)", done: "var(--idle)", busy: "var(--warn)", warn: "var(--warn)", bad: "var(--bad)", off: "var(--idle)" };

function glyph(r) {
  if (r.group === "parameter") return "keyFill";
  if (r.group === "project") return "cs";
  const text = `${r.type} ${r.props.image || ""} ${r.label}`;
  if (r.group === "executable") return /vite|node|npm|yarn|bun|deno|javascript/i.test(`${text} ${r.props.executable || ""}`) ? "js" : "app";
  if (/server/i.test(r.type) && /sql|postgres|mongo/i.test(r.type)) return "databases";
  if (/postgres|redis|valkey|garnet|sql|mongo|database|cosmos|elastic/i.test(text)) return "database";
  if (/mail|smtp/i.test(text)) return "mail";
  return /storage|azurite|minio|s3|rustfs|files/i.test(text) ? "storage" : "box";
}

const severityTone = (s) => ({ Error: "bad", Critical: "bad", Fatal: "bad", Warning: "warn" })[s] || "";

// --------------------------------------------------------------- log text

/** `[{ text, cls }]` of a line with terminal colours. */
function ansi(text) {
  const out = [];
  let cls = [];
  let at = 0;
  // Colours; other escapes (cursor moves, hyperlinks) are left out.
  const escapes = /\x1b\[([\d;]*)m|\x1b\[[\d;?]*[A-Za-ln-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
  for (const m of text.matchAll(escapes)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index), cls: cls.join(" ") });
    at = m.index + m[0].length;
    if (m[1] === undefined) continue;
    const codes = m[1].split(";").map(Number);
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i];
      if (c === 0) cls = [];
      else if (c === 1) cls.push("bold");
      else if (c === 2) cls.push("dim-text");
      else if (c === 22) cls = cls.filter((x) => x !== "bold" && x !== "dim-text");
      else if (c === 38 || c === 48) i += codes[i + 1] === 5 ? 2 : 4;
      else if ((c >= 30 && c <= 37) || (c >= 90 && c <= 97)) cls = [...cls.filter((x) => !/^a\d$/.test(x)), `a${c === 90 ? 0 : c % 10}`];
      else if (c === 39) cls = cls.filter((x) => !/^a\d$/.test(x));
    }
  }
  if (at < text.length) out.push({ text: text.slice(at), cls: cls.join(" ") });
  return out;
}
const plain = (text) => (text.includes("\x1b") ? ansi(text).map((p) => p.text).join("") : text);

/** Appends `text`, with web addresses as links and what matches `needle` marked. */
function rich(parent, text, needle, open) {
  const add = (to, t) => {
    if (!needle) return to.append(t);
    let rest = t;
    for (let i; (i = rest.toLowerCase().indexOf(needle)) >= 0; rest = rest.slice(i + needle.length)) to.append(rest.slice(0, i), el("mark", {}, rest.slice(i, i + needle.length)));
    to.append(rest);
  };
  let at = 0;
  for (const m of text.matchAll(/https?:\/\/[^\s"'<>`)\]]+/g)) {
    const url = m[0].replace(/[.,;:]+$/, "");
    const go = (e) => (e.stopPropagation(), open(url));
    add(parent, text.slice(at, m.index));
    const link = el("a", { role: "link", tabindex: "0", title: "Open in browser", onclick: go, onkeydown: (e) => e.key === "Enter" && go(e) });
    add(link, url);
    parent.append(link);
    at = m.index + url.length;
  }
  add(parent, text.slice(at));
  return parent;
}

// ------------------------------------------------------------------ popups

/** Says `lines` beside the pointer, or beside a focused `target`. */
function tip(target, title, lines) {
  const box = document.getElementById("tip");
  const show = (x, y) => {
    box.replaceChildren(el("b", {}, title), ...lines.filter(Boolean).map((l) => el("span", {}, l)));
    box.hidden = false;
    const b = box.getBoundingClientRect();
    box.style.left = `${Math.max(8, Math.min(x + 14, innerWidth - b.width - 8))}px`;
    box.style.top = `${y + 18 + b.height > innerHeight ? Math.max(8, y - b.height - 10) : y + 18}px`;
  };
  const hide = () => (box.hidden = true);
  target.addEventListener("pointermove", (e) => show(e.clientX, e.clientY));
  target.addEventListener("pointerleave", hide);
  target.addEventListener("blur", hide);
  target.addEventListener("focus", () => {
    const b = target.getBoundingClientRect();
    if (target.matches(":focus-visible")) show(b.left + b.width / 3, b.top);
  });
  return target;
}

/** `items`: `{ icon, text, run, off }`, or null for a line between. */
function menu(anchor, items) {
  const box = document.getElementById("menu");
  const close = (back) => {
    box.hidden = true;
    removeEventListener("pointerdown", outside, true);
    removeEventListener("blur", close);
    if (back === true) anchor.focus();
  };
  const outside = (e) => box.contains(e.target) || close();
  box.replaceChildren(
    ...items.map((i) => (i ? el("button", { role: "menuitem", disabled: i.off, onclick: () => (close(true), i.run()) }, icon(i.icon, 16), i.text) : el("hr"))),
  );
  box.onkeydown = (e) => {
    const all = [...box.querySelectorAll("button:not(:disabled)")];
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) all[(all.indexOf(document.activeElement) + step + all.length) % all.length]?.focus();
    else if (e.key === "Escape" || e.key === "Tab") close(true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  box.hidden = false;
  const [a, b] = [anchor.getBoundingClientRect(), box.getBoundingClientRect()];
  box.style.left = `${Math.max(8, Math.min(a.right - b.width, innerWidth - b.width - 8))}px`;
  box.style.top = `${a.bottom + 4 + b.height > innerHeight ? Math.max(8, a.top - b.height - 4) : a.bottom + 4}px`;
  box.querySelector("button:not(:disabled)")?.focus();
  addEventListener("pointerdown", outside, true);
  addEventListener("blur", close);
}

return { el, shape, icon, forever, draw, plural, ms, ago, clock, moment, precise, precisely, status, TONE_ICON, TONE_COLOR, glyph, severityTone, ansi, plain, rich, tip, menu };
})();
