import assert from "node:assert/strict";
import { test } from "node:test";
import "../web/telemetry.js";

const { traces, tree, activity, timeKey } = globalThis.aspireTelemetry;
const at = (ms) => new Date(Date.UTC(2026, 11, 20, 12) + ms).toISOString();
const span = (trace, id, parent, from, ms, more = {}) => ({ trace, id, parent, name: `span ${id}`, kind: "Server", source: "API", ms, time: at(from), error: false, ...more });

test("a trace runs from its first span to the last end, and fails with any span", () => {
  const list = traces([span("a", "2", "1", 10, 200, { source: "DB", error: true }), span("a", "1", undefined, 0, 100), span("b", "9", undefined, 50, 5)]);
  assert.deepEqual(list.map((t) => [t.id, t.title, t.ms, t.error]), [["b", "span 9", 5, false], ["a", "span 1", 210, true]]);
  assert.deepEqual(list[1].services, [["API", 1], ["DB", 1]]);
});

test("a span that is sent again counts once", () => {
  assert.equal(traces([span("a", "1", undefined, 0, 1), span("a", "1", undefined, 0, 2)])[0].spans.length, 1);
});

test("spans are nested, and one without its parent or with itself as parent still shows", () => {
  const rows = tree([span("a", "1", undefined, 0, 1), span("a", "2", "1", 1, 1), span("a", "3", "2", 2, 1), span("a", "4", "gone", 3, 1), span("a", "5", "5", 4, 1)]);
  assert.deepEqual(rows.map((r) => [r.span.id, r.depth]), [["1", 0], ["2", 1], ["3", 2], ["4", 0], ["5", 0]]);
});

test("activity counts incoming requests of the last 15 minutes", () => {
  const now = Date.parse(at(0));
  const list = [
    span("a", "1", undefined, -1000, 10), span("b", "2", undefined, -2000, 20, { error: true }),
    span("c", "3", undefined, -14 * 60000, 400), span("d", "4", undefined, -16 * 60000, 9000), span("a", "5", "1", -900, 5, { kind: "Client" }),
  ];
  const found = activity(list, now);
  assert.deepEqual([found.total, found.perMinute, found.p95, found.max], [3, 2, 400, 2]);
  assert.equal(+found.errorRate.toFixed(2), 0.33);
  assert.deepEqual([found.bars.at(-1).ok, found.bars.at(-1).failed], [1, 1]);
  assert.equal(activity([], now), null);
});

test("a log matches its line in the table, also indented or wrapped", () => {
  const long = "API Server macbook:87592:1a2b3c4d is starting the registered dispatchers: ServerWatchdog, ServerJobCancellationWatcher";
  assert.equal(timeKey("API     Queue poll interval: 00:00:15."), timeKey("API Queue poll interval: 00:00:15."));
  assert.equal(timeKey(long.slice(0, 85)), timeKey(`${long}\nsecond line`));
});
