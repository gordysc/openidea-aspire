// Requests and traces, worked out from spans. Pure, so it can be tested without a page.
"use strict";

globalThis.aspireTelemetry = (() => {
/** `[{ id, title, time, ms, error, spans, services: [[name, count]] }]`, the latest first. */
function traces(spans) {
  const byId = new Map();
  for (const s of spans) {
    if (!byId.has(s.trace)) byId.set(s.trace, new Map());
    byId.get(s.trace).set(s.id, s); // a span can be sent again
  }
  return [...byId].map(([id, all]) => {
    const list = [...all.values()].sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
    const root = list.find((s) => !all.has(s.parent)) || list[0];
    const start = Date.parse(list[0].time);
    const services = new Map();
    for (const s of list) services.set(s.source, (services.get(s.source) || 0) + 1);
    return {
      id, start, title: root.name, time: list[0].time, error: list.some((s) => s.error), spans: list, services: [...services],
      ms: Math.max(...list.map((s) => Date.parse(s.time) - start + (s.ms || 0))),
    };
  }).sort((a, b) => b.start - a.start);
}

/** The spans of a trace in reading order: `[{ span, depth }]`. */
function tree(spans) {
  const ids = new Set(spans.map((s) => s.id));
  const children = new Map();
  for (const s of spans) {
    const parent = ids.has(s.parent) && s.parent !== s.id ? s.parent : null;
    children.set(parent, [...(children.get(parent) || []), s]);
  }
  const rows = [];
  const add = (parent, depth) => (children.get(parent) || []).forEach((span) => (rows.push({ span, depth }), add(span.id, depth + 1)));
  add(null, 0);
  return rows;
}

/** Incoming requests of the last `minutes`, in `count` bars; null without any. */
function activity(spans, now, { minutes = 15, count = 45 } = {}) {
  const width = (minutes * 60000) / count;
  const bars = Array.from({ length: count }, (_, i) => ({ from: now - (count - i) * width, to: now - (count - 1 - i) * width, ok: 0, failed: 0 }));
  const took = [];
  let [failed, lastMinute] = [0, 0];
  for (const s of spans) {
    const age = now - Date.parse(s.time);
    if (s.kind !== "Server" || !(age >= 0 && age < minutes * 60000)) continue;
    bars[count - 1 - Math.floor(age / width)][s.error ? "failed" : "ok"]++;
    took.push(s.ms || 0);
    if (s.error) failed++;
    if (age < 60000) lastMinute++;
  }
  if (!took.length) return null;
  took.sort((a, b) => a - b);
  return { bars, total: took.length, perMinute: lastMinute, errorRate: failed / took.length, p95: took[Math.ceil(took.length * 0.95) - 1], max: Math.max(...bars.map((b) => b.ok + b.failed)) };
}

/** What a log has in common with its line in the CLI's table, which indents some and wraps long ones. */
const timeKey = (text) => text.split("\n")[0].replace(/\s+/g, " ").trim().slice(0, 48);

return { traces, tree, activity, timeKey };
})();
