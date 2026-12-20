import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "../web/layout.js";

const { NODE, columns, dependencies, layout, reduce } = globalThis.aspireLayout;

const of = (name, deps = []) => ({ name, parents: [], waits: deps, uses: [] });
const sample = JSON.parse(readFileSync(new URL("data/describe.json", import.meta.url))).resources;
const real = sample
  .filter((r) => r.resourceType !== "Parameter")
  .map((r) => {
    const related = (type) => r.relationships.filter((x) => x.type === type).map((x) => x.resourceName);
    return { name: r.name, parents: related("Parent"), waits: related("WaitFor"), uses: related("Reference") };
  });
const size = { pitch: 130, nodeWidth: 100 };

test("what starts first is on the left", () => {
  const depth = columns(reduce(dependencies(real)));
  const at = (prefix) => [...depth].find(([n]) => n.startsWith(prefix))[1];
  assert.deepEqual(["shop-postgres", "Database", "Migrations", "API", "Studio"].map(at), [0, 1, 2, 3, 4]);
});

test("leaves out what another dependency implies", () => {
  const deps = reduce(dependencies([of("a"), of("b", ["a"]), of("c", ["a", "b"])]));
  assert.deepEqual(deps.get("c"), ["b"]);
});

test("a cycle or a missing resource does not hang it", () => {
  const plan = layout([of("a", ["b"]), of("b", ["a", "gone"]), of("c", ["c"])], size);
  assert.equal(plan.nodes.length, 3);
  assert.equal(plan.edges.length, 1);
  assert.equal(layout([], size).nodes.length, 0);
});

test("nodes never overlap and lines never cross a node", () => {
  // Deterministic pseudo-random graphs, besides the real one.
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const graphs = [real];
  for (let g = 0; g < 60; g++) {
    const n = 2 + Math.floor(random() * 16);
    graphs.push(Array.from({ length: n }, (_, i) => of(`r${i}`, Array.from({ length: i }, (_, j) => `r${j}`).filter(() => random() < 0.25))));
  }
  for (const graph of graphs) {
    const plan = layout(graph, size);
    for (const a of plan.nodes) {
      assert.ok(Number.isFinite(a.x + a.y));
      for (const b of plan.nodes) if (a !== b && a.column === b.column) assert.ok(Math.abs(a.y - b.y) >= NODE.height + 4, "overlap");
      for (const e of plan.edges)
        for (const [, x, y] of e.d.matchAll(/ ([\d.]+) (-?[\d.]+) H/g))
          if (Math.abs(x - a.x) < 1) assert.ok(Math.abs(y - a.y) >= NODE.height / 2, `a line through ${a.name}`);
    }
  }
});
