// Places resources by what they depend on: what starts first is on the left.
// Pure, so it can be tested without a page.
// Shared with the page and the tests through one global.
"use strict";

globalThis.aspireLayout = (() => {
const NODE = { height: 44, gap: 12 };
const LANE = { height: 6, gap: 10 }; // where a line passes a column

const unique = (list) => [...new Set(list)];

/** Direct dependencies of each resource, among `resources`, without cycles. */
function dependencies(resources) {
  const known = new Map(resources.map((r) => [r.name, r]));
  const deps = new Map();
  const visiting = new Set();
  const visit = (r) => {
    if (deps.has(r.name)) return;
    visiting.add(r.name);
    const direct = unique([...r.parents, ...r.waits, ...r.uses]).filter((n) => known.has(n) && n !== r.name);
    const kept = [];
    for (const name of direct) {
      if (visiting.has(name)) continue; // would close a cycle
      visit(known.get(name));
      kept.push(name);
    }
    visiting.delete(r.name);
    deps.set(r.name, kept);
  };
  resources.forEach(visit);
  return deps;
}

/** Leaves out what another dependency already implies: API → Database when API → Migrations → Database. */
function reduce(deps) {
  const reach = new Map();
  const reachable = (name) => {
    if (!reach.has(name)) {
      const all = new Set();
      for (const d of deps.get(name)) {
        all.add(d);
        for (const x of reachable(d)) all.add(x);
      }
      reach.set(name, all);
    }
    return reach.get(name);
  };
  return new Map(
    [...deps].map(([name, ds]) => [name, ds.filter((d) => !ds.some((o) => o !== d && reachable(o).has(d)))]),
  );
}

function columns(deps) {
  const depth = new Map();
  const of = (name) => {
    if (!depth.has(name)) depth.set(name, Math.max(-1, ...deps.get(name).map(of)) + 1);
    return depth.get(name);
  };
  for (const name of deps.keys()) of(name);
  return depth;
}

/** Positions nearest to `wanted` that keep the order and the distances (pool adjacent violators). */
function spread(items, wanted) {
  let offset = 0;
  const pools = [];
  items.forEach((item, i) => {
    if (i > 0) offset += (items[i - 1].h + item.h) / 2 + Math.min(items[i - 1].gap, item.gap);
    item.offset = offset;
    pools.push({ sum: wanted[i] - offset, n: 1 });
    while (pools.length > 1) {
      const [a, b] = pools.slice(-2);
      if (a.sum / a.n <= b.sum / b.n) break;
      pools.splice(-2, 2, { sum: a.sum + b.sum, n: a.n + b.n });
    }
  });
  let i = 0;
  for (const p of pools) for (let k = 0; k < p.n; k++, i++) items[i].y = p.sum / p.n + items[i].offset;
}

/**
 * `{ nodes: [{ name, column, x, y }], edges: [{ from, to, d }], columns, width, height }`,
 * `y` being a node's middle. `pitch` is the distance between columns.
 */
function layout(resources, { pitch, nodeWidth }) {
  const order = new Map(resources.map((r, i) => [r.name, i]));
  const shown = reduce(dependencies(resources));
  const depth = columns(shown);
  const count = Math.max(0, ...depth.values()) + 1;
  const cols = Array.from({ length: count }, () => []);
  const nodes = new Map();
  for (const name of [...depth.keys()].sort((a, b) => order.get(a) - order.get(b))) {
    const node = { name, column: depth.get(name), h: NODE.height, gap: NODE.gap, before: [], after: [] };
    nodes.set(name, node);
    cols[node.column].push(node);
  }
  const link = (a, b) => (a.after.push(b), b.before.push(a));
  const edges = [];
  for (const [to, ds] of shown) {
    for (const from of ds) {
      const points = [nodes.get(from)];
      for (let c = points[0].column + 1; c < depth.get(to); c++) {
        const lane = { column: c, h: LANE.height, gap: LANE.gap, before: [], after: [] };
        cols[c].push(lane);
        link(points.at(-1), lane);
        points.push(lane);
      }
      link(points.at(-1), nodes.get(to));
      edges.push({ from, to, points: [...points, nodes.get(to)] });
    }
  }

  // Untangle: order each column by where its neighbours are.
  const rank = () => cols.forEach((c) => c.forEach((n, i) => (n.rank = c.length > 1 ? i / (c.length - 1) : 0.5)));
  const mean = (list, key, or) => (list.length ? list.reduce((s, n) => s + n[key], 0) / list.length : or);
  const crossings = () => {
    let total = 0;
    for (const col of cols) {
      const lines = col.flatMap((n) => n.after.map((m) => [n.rank, m.rank]));
      for (let i = 0; i < lines.length; i++)
        for (let j = 0; j < i; j++) if ((lines[i][0] - lines[j][0]) * (lines[i][1] - lines[j][1]) < 0) total++;
    }
    return total;
  };
  rank();
  let best = { total: crossings(), cols: cols.map((c) => [...c]) };
  for (let pass = 0; pass < 8 && best.total > 0; pass++) {
    const side = pass % 2 ? "after" : "before";
    for (const c of pass % 2 ? [...cols].reverse() : cols) {
      c.forEach((n) => (n.key = mean(n[side], "rank", n.rank)));
      c.sort((a, b) => a.key - b.key);
      c.forEach((n, i) => (n.rank = c.length > 1 ? i / (c.length - 1) : 0.5));
    }
    const total = crossings();
    if (total < best.total) best = { total, cols: cols.map((c) => [...c]) };
  }

  // Straighten: pull each item level with its neighbours.
  for (const c of best.cols) spread(c, c.map(() => 0));
  for (let pass = 0; pass < 12; pass++)
    for (const c of pass % 2 ? [...best.cols].reverse() : best.cols)
      spread(c, c.map((n) => mean([...n.before, ...n.after], "y", n.y)));
  const all = best.cols.flat();
  const top = Math.min(...all.map((n) => n.y - n.h / 2));
  for (const n of all) {
    n.y = Math.round(n.y - top);
    n.x = n.column * pitch;
  }

  const bend = (pitch - nodeWidth) / 2;
  const d = (points) => {
    let path = `M${points[0].x + nodeWidth} ${points[0].y}`;
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1], points[i]];
      path += ` C${a.x + nodeWidth + bend} ${a.y} ${b.x - bend} ${b.y} ${b.x} ${b.y}`;
      if (i < points.length - 1) path += ` H${b.x + nodeWidth}`;
    }
    return path;
  };
  return {
    nodes: [...nodes.values()].map(({ name, column, x, y }) => ({ name, column, x, y })),
    edges: edges.map(({ from, to, points }) => ({ from, to, d: d(points) })),
    columns: count,
    width: (count - 1) * pitch + nodeWidth,
    height: Math.max(0, ...all.map((n) => n.y + n.h / 2)),
  };
}

return { NODE, columns, dependencies, layout, reduce };
})();
