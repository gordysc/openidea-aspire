// The page: a top bar, the resources, and what is known about the selected one.
"use strict";

(() => {
const { dependencies, layout } = globalThis.aspireLayout;
const { traces: toTraces, tree, activity, timeKey } = globalThis.aspireTelemetry;
const { el, shape, icon, forever, draw, plural, ms, ago, clock, moment, precise, precisely, status, TONE_ICON, TONE_COLOR, glyph, severityTone, ansi, plain, rich, tip, menu } = globalThis.aspireUi;

const ide = window.openidea;
const $ = (id) => document.getElementById(id);
const send = (op, more) => ide.postMessage(JSON.stringify({ op, ...more }));
const open = (url) => send("open", { url });
const inTab = new URLSearchParams(location.search).get("openidea") === "web-tab";

const MAX_LINES = 4000;
const MAX_SPANS = 8000;
const PAGES = { overview: "Overview", console: "Console logs", structured: "Structured logs", traces: "Traces" };
const COMMANDS = { start: ["play", "Start"], stop: ["stop", "Stop"], restart: ["restart", "Restart"], rebuild: ["rebuild", "Rebuild"] };
const LEVELS = ["Trace", "Debug", "Information", "Warning", "Error", "Critical"];

let state = { phase: "looking", resources: [] };
/** Resources are kept by label: their names change with each run of the AppHost. */
let ui = { page: "overview", selected: null, trace: null, pane: 300, collapsed: false, graph: false, closed: {}, level: "" };
let live = false; // the plugin serves this page
let elsewhere = false;
let visible = true;
let search = "";
let filter = "";
let paused = false;

const logs = { name: null, lines: [], count: 0, error: null, asked: 0 };
const LOADING_MS = 4000;
/** Instead of lines. The CLI never says that there are none, so that takes a moment to conclude. */
const noLines = () => logs.error || (Date.now() - logs.asked < LOADING_MS ? "Loading…" : "Nothing printed yet.");
let structured = [];
let times = new Map();
let untimed = [];
let spans = [];
let traces = [];

// --------------------------------------------------------------- resources

const all = () => state.resources;
const byName = (name) => all().find((r) => r.name === name);
const byLabel = (label) => all().find((r) => r.label === label);
const selected = () => (ui.selected === null ? null : byLabel(ui.selected)) || null;
const isParam = (r) => r.group === "parameter";
const apps = () => all().filter((r) => !isParam(r)).sort((a, b) => a.label.localeCompare(b.label));
const params = () => all().filter(isParam).sort((a, b) => a.label.localeCompare(b.label));
const hasConsole = (r) => ["project", "executable", "container"].includes(r.group);
const tint = (label) => {
  const i = apps().findIndex((r) => r.label === label);
  return `var(--c${(i < 0 ? [...label].reduce((h, c) => h + c.charCodeAt(0), 0) : i) % 10})`;
};
const errorsOf = (r) => structured.filter((l) => l.resource === r.label && severityTone(l.severity) === "bad").length;
const webUrls = (r) => r.urls.filter((u) => u.web && !u.internal);
const persistent = (r) => r.props.lifetime === "Persistent";
const since = (r) => {
  const s = status(r);
  if (s.tone === "good" || s.tone === "warn") return r.started ? `Started ${ago(r.started)}` : "";
  return (s.tone === "done" || s.tone === "off" || s.tone === "bad") && r.stopped ? `Stopped ${ago(r.stopped)}` : "";
};
const tile = (r, named) => el("span", { class: `tile ${named ? "named" : ""}`, style: { "--tint": isParam(r) ? "var(--param)" : tint(r.label) } }, icon(glyph(r), 20), persistent(r) && forever());
const dot = (tone) => el("span", { class: `dot ${tone}` });
const run = (r, command) => send("run", { name: r.name, command });
const doable = (r, command) => !r.pending && r.can.includes(command);

function moreMenu(anchor, r) {
  const items = ["start", "stop", "restart", "rebuild"].filter((c) => doable(r, c)).map((c) => ({ icon: COMMANDS[c][0], text: COMMANDS[c][1], run: () => run(r, c) }));
  const urls = webUrls(r).map((u) => ({ icon: "open", text: `Open ${u.label}`, run: () => open(u.url) }));
  const views = isParam(r) ? [] : [
    { icon: "console", text: "Console logs", off: !hasConsole(r), run: () => go({ page: "console", selected: r.label }) },
    { icon: "structured", text: "Structured logs", run: () => go({ page: "structured", selected: r.label }) },
    { icon: "traces", text: "Traces", run: () => go({ page: "traces", selected: r.label, trace: null }) },
  ];
  menu(anchor, [items, urls, views].filter((g) => g.length).flatMap((g, i) => (i ? [null, ...g] : g)));
}

// -------------------------------------------------------------- navigation

function go(change) {
  if ("page" in change && change.page !== ui.page) filter = "";
  const before = `${ui.page} ${ui.selected} ${ui.trace}`;
  Object.assign(ui, change);
  if (before !== `${ui.page} ${ui.selected} ${ui.trace}`) paused = false;
  send("ui", { state: ui });
  render();
}

function walk(e) {
  const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (!step) return;
  const tabs = [...e.currentTarget.querySelectorAll("[role=tab]")];
  const next = tabs[(tabs.indexOf(document.activeElement) + step + tabs.length) % tabs.length];
  next.click();
  $("top").querySelector("[aria-selected=true]")?.focus();
}

function renderTop() {
  const ready = state.phase === "ready" && !elsewhere;
  draw($("top"), [state.host, ready && ui.page, state.dashboard], () => [
    el("div", { class: "brand" }, el("img", { src: "./logo.svg", alt: "" }), el("b", {}, "Aspire"), state.host && el("span", { class: "cut" }, state.host.replace(/\.AppHost$/, ""))),
    el("div", { class: "nav", role: "tablist", "aria-label": "Pages", onkeydown: walk }, ready && [
      Object.entries(PAGES).map(([page, title]) => {
        const on = page === ui.page;
        return el("button", { role: "tab", "data-id": page, title, "aria-selected": String(on), tabindex: on ? "0" : "-1", onclick: () => go({ page, trace: null }) }, icon(page, 16), el("span", {}, title));
      }),
      state.dashboard && el("button", { "data-id": "metrics", title: "Metrics are only in the browser dashboard", onclick: () => send("dashboard") }, icon("metrics", 16), el("span", {}, "Metrics"), icon("open", 10)),
    ]),
    !inTab && el("button", { class: "round", "data-id": "tab", title: "Open in an editor tab", "aria-label": "Open in an editor tab", onclick: () => send("tab") }, icon("tab", 16)),
    state.dashboard && el("button", { class: "round", "data-id": "web", title: "Open the dashboard in the browser", "aria-label": "Open the dashboard in the browser", onclick: () => send("dashboard") }, icon("globe", 16)),
  ]);
}

// ----------------------------------------------------------------- sidebar

function rows() {
  const list = apps();
  const parentOf = (r) => r.parents.map(byName).find((p) => p && p !== r && !isParam(p));
  const out = [];
  const add = (r, depth) => {
    out.push({ r, depth });
    if (depth < 4) list.filter((c) => parentOf(c) === r).forEach((c) => add(c, depth + 1));
  };
  list.filter((r) => !parentOf(r)).forEach((r) => add(r, 0));
  return out;
}

function row(r, depth) {
  const s = status(r);
  const on = r.label === ui.selected;
  const errors = errorsOf(r);
  const url = webUrls(r)[0];
  const useless = (ui.page !== "overview" && isParam(r)) || (ui.page === "console" && !hasConsole(r));
  const toggle = r.can.includes("start") && !r.can.includes("stop") ? "start" : "stop";
  const quiet = isParam(r) && s.tone === "good"; // "Running" says nothing about a value
  return el("div", { class: `row ${quiet ? "slim" : ""} ${on ? "selected" : ""} ${depth ? "child" : ""} ${useless && !on ? "dim" : ""}`, style: { "--depth": depth, ...(isParam(r) ? { "--accent": "var(--param)" } : {}) } },
    el("button", { class: "row-link", "data-id": `row:${r.label}`, "aria-current": on ? "true" : null, onclick: () => go({ selected: r.label, trace: null }) },
      tile(r),
      el("span", { class: "row-text" },
        el("span", { class: "row-name cut" }, r.label),
        quiet ? null : el("span", { class: "row-sub" }, dot(s.tone), s.text, errors ? el("span", { class: "problem" }, plural(errors, "error")) : el("span", { class: "row-since" }, since(r))))),
    !isParam(r) && el("div", { class: "row-actions" },
      url && el("button", { class: "act", "data-id": `open:${r.label}`, title: `Open ${url.url}`, "aria-label": `Open ${r.label}`, onclick: () => open(url.url) }, icon("open")),
      hasConsole(r) && el("button", { class: "act plain", "data-id": `toggle:${r.label}`, title: `${COMMANDS[toggle][1]} ${r.label}`, "aria-label": `${COMMANDS[toggle][1]} ${r.label}`, disabled: !doable(r, toggle), onclick: () => run(r, toggle) }, icon(COMMANDS[toggle][0])),
      el("button", { class: "act plain", "data-id": `more:${r.label}`, title: `Actions for ${r.label}`, "aria-label": `Actions for ${r.label}`, "aria-haspopup": "menu", onclick: (e) => moreMenu(e.currentTarget, r) }, icon("more"))));
}

function renderList() {
  const found = (r) => `${r.label} ${r.type} ${status(r).text}`.toLowerCase().includes(search);
  const [tops, keys] = [rows(), params()];
  const facts = (r) => [r.label, r.name, status(r), since(r), r.can, r.urls, r.props.lifetime, errorsOf(r)];
  draw($("list"), [ui.page, ui.selected, ui.closed, search, tops.map(({ r, depth }) => [depth, facts(r)]), keys.map(facts)], () => {
    const section = (id, title, items) => {
      const shown = items.filter((i) => found(i.r));
      const closed = ui.closed[id] && !search;
      if (!shown.length) return null;
      return [
        el("button", { class: "section", "data-id": `section:${id}`, "aria-expanded": String(!closed), onclick: () => go({ closed: { ...ui.closed, [id]: !ui.closed[id] } }) }, title, el("span", { class: "count" }, String(shown.length)), icon("chevron")),
        closed ? null : shown.map((i) => row(i.r, search ? 0 : i.depth)),
      ];
    };
    const on = ui.selected === null;
    const lists = [section("resources", "Resources", tops), section("params", "Parameters", keys.map((r) => ({ r, depth: 0 })))];
    return [
      search ? null : el("div", { class: `row all ${on ? "selected" : ""}` },
        el("button", { class: "row-link", "data-id": "row:", "aria-current": on ? "true" : null, onclick: () => go({ selected: null, trace: null }) },
          el("span", { class: "tile" }, icon("all")), el("span", { class: "row-text" }, el("span", { class: "row-name cut" }, "All resources")), counts())),
      lists,
      lists.some(Boolean) ? null : el("p", { class: "hint" }, `No resource matches “${search}”.`),
    ];
  });
}
const counts = () => el("span", { class: "row-counts" },
  el("span", { title: plural(apps().length, "resource") }, icon("apps"), String(apps().length)),
  el("span", { title: plural(params().length, "parameter") }, icon("key"), String(params().length)));

/** Arrow keys walk the list. */
$("list").addEventListener("keydown", (e) => {
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (!step) return;
  e.preventDefault();
  const links = [...$("list").querySelectorAll(".row-link, .section")];
  const at = links.indexOf(document.activeElement.closest(".row")?.querySelector(".row-link") || document.activeElement);
  links[Math.max(0, Math.min(links.length - 1, at + step))]?.focus();
});

// -------------------------------------------------------------------- head

function renderHead() {
  const r = selected();
  const trace = ui.page === "traces" && ui.trace && traces.find((t) => t.id === ui.trace);
  const lines = (ui.page === "console" && (!r || hasConsole(r))) || ui.page === "structured";
  const key = [ui.page, r && [r.label, glyph(r), persistent(r)], ui.collapsed, ui.graph, lines && [paused, ui.level], trace && trace.id];
  draw($("head"), key, () => [
    el("button", { class: "box", "data-id": "collapse", title: ui.collapsed ? "Show the resource list" : "Hide the resource list", "aria-label": ui.collapsed ? "Show the resource list" : "Hide the resource list", onclick: () => go({ collapsed: !ui.collapsed }) }, icon(ui.collapsed ? "expand" : "collapse")),
    trace ? el("button", { class: "box", "data-id": "back", title: "Back to all traces", "aria-label": "Back to all traces", onclick: () => go({ trace: null }) }, icon("back"))
      : r ? tile(r, true) : el("span", { class: "tile", style: { background: "none", color: "var(--fg)" } }, icon("all")),
    el("h1", { class: "cut" }, trace ? [trace.title, el("span", { class: "short mono" }, trace.id.slice(0, 7))] : r ? r.label : "All resources"),
    lines && [
      el("button", { class: `box ${paused ? "on" : ""}`, "data-id": "pause", title: paused ? "Resume" : "Pause", "aria-label": paused ? "Resume" : "Pause", "aria-pressed": String(paused), onclick: () => ((paused = !paused), render()) }, icon(paused ? "play" : "pause")),
      el("button", { class: "box", "data-id": "clear", title: "Clear this list", "aria-label": "Clear this list", onclick: clear }, icon("trash")),
    ],
    (lines || (ui.page === "traces" && !trace)) && el("label", { class: "field" }, icon("search"), el("input", { type: "search", "data-id": "filter", placeholder: "Filter…", "aria-label": "Filter", value: filter, oninput: (e) => ((filter = e.target.value.toLowerCase()), renderBody(true), renderFoot()) })),
    ui.page === "structured" && el("select", { "data-id": "level", "aria-label": "Lowest level shown", onchange: (e) => go({ level: e.target.value }) },
      [["", "All levels"], ...LEVELS.map((l) => [l, l])].map(([value, text]) => el("option", { value, selected: value === ui.level }, text))),
    ui.page === "overview" && !r && el("div", { class: "toggle", role: "group", "aria-label": "Show as" },
      [[false, "chart", "Activity"], [true, "graph", "Graph"]].map(([graph, name, title]) => el("button", { "data-id": name, title, "aria-label": title, "aria-pressed": String(ui.graph === graph), onclick: () => go({ graph }) }, icon(name)))),
  ]);
}

function clear() {
  if (ui.page === "console") logs.lines = [];
  else {
    const gone = new Set(structuredShown(false));
    structured = structured.filter((l) => !gone.has(l));
  }
  render();
}

// -------------------------------------------------------------------- body

let bodyOf = "";
function renderBody(fresh) {
  const r = selected();
  const body = $("body");
  const which = JSON.stringify([ui.page, ui.selected, ui.trace, ui.graph, ui.level]);
  if (which !== bodyOf) {
    bodyOf = which;
    body.replaceChildren();
    body.drawn = null;
    last = null;
    fresh = true;
  }
  follow(ui.page === "console" || ui.page === "overview" ? (r ? (hasConsole(r) ? r.name : null) : ui.page === "console" ? "*" : null) : null);
  if (ui.page === "console") return consolePage(body, r, fresh);
  if (ui.page === "structured") return structuredPage(body, r, fresh);
  if (ui.page === "traces") return ui.trace ? tracePage(body) : tracesPage(body, r);
  if (!r) return ui.graph ? graphPage(body) : homePage(body);
  return isParam(r) ? paramPage(body, r) : resourcePage(body, r);
}

const hint = (text) => el("p", { class: "hint" }, text);
const card = (name, title, end, ...children) => el("section", { class: "card" }, el("header", {}, el("span", { class: "card-icon" }, icon(name, 16)), el("h2", {}, title), end), ...children);
const count = (n) => el("span", { class: "count" }, String(n));
/** Replaces the body's only scrolling pane, when `key` changed. */
function pane(body, key, build, cls = "pad") {
  if (!body.firstChild?.matches?.(".scroll.drawn")) body.replaceChildren(el("div", { class: `scroll drawn ${cls}` }));
  draw(body.firstChild, key, build);
}

// All resources

function homePage(body) {
  const list = apps().map((r) => ({ r, ...status(r) }));
  const bad = list.filter((s) => s.tone === "bad" || s.tone === "warn");
  const busy = list.filter((s) => s.tone === "busy");
  const groups = new Map();
  for (const s of list) groups.set(s.text, { tone: s.tone, n: (groups.get(s.text)?.n || 0) + 1 });
  const order = ["good", "busy", "warn", "bad", "done", "off"];
  const legend = [...groups].sort((a, b) => order.indexOf(a[1].tone) - order.indexOf(b[1].tone));
  const started = list.filter((s) => !persistent(s.r) && s.r.started && !s.r.parents.length).map((s) => s.r.started).sort()[0];
  const missing = params().filter((p) => status(p).tone !== "good");
  const culprits = bad.length ? bad.map((s) => s.r) : missing;
  const tone = culprits.length ? "bad" : busy.length ? "busy" : "good";
  const headline = bad.length === 1 ? `${bad[0].r.label} needs attention` : bad.length ? `${bad.length} resources need attention` : missing.length === 1 ? `${missing[0].label} needs a value` : missing.length ? `${missing.length} parameters need a value` : busy.length ? `${plural(busy.length, "resource")} on the way` : "No resources need attention";
  const errors = structured.filter((l) => severityTone(l.severity) === "bad").slice(-5).reverse();
  const failed = traces.filter((t) => t.error).slice(0, 5);
  const now = Date.now();
  const act = activity(spans, now);
  pane(body, [headline, tone, culprits.map((r) => r.label), legend, started, errors.map((l) => [l.n, l.time]), failed.map((t) => t.id), structured.length, traces.length, act && [Math.floor(now / 5000), act.total]], () => [
    el("section", { class: "card hero", style: { "--state": TONE_COLOR[tone] } },
      el("div", { class: "hero-main" }, el("span", { class: "hero-icon" }, icon(TONE_ICON[tone], 24)), el("div", { class: "hero-text" },
        el("h1", {}, culprits.length === 1 ? el("button", { "data-id": "culprit", title: `Show ${culprits[0].label}`, onclick: () => go({ selected: culprits[0].label }) }, headline) : headline),
        culprits.length > 1
          ? el("p", {}, culprits.slice(0, 4).map((r) => el("button", { class: "link", "data-id": `culprit:${r.label}`, onclick: () => go({ selected: r.label }) }, r.label)), culprits.length > 4 && el("span", { class: "muted" }, `and ${culprits.length - 4} more`))
          : started && el("p", { class: "muted" }, `Started ${moment(started)}`))),
      el("div", { class: "bar", "aria-hidden": "true" }, legend.map(([, g]) => el("i", { style: { flex: g.n, background: TONE_COLOR[g.tone] } }))),
      el("div", { class: "legend" }, legend.map(([text, g]) => el("span", {}, dot(g.tone), el("b", {}, String(g.n)), text)))),
    el("section", { class: "card activity" },
      el("header", {}, dot(act ? "good" : ""), el("h2", {}, "Live activity"), el("span", { class: "muted" }, "Incoming requests, last 15 min"),
        el("span", { class: "end" },
          el("button", { onclick: () => go({ page: "structured" }) }, el("b", {}, String(structured.length)), structured.length === 1 ? " log" : " logs"),
          el("button", { onclick: () => go({ page: "traces" }) }, el("b", {}, String(traces.length)), traces.length === 1 ? " trace" : " traces"))),
      el("div", { class: "activity-body" },
        el("div", { class: "stats" },
          el("div", {}, el("b", {}, String(act ? act.perMinute : 0)), el("span", {}, "requests in the last minute")),
          el("div", {}, el("b", { class: act?.errorRate ? "t-bad" : null }, act ? `${+(act.errorRate * 100).toFixed(1)}%` : "–"), el("span", {}, "error rate")),
          el("div", {}, el("b", {}, act ? ms(act.p95) : "–"), el("span", {}, "p95 latency"))),
        chart(act))),
    el("div", { class: "grid" },
      el("section", { class: "card" }, el("header", {}, el("span", { class: "t-bad" }, icon("errorLine")), el("h2", {}, "Recent errors"), el("button", { class: "end link", "data-id": "all-errors", onclick: () => go({ page: "structured", level: "Error" }) }, "View all")),
        errors.length ? errors.map((l) => el("button", { class: "mini", "data-id": `error:${l.n}`, style: { "--tint": tint(l.resource) }, onclick: () => go({ page: "structured", selected: byLabel(l.resource) ? l.resource : null, level: "Error" }) }, el("span", { class: "who-cell" }, l.resource), el("span", { class: "cut" }, l.text), el("time", {}, l.time && precisely(l.time)))) : el("p", { class: "fine" }, el("span", { class: "t-good" }, icon("okLine")), "No errors logged")),
      el("section", { class: "card" }, el("header", {}, el("span", { class: "t-bad" }, icon("traces", 16)), el("h2", {}, "Recent failed traces"), el("button", { class: "end link", "data-id": "all-traces", onclick: () => go({ page: "traces" }) }, "View all")),
        failed.length ? failed.map((t) => el("button", { class: "mini", "data-id": `trace:${t.id}`, style: { "--tint": tint(t.services[0][0]) }, onclick: () => go({ page: "traces", trace: t.id }) }, el("span", { class: "who-cell" }, t.services[0][0]), el("span", { class: "cut" }, t.title), el("time", {}, clock(t.time)))) : el("p", { class: "fine" }, el("span", { class: "t-good" }, icon("okLine")), "No failed traces"))),
  ]);
}

function chart(act) {
  const [W, H] = [900, 150];
  const marks = [shape("line", { x1: 0, x2: W, y1: 1, y2: 1 }), shape("line", { x1: 0, x2: W, y1: H / 2, y2: H / 2 }), shape("line", { x1: 0, x2: W, y1: H, y2: H, class: "base" })];
  if (act) {
    const step = W / act.bars.length;
    act.bars.forEach((b, i) => {
      if (!b.ok && !b.failed) return;
      const [ok, failed] = [(b.ok / act.max) * (H - 6), (b.failed / act.max) * (H - 6)];
      const bar = (cls, y, height) => height > 0 && shape("rect", { class: cls, x: i * step + 2, y, width: step - 4, height, rx: 2 });
      const g = shape("g", {}, ...[shape("rect", { class: "hit", x: i * step, y: 0, width: step, height: H }), bar("ok", H - ok, ok), bar("failed", H - ok - failed - (ok && failed ? 2 : 0), failed)].filter(Boolean));
      marks.push(tip(g, plural(b.ok + b.failed, "request"), [b.failed && `${b.failed} failed`, `${clock(new Date(b.from).toISOString())} to ${clock(new Date(b.to).toISOString())}`]));
    });
  }
  const label = act ? `${plural(act.total, "request")} in the last 15 minutes, at most ${act.max} in 20 seconds` : "No requests";
  return el("div", { class: "chart" },
    shape("svg", { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none", role: "img", "aria-label": label }, ...marks),
    act ? el("span", { class: "max" }, String(act.max)) : el("div", { class: "none" }, "Waiting for requests. Interact with your app to see live traffic."),
    el("div", { class: "axis" }, el("span", {}, "15 min ago"), el("span", {}, "now")));
}

/** Resources as boxes, what starts first on the left; a line means "depends on". */
function graph(resources, width, center) {
  const probe = layout(resources, { pitch: 100, nodeWidth: 80 });
  const gutter = probe.columns > 4 ? 30 : 44;
  const nodeWidth = Math.floor(Math.max(138, Math.min(190, (width + gutter) / probe.columns - gutter)));
  const plan = layout(resources, { pitch: nodeWidth + gutter, nodeWidth });
  const wires = plan.edges.map((e) => {
    const tone = status(byName(e.from)).tone;
    const near = center && (e.from === center.name || e.to === center.name);
    return shape("path", { class: `wire ${tone === "bad" ? "broken" : tone === "good" || tone === "done" ? "" : "waiting"} ${near ? "near" : ""}`, d: e.d, "data-ends": `${e.from}\n${e.to}` });
  });
  const light = (name) => () => wires.forEach((w) => w.classList.toggle("near", name ? w.dataset.ends.split("\n").includes(name) : !!center && w.dataset.ends.split("\n").includes(center.name)));
  return el("div", { class: "canvas", style: { width: `${plan.width}px`, height: `${plan.height}px` } },
    shape("svg", { "aria-hidden": "true" }, ...wires),
    plan.nodes.sort((a, b) => a.column - b.column || a.y - b.y).map((n) => {
      const r = byName(n.name);
      const s = status(r);
      return el("button", { class: `node ${r === center ? "center" : ""}`, "data-id": `node:${n.name}`, title: r.label, style: { left: `${n.x}px`, top: `${n.y - 22}px`, width: `${nodeWidth}px` }, onclick: () => go({ selected: r.label }), onpointerenter: light(n.name), onpointerleave: light(null), onfocus: light(n.name), onblur: light(null) },
        tile(r), el("span", { class: "row-text" }, el("span", { class: "row-name cut" }, r.label), el("span", { class: "row-sub" }, dot(s.tone), el("span", { class: "cut" }, s.text))));
    }));
}
const graphKey = (list) => list.map((r) => [r.name, status(r), r.waits, r.uses, r.parents]);

function graphPage(body) {
  const list = apps();
  const width = body.clientWidth - 48;
  pane(body, ["graph", width, graphKey(list)], () => graph(list, width), "pad graph");
}

// One resource

function resourcePage(body, r) {
  const list = apps();
  const deps = dependencies(list);
  const before = deps.get(r.name) || [];
  const after = list.filter((x) => (deps.get(x.name) || []).includes(r.name)).map((x) => x.name);
  // Only its own lines: what the neighbours share among themselves is in the full graph.
  const related = [...before.map((n) => ({ ...byName(n), parents: [], waits: [], uses: [] })), { ...r, parents: before, waits: [], uses: [] }, ...after.map((n) => ({ ...byName(n), parents: [r.name], waits: [], uses: [] }))];
  const s = status(r);
  const toggle = doable(r, "start") ? "start" : "stop";
  const lines = logs.name === r.name ? logs.lines.slice(-10) : [];
  const p = r.props;
  const source = p.image || p.project?.split("/").pop() || p.executable?.split("/").pop();
  const facts = [
    ["State", [el("span", { class: `t-${s.tone}` }, icon(TONE_ICON[s.tone])), s.text]],
    r.health && ["Health state", words(r.health)],
    ["Type", r.type],
    p.lifetime && ["Container lifetime", p.lifetime],
    r.started && ["Start time", `${new Date(r.started).toLocaleDateString()} ${clock(r.started)}`],
    r.stopped && s.tone !== "good" && ["Stop time", `${new Date(r.stopped).toLocaleDateString()} ${clock(r.stopped)}`],
    r.exit != null && ["Exit code", String(r.exit)],
    source && ["Source", el("span", { class: "mono cut", title: source }, source)],
  ].filter(Boolean);
  const needs = r.uses.map(byName).filter((x) => x && isParam(x)).map((x) => x.label);
  const properties = [["Container image", p.image], ["Container ID", p.containerId?.slice(0, 12)], ["Project", p.project], ["Launch profile", p.profile], ["Executable", p.executable], ["Working directory", p.folder], ["Process ID", p.pid && String(p.pid)], ["Parameters", needs.join(", ")]].filter(([, v]) => v);
  // With something on both sides the graph needs the whole width.
  const both = before.length > 0 && after.length > 0;
  const width = body.clientWidth > 700 && !both ? body.clientWidth / 2 - 60 : body.clientWidth - 70;
  const errors = structured.filter((l) => l.resource === r.label && severityTone(l.severity) === "bad").slice(-5).reverse();
  pane(body, [r, s, graphKey(list), lines.length ? lines.map((l) => l.n) : noLines(), width, errors.map((l) => [l.n, l.time])], () => el("div", { class: "grid" },
    card("info", "Status", el("span", { class: "end" },
      hasConsole(r) && el("button", { class: "box text", "data-id": "toggle", disabled: !doable(r, toggle), onclick: () => run(r, toggle) }, icon(COMMANDS[toggle][0]), COMMANDS[toggle][1]),
      el("button", { class: "box", "data-id": "more", title: "More actions", "aria-label": "More actions", "aria-haspopup": "menu", onclick: (e) => moreMenu(e.currentTarget, r) }, icon("more"))),
      el("dl", { class: "facts sel" }, facts.map(([name, v]) => [el("dt", {}, name), el("dd", {}, v)]))),
    card("link", "Endpoints", count(r.urls.length), r.urls.length
      ? el("dl", { class: "facts sel" }, r.urls.flatMap((u) => {
          const go = () => open(u.url);
          const named = u.web && u.label !== u.name;
          return [
            named && [el("dt", {}, u.name), el("dd", {}, el("button", { class: "link", "data-id": `named:${u.url}`, onclick: go }, u.label))],
            el("dt", {}, named ? "" : u.name),
            el("dd", {}, u.web ? el("button", { class: "link mono cut", "data-id": `url:${u.url}`, onclick: go }, u.url) : el("span", { class: "mono cut" }, u.url), u.internal && el("span", { class: "tag" }, "Internal")),
          ];
        }))
      : el("p", { class: "fine" }, "No endpoints")),
    errors.length ? wide(card("errorLine", "Recent errors", [count(errorsOf(r)), el("button", { class: "end link", "data-id": "errors", onclick: () => go({ page: "structured", level: "Error" }) }, "View all")],
      errors.map((l) => el("button", { class: "mini", "data-id": `error:${l.n}`, onclick: () => go({ page: "structured", level: "Error" }) }, el("span", { class: "cut" }, l.text), el("time", {}, l.time && precisely(l.time)))))) : null,
    hasConsole(r) && wide(card("console", "Console", el("span", { class: "end" }, el("button", { class: "act", "data-id": "console", title: "Open console logs", "aria-label": "Open console logs", onclick: () => go({ page: "console" }) }, icon("open"))),
      el("div", { class: "peek sel" }, lines.length ? lines.map((l) => el("div", { class: l.error ? "stderr" : null }, el("time", {}, clock(l.time)), plain(l.text))) : el("span", { class: "muted" }, noLines())))),
    (both ? wide : (x) => x)(card("branch", "Relationships", count(related.length - 1), related.length > 1 ? el("div", { class: "relations" }, graph(related, width, r)) : el("p", { class: "fine" }, "Nothing depends on it, and it depends on nothing."))),
    el("div", { class: both ? "wide" : null, style: { display: "grid", gap: "12px", "align-content": "start", "min-width": 0 } },
      r.checks.length ? card("pulse", "Health checks", count(r.checks.length), el("div", { class: "table sel" }, r.checks.map((c) => el("div", {}, el("span", { class: "value" }, c.name), el("span", { class: "value" }, words(c.status || "Not checked yet"), c.description && el("span", { class: "muted" }, `: ${c.description}`)))))) : null,
      card("list", "Properties", count(properties.length), properties.length ? el("div", { class: "table sel" }, properties.map(([name, v]) => el("div", {}, el("span", { class: "muted" }, name), el("span", { class: "value" }, v)))) : el("p", { class: "fine" }, "No properties")))));
}
const words = (s) => s.replace(/([a-z])([A-Z])/g, (_, a, b) => `${a} ${b.toLowerCase()}`);
const wide = (node) => (node.classList.add("wide"), node);

function paramPage(body, r) {
  const s = status(r);
  const users = apps().filter((x) => x.uses.includes(r.name));
  pane(body, [r.label, s, users.map((x) => x.label)], () => el("div", { class: "grid" },
    card("info", "Status", null, el("dl", { class: "facts" }, el("dt", {}, "State"), el("dd", {}, el("span", { class: `t-${s.tone}` }, icon(TONE_ICON[s.tone])), s.tone === "good" ? "Has a value" : s.text), el("dt", {}, "Type"), el("dd", {}, "Parameter"))),
    card("key", "Value", null, el("p", { class: "muted" }, "It can be a secret, so the plugin never reads it."), el("button", { class: "box text", "data-id": "dashboard", style: { "margin-top": "12px", "align-self": "start" }, onclick: () => send("dashboard") }, icon("globe", 16), "Open the browser dashboard")),
    wide(card("branch", "Used by", count(users.length), users.length ? el("div", { class: "legend" }, users.map((x) => el("button", { class: "link", "data-id": `user:${x.label}`, onclick: () => go({ selected: x.label }) }, x.label))) : el("p", { class: "fine" }, "No resource uses it.")))));
}

// Lines that keep coming: adds only what's new, and stays at the end unless the reader scrolled up.

let last = null;
let shownCount = 0;
function follower(body, items, make, fresh, empty, wrap) {
  let box = body.querySelector(".stream");
  let from = last ? items.lastIndexOf(last) + 1 : 0;
  if (fresh || !box || !from) {
    from = 0;
    shownCount = 0;
    box = wrap();
    box.classList.add("stream", "scroll");
    box.addEventListener("scroll", () => atEnd(box) && body.querySelector(".latest")?.remove());
    body.replaceChildren(box);
  }
  last = items.at(-1) ?? null;
  if (from === items.length && from) return;
  const stay = from === 0 || atEnd(box);
  const nodes = items.slice(from).map(make).filter(Boolean);
  shownCount += nodes.length;
  box.append(...nodes);
  box.querySelector(".hint")?.remove();
  if (!shownCount) box.append(hint(items.length && filter ? `Nothing matches “${filter}”.` : empty));
  if (stay) {
    const head = box.querySelector(".thead") ? 1 : 0;
    while (box.childNodes.length > MAX_LINES + head) (box.childNodes[head].remove(), shownCount--);
    box.scrollTop = box.scrollHeight;
  } else if (nodes.length && !body.querySelector(".latest")) body.append(el("button", { class: "latest", onclick: () => ((box.scrollTop = box.scrollHeight), body.querySelector(".latest")?.remove()) }, "Jump to latest"));
}
const atEnd = (box) => box.scrollHeight - box.scrollTop - box.clientHeight < 24;

function consolePage(body, r, fresh) {
  if (r && !hasConsole(r)) return body.replaceChildren(hint(`${r.label} has no console.`));
  if (paused && !fresh) return;
  const many = logs.name === "*";
  follower(body, logs.lines, (l) => {
    const bare = plain(l.text);
    if (filter && !`${bare} ${many ? l.resource : ""}`.toLowerCase().includes(filter)) return null;
    const line = el("span", { class: `line ${l.error ? "stderr" : ""}` }, many && el("span", { class: "who", style: { "--tint": tint(l.resource) } }, l.resource));
    if (bare === l.text) rich(line, bare, filter, open);
    else for (const p of ansi(l.text)) line.append(rich(el("span", { class: p.cls }), p.text, filter, open));
    return el("div", { title: clock(l.time) }, el("span", { class: "n" }, String(l.n)), line);
  }, fresh, noLines(), () => el("div", { class: "log sel", tabindex: "0" }));
}

function structuredShown(withFilter = true) {
  const r = selected();
  const least = LEVELS.indexOf(ui.level);
  return structured.filter((l) => (!r || l.resource === r.label) && (least < 0 || LEVELS.indexOf(l.severity) >= least) && (!withFilter || !filter || `${l.text} ${l.source || ""} ${l.exception || ""}`.toLowerCase().includes(filter)));
}

function structuredPage(body, r, fresh) {
  if (paused && !fresh) return;
  const linked = structured.some((l) => l.trace);
  follower(body, structuredShown(false), (l) => {
    if (filter && !`${l.text} ${l.source || ""} ${l.exception || ""}`.toLowerCase().includes(filter)) return null;
    const when = el("time", {}, l.time ? precisely(l.time) : "");
    l.cells = [...(l.cells || []).filter((c) => c.isConnected), when];
    const toggle = (e) => {
      if (e.target.closest("a, pre, .trace-cell button") || String(getSelection())) return;
      node.setAttribute("aria-expanded", String(node.getAttribute("aria-expanded") !== "true"));
    };
    const node = el("div", { class: `record ${severityTone(l.severity)}`, role: "button", tabindex: "0", "aria-expanded": "false", onclick: toggle, onkeydown: (e) => e.target === node && (e.key === "Enter" || e.key === " ") && (e.preventDefault(), toggle(e)) },
      el("span", { class: "who-cell", style: { "--tint": tint(l.resource) } }, el("span", { class: "cut" }, l.resource)),
      el("span", {}, l.severity),
      when,
      rich(el("span", { class: "cell cut sel" }), l.text, filter, open),
      linked && el("span", { class: "trace-cell" }, l.trace ? el("button", { class: "link mono", onclick: () => go({ page: "traces", trace: l.trace }) }, l.trace.slice(0, 7)) : "–"),
      el("div", { class: "more" }, el("span", { class: "muted sel" }, l.source), l.exception && el("pre", { class: "sel" }, l.exception)));
    return node;
  }, fresh, r ? `No structured logs from ${r.label}.` : "No structured logs yet.", () =>
    el("div", { class: `records ${linked ? "linked" : ""}` }, el("div", { class: "thead" }, el("span", {}, "Resource"), el("span", {}, "Level"), el("span", { class: "when" }, "Timestamp"), el("span", {}, "Message"), linked && el("span", { class: "trace-cell" }, "Trace"))));
}

// Traces

const tracesShown = () => {
  const r = selected();
  return traces.filter((t) => (!r || t.spans.some((s) => s.source === r.label || s.destination === r.label)) && (!filter || `${t.title} ${t.id}`.toLowerCase().includes(filter)));
};

function tracesPage(body, r) {
  const list = tracesShown().slice(0, 300);
  const longest = Math.max(1, ...list.map((t) => t.ms));
  pane(body, [ui.selected, filter, list.map((t) => [t.id, t.spans.length])], () => [
    el("div", { class: "thead" }, el("span", {}, "Timestamp"), el("span", {}, "Name"), el("span", { class: "of" }, "Spans"), el("span", {}, "Duration")),
    list.map((t) => el("button", { class: `record ${t.error ? "bad" : ""}`, "data-id": `trace:${t.id}`, onclick: () => go({ trace: t.id }) },
      el("time", {}, precise(t.time)),
      el("span", { class: "trace-name" }, t.error && el("span", { class: "t-bad", role: "img", "aria-label": "Failed", title: "Failed" }, icon("error", 14)), el("span", { class: "cut", title: t.title }, t.title, el("span", { class: "short mono" }, t.id.slice(0, 7)))),
      el("span", { class: "services" }, t.services.map(([name, n]) => el("span", { class: "service", style: { "--tint": tint(name) } }, `${name} (${n})`))),
      el("span", { class: "took" }, el("i", { style: { "--part": `${(t.ms / longest) * 100}%` } }), el("b", {}, ms(t.ms))))),
    list.length ? null : hint(filter && traces.length ? `No trace matches “${filter}”.` : `No traces${r ? ` through ${r.label}` : ""} yet. They show up as soon as your app handles a request.`),
  ], "traces");
}

function tracePage(body) {
  const t = traces.find((x) => x.id === ui.trace);
  pane(body, [ui.trace, t?.spans], () => {
    if (!t) return hint("This trace isn't available any more.");
    const total = Math.max(t.ms, 0.001);
    const mark = (part) => el("span", { style: { left: `${part * 100}%` } }, part ? ms(total * part) : "0");
    return [
      el("div", { class: "trace-facts" }, el("span", {}, "Started", el("b", {}, precise(t.time))), el("span", {}, "Duration", el("b", {}, ms(t.ms))), el("span", {}, "Resources", el("b", {}, String(t.services.length))), el("span", {}, "Spans", el("b", {}, String(t.spans.length)))),
      el("div", { class: "span ticks" }, el("span", { class: "span-name", style: { "--depth": 0, "--tint": "transparent" } }, "Name"), el("div", { class: "lane" }, mark(0), mark(0.25), mark(0.5), mark(0.75))),
      tree(t.spans).map(({ span: s, depth }) => {
        const offset = Date.parse(s.time) - t.start;
        const [left, size] = [(offset / total) * 100, ((s.ms || 0) / total) * 100];
        const late = left + size > 75;
        return tip(el("div", { class: "span", tabindex: "0", style: { "--tint": tint(s.source) } },
          el("span", { class: "span-name", style: { "--depth": Math.min(depth, 10) } }, s.error && el("span", { class: "t-bad", role: "img", "aria-label": "Failed" }, icon("error", 14)), el("b", { style: { "font-weight": 600 } }, s.source), el("span", { class: "cut" }, s.name)),
          el("div", { class: "lane" }, el("i", { style: { left: `${Math.min(left, 99.7)}%`, width: `${size}%` } }), el("em", { class: late && left < 15 ? "inside" : null, style: late && left < 15 ? { right: `${Math.max(0, 100 - left - size)}%` } : late ? { right: `${100 - left}%` } : { left: `max(${left + size}%, calc(${left}% + 3px))` } }, ms(s.ms)))),
          s.name, [`${ms(s.ms)}, starts after ${ms(offset)}`, s.destination ? `${s.source} to ${s.destination}` : s.source, s.error && (s.message ? `Failed: ${s.message}` : "Failed")]);
      }),
    ];
  }, "");
}

// ------------------------------------------------------------------ footer

function renderFoot() {
  const r = selected();
  const s = r && status(r);
  const total = ui.page === "structured" ? [structuredShown().length, "structured log"] : ui.page === "traces" && !ui.trace ? [tracesShown().length, "trace"] : ui.page === "console" && logs.name ? [logs.lines.length, "line"] : null;
  const urls = r ? webUrls(r) : [];
  $("foot").hidden = ui.page === "overview"; // its cards say all this
  draw($("foot"), [r && [r.label, s, r.type, r.started, persistent(r), urls], total, ui.collapsed], () => [
    r && [
      ui.collapsed && el("span", { class: "pill", style: { "--state": TONE_COLOR[s.tone] } }, icon(TONE_ICON[s.tone], 14), s.text),
      el("span", { class: "cut" }, r.type + (persistent(r) ? " (persistent)" : ""), r.started && s.tone === "good" ? ` · Started ${moment(r.started)}` : ""),
      el("span", { class: "links" }, urls.slice(0, 3).map((u) => el("button", { class: "link", "data-id": u.url, title: u.url, onclick: () => open(u.url) }, u.label))),
    ],
    total && el("span", { class: "total" }, "Showing ", el("b", {}, plural(...total))),
  ]);
}

// -------------------------------------------------------------------- page

function emptyPage() {
  const start = el("button", { class: "box text", onclick: ready }, "Show it here");
  if (elsewhere) return [inTab ? "Aspire is open in the tool window" : "Aspire is open in an editor tab", "It is shown in one place at a time.", start];
  if (state.phase === "none") return ["No AppHost is running", "Run this project's AppHost, and its resources show up here."];
  if (state.phase === "error") return ["Can't read the AppHost", state.message];
  return [state.phase === "loading" ? "Loading resources" : "Looking for your AppHost", ""];
}

function render() {
  const shown = state.phase === "ready" && !elsewhere;
  renderTop();
  $("layout").hidden = !shown;
  $("empty").hidden = shown;
  if (!shown) {
    draw($("empty"), [state.phase, state.message, elsewhere], () => {
      const [title, text, action] = emptyPage();
      return [el("img", { src: "./logo.svg", alt: "" }), el("h1", {}, title), el("p", {}, text), action];
    });
    return;
  }
  if (ui.selected !== null && !selected()) ui.selected = null;
  $("layout").classList.toggle("collapsed", ui.collapsed);
  $("layout").style.setProperty("--pane", `${ui.pane}px`);
  renderList();
  renderHead();
  renderBody(false);
  renderFoot();
}

function follow(name) {
  if (!live || name === logs.name) return;
  Object.assign(logs, { name, lines: [], count: 0, error: null, asked: Date.now() });
  send("console", { name });
  if (name) setTimeout(() => logs.name === name && !logs.lines.length && shows() && render(), LOADING_MS + 50);
}

function forget() {
  logs.name = null;
  logs.lines = [];
  structured = [];
  untimed = [];
  times = new Map();
  spans = [];
  traces = [];
}

function ready() {
  live = false;
  forget();
  send("ready");
}

/** A log's time is on its line in the CLI's table, which begins with the same text. */
function putTimes() {
  untimed = untimed.filter((l) => {
    const found = times.get(timeKey(`${l.resource} ${l.text.trimStart()}`));
    if (!found?.length) return true;
    l.time = found.shift();
    for (const cell of l.cells || []) cell.textContent = precisely(l.time);
    return false;
  });
}

let counter = 0;
const handlers = {
  state(m) {
    state = m;
    live = true;
    elsewhere = false;
    if (m.phase !== "ready") forget();
    render();
  },
  ui(m) {
    ui = { ...ui, ...m.state };
  },
  console(m) {
    if (m.name !== logs.name) return;
    logs.error = m.error || null;
    if (m.reset) Object.assign(logs, { lines: [], count: 0 });
    for (const l of m.lines || []) logs.lines.push({ ...l, n: ++logs.count });
    logs.lines = logs.lines.slice(-MAX_LINES);
    if (ui.page === "console" || (ui.page === "overview" && ui.selected !== null)) (renderBody(false), renderFoot());
  },
  structured(m) {
    if (m.reset) [structured, untimed] = [[], []];
    const added = m.items.map((l) => ({ ...l, n: ++counter }));
    structured = [...structured, ...added].slice(-MAX_LINES);
    untimed = [...untimed, ...added].slice(-MAX_LINES);
    putTimes();
    render();
  },
  times(m) {
    if (m.reset) times = new Map();
    for (const [time, text] of m.items) times.set(timeKey(text), [...(times.get(timeKey(text)) || []), time]);
    putTimes();
    render();
  },
  spans(m) {
    spans = [...(m.reset ? [] : spans), ...m.items].slice(-MAX_SPANS);
    traces = toTraces(spans);
    render();
  },
  elsewhere() {
    if (elsewhere) return;
    elsewhere = true;
    live = false;
    forget();
    render();
  },
  reload: ready,
};
ide.onMessage((text) => {
  const m = JSON.parse(text);
  if (state.phase === "ready" || m.op === "state" || m.op === "ui" || m.op === "elsewhere" || m.op === "reload") handlers[m.op]?.(m);
});

$("search-icon").append(icon("search"));
$("search").addEventListener("input", (e) => ((search = e.target.value.trim().toLowerCase()), renderList()));
$("search").addEventListener("keydown", (e) => {
  const first = $("list").querySelector(".row-link");
  if (e.key === "ArrowDown") (e.preventDefault(), first?.focus());
  else if (e.key === "Enter") first?.click();
  else if (e.key === "Escape" && search) ((e.target.value = search = ""), renderList());
});

const resizer = $("resizer");
const resize = (width) => {
  ui.pane = Math.round(Math.max(200, Math.min(innerWidth * 0.6, width)));
  $("layout").style.setProperty("--pane", `${ui.pane}px`);
};
resizer.addEventListener("pointerdown", (e) => {
  resizer.setPointerCapture(e.pointerId);
  const move = (m) => resize(m.clientX);
  resizer.addEventListener("pointermove", move);
  resizer.addEventListener("lostpointercapture", () => (resizer.removeEventListener("pointermove", move), go({})), { once: true });
});
resizer.addEventListener("keydown", (e) => {
  const step = { ArrowLeft: -16, ArrowRight: 16 }[e.key];
  if (step) (resize(ui.pane + step), go({}));
});

const shows = () => state.phase === "ready" && !elsewhere;
let width = 0;
new ResizeObserver(([entry]) => {
  if (entry.contentRect.width === width) return;
  width = entry.contentRect.width;
  if (shows() && ui.page === "overview") renderBody(false); // the graphs fit the width
}).observe($("body"));

// The plugin reads the CLI when asked: a hidden page costs nothing.
new IntersectionObserver(([entry]) => (visible = entry.isIntersecting)).observe(document.body);
const seen = () => visible && !document.hidden;
setInterval(() => seen() && send("poll"), 250);
setInterval(() => seen() && shows() && render(), 5000); // "8m ago", and the activity moves on
render();
ready();
})();
