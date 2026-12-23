import { linePoint, linesError, MAX_ARM, MAX_RANGE, MIN_RANGE, weightField, type Point, type RegionLines } from './lines';
import { cornerWeights, HeadModel, inTriangle, toCage, toLevel, type Anchor, type HeadMesh, type Side, type Weights } from './rig';

/** Weights are computed on this subdivision level. Other levels take their values from it. */
const LEVEL = 2;
/** Surface distance a chart covers, in cage units. */
const REACH = MAX_ARM * MAX_RANGE * 1.1;
const CELL = 0.012;

export type RegionSet = Record<string, RegionLines>;

type Vec = [number, number, number];
const dot3 = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit3 = (a: Vec): Vec => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const inPlane = (a: Vec, n: Vec): Vec => {
  const d = dot3(a, n);
  return [a[0] - d * n[0], a[1] - d * n[1], a[2] - d * n[2]];
};

/** Smallest key first. */
class Queue {
  private readonly keys: number[] = [];
  private readonly items: number[] = [];

  push(key: number, item: number): void {
    let i = this.keys.length;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (this.keys[up]! <= key) break;
      this.keys[i] = this.keys[up]!;
      this.items[i] = this.items[up]!;
      i = up;
    }
    this.keys[i] = key;
    this.items[i] = item;
  }

  pop(): number | undefined {
    const first = this.items[0];
    const key = this.keys.pop();
    const item = this.items.pop();
    const n = this.keys.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        let down = 2 * i + 1;
        if (down >= n) break;
        if (down + 1 < n && this.keys[down + 1]! < this.keys[down]!) down++;
        if (this.keys[down]! >= key!) break;
        this.keys[i] = this.keys[down]!;
        this.items[i] = this.items[down]!;
        i = down;
      }
      this.keys[i] = key!;
      this.items[i] = item!;
    }
    return first;
  }
}

/** The surface around a point laid flat: each vertex gets its offset (outward, up) from the center. */
interface Chart {
  vertices: number[];
  x: Float64Array;
  y: Float64Array;
  /** Triangles by flat grid cell, to find the surface point under an offset. */
  cells: Map<number, number[]>;
}

const cellKey = (i: number, j: number): number => (i + 500) * 1000 + j + 500;

/**
 * Computes weights from control lines. Distances run along the surface, so a
 * region cannot jump across a gap, and locked vertices always stay at 0.
 */
export class RegionField {
  private readonly mesh: HeadMesh;
  private readonly normals: Float64Array;
  private readonly start: Uint32Array;
  private readonly neighbours: Uint32Array;
  /** 0 on locked vertices, rising to 1 at the guard distance. */
  private readonly guard: Float64Array;
  private readonly mirror: Uint32Array;
  private charts: { key: string; chart: Chart }[] = [];
  private fields: { key: string; field: Float64Array }[] = [];

  constructor(private readonly model: HeadModel) {
    this.mesh = model.mesh(LEVEL);
    this.mirror = model.mirror(LEVEL);
    const { quads, count, base } = this.mesh;

    this.normals = new Float64Array(count * 3);
    const degree = new Uint32Array(count + 1);
    for (let i = 0; i < quads.length; i += 4) {
      const [a, b, c, d] = [quads[i]! * 3, quads[i + 1]! * 3, quads[i + 2]! * 3, quads[i + 3]! * 3];
      const n = cross3(
        [base[c]! - base[a]!, base[c + 1]! - base[a + 1]!, base[c + 2]! - base[a + 2]!],
        [base[d]! - base[b]!, base[d + 1]! - base[b + 1]!, base[d + 2]! - base[b + 2]!],
      );
      for (const at of [a, b, c, d]) {
        for (let k = 0; k < 3; k++) this.normals[at + k]! += n[k]!;
        degree[at / 3 + 1]! += 2;
      }
    }
    for (let v = 0; v < count; v++) this.normals.set(unit3(this.normal(v)), v * 3);

    // Each quad gives a corner its next side and its diagonal, so every neighbour appears once.
    for (let v = 0; v < count; v++) degree[v + 1]! += degree[v]!;
    this.start = degree;
    this.neighbours = new Uint32Array(quads.length * 2);
    const fill = degree.slice();
    for (let i = 0; i < quads.length; i++) {
      const f = i - (i % 4);
      const v = quads[i]!;
      this.neighbours[fill[v]!++] = quads[f + ((i + 1) % 4)]!;
      this.neighbours[fill[v]!++] = quads[f + ((i + 2) % 4)]!;
    }
    this.guard = this.guardField();
  }

  private position(v: number): Vec {
    const { base } = this.mesh;
    return [base[v * 3]!, base[v * 3 + 1]!, base[v * 3 + 2]!];
  }

  private normal(v: number): Vec {
    return [this.normals[v * 3]!, this.normals[v * 3 + 1]!, this.normals[v * 3 + 2]!];
  }

  private guardField(): Float64Array {
    const { rig } = this.model;
    const { count } = this.mesh;
    const flags = new Float64Array(rig.vertices.length / 3);
    for (const v of rig.locked) flags[v] = 1;
    const locked = this.model.carry(flags, 0, LEVEL);
    const distance = new Float64Array(count).fill(Infinity);
    const queue = new Queue();
    for (let v = 0; v < count; v++) if (locked[v]! > 0.5) { distance[v] = 0; queue.push(0, v); }
    const done = new Uint8Array(count);
    for (let v = queue.pop(); v !== undefined; v = queue.pop()) {
      if (done[v]) continue;
      done[v] = 1;
      const p = this.position(v);
      for (let i = this.start[v]!; i < this.start[v + 1]!; i++) {
        const w = this.neighbours[i]!;
        const q = this.position(w);
        const d = distance[v]! + Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
        if (d < distance[w]! && d <= rig.guard) { distance[w] = d; queue.push(d, w); }
      }
    }
    let out = distance.map((d) => {
      const t = Math.min(1, d / rig.guard);
      return t * t * (3 - 2 * t);
    });
    // Distances along mesh edges are slightly jagged. Even them out next to the locked part.
    for (let pass = 0; pass < 4; pass++) {
      const next = out.slice();
      for (let v = 0; v < count; v++) {
        if (distance[v] === 0 || distance[v] === Infinity) continue;
        let sum = 0;
        for (let i = this.start[v]!; i < this.start[v + 1]!; i++) sum += out[this.neighbours[i]!]!;
        next[v] = (out[v]! + sum / (this.start[v + 1]! - this.start[v]!)) / 2;
      }
      out = next;
    }
    return out;
  }

  /**
   * Discrete exponential map (Schmidt, Grimm and Wyvill 2006): walk outward from
   * the center, nearest first, and place each vertex from the neighbours already
   * placed, turning the flat frame along with the surface.
   */
  private chart(center: Anchor): Chart {
    const key = center.join();
    const cached = this.charts.find((c) => c.key === key);
    if (cached) return cached.chart;
    const { quads, count } = this.mesh;
    const [quad, u, v] = toLevel(center, LEVEL);
    const corners = [0, 1, 2, 3].map((k) => quads[quad * 4 + k]!);
    const origin: Vec = [0, 0, 0];
    let normal: Vec = [0, 0, 0];
    cornerWeights(u, v).forEach((w, k) => {
      const p = this.position(corners[k]!);
      const n = this.normal(corners[k]!);
      for (let j = 0; j < 3; j++) { origin[j]! += w * p[j]!; normal[j]! += w * n[j]!; }
    });
    normal = unit3(normal);
    // Up along the surface, and outward on the doll's left side.
    const up = unit3(inPlane([0, 0, 1], normal));
    const out = cross3(up, normal);

    const x = new Float64Array(count).fill(NaN);
    const y = new Float64Array(count).fill(NaN);
    const frames = new Float64Array(count * 3);
    const done = new Uint8Array(count);
    const best = new Float64Array(count).fill(Infinity);
    const vertices: number[] = [];
    const queue = new Queue();
    const place = (w: number, px: number, py: number, frame: Vec): void => {
      done[w] = 1;
      x[w] = px;
      y[w] = py;
      frames.set(frame, w * 3);
      vertices.push(w);
      const length = Math.hypot(px, py);
      if (length > REACH) return;
      const p = this.position(w);
      for (let i = this.start[w]!; i < this.start[w + 1]!; i++) {
        const next = this.neighbours[i]!;
        if (done[next] || this.guard[next] === 0) continue;
        const q = this.position(next);
        const d = length + Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
        if (d < best[next]!) { best[next] = d; queue.push(d, next); }
      }
    };
    for (const w of corners) done[w] = 1;
    for (const w of corners) {
      const p = this.position(w);
      const d: Vec = [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]];
      const flat: Point = [dot3(d, out), dot3(d, up)];
      const stretch = Math.hypot(...d) / (Math.hypot(...flat) || 1);
      place(w, flat[0] * stretch, flat[1] * stretch, unit3(inPlane(out, this.normal(w))));
    }
    for (let w = queue.pop(); w !== undefined; w = queue.pop()) {
      if (done[w]) continue;
      const p = this.position(w);
      const n = this.normal(w);
      const frame: Vec = [0, 0, 0];
      let total = 0;
      for (let i = this.start[w]!; i < this.start[w + 1]!; i++) {
        const r = this.neighbours[i]!;
        if (!done[r]) continue;
        const e = unit3(inPlane([frames[r * 3]!, frames[r * 3 + 1]!, frames[r * 3 + 2]!], n));
        const q = this.position(r);
        const weight = 1 / (Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) || 1e-12);
        for (let j = 0; j < 3; j++) frame[j]! += weight * e[j]!;
        total += weight;
      }
      const own = unit3(inPlane(frame, n));
      const ownUp = cross3(n, own);
      let [sx, sy] = [0, 0];
      for (let i = this.start[w]!; i < this.start[w + 1]!; i++) {
        const r = this.neighbours[i]!;
        if (!done[r]) continue;
        const q = this.position(r);
        const d: Vec = [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
        const length = Math.hypot(d[0], d[1], d[2]) || 1e-12;
        const theirs: Vec = [frames[r * 3]!, frames[r * 3 + 1]!, frames[r * 3 + 2]!];
        const theirUp = cross3(this.normal(r), theirs);
        const fx = dot3(d, own) + dot3(d, theirs);
        const fy = dot3(d, ownUp) + dot3(d, theirUp);
        const stretch = length / (Math.hypot(fx, fy) || 1e-12);
        sx += (x[r]! + fx * stretch) / length;
        sy += (y[r]! + fy * stretch) / length;
      }
      place(w, sx / total, sy / total, own);
    }

    const cells = new Map<number, number[]>();
    const seen = new Set<number>();
    for (const w of vertices) for (let i = this.start[w]!; i < this.start[w + 1]!; i += 2) seen.add(this.quadOf(i));
    for (const f of seen) {
      for (const t of [f * 2, f * 2 + 1]) {
        const c = this.triangle(t);
        const xs = c.map((w) => x[w]!);
        const ys = c.map((w) => y[w]!);
        if (xs.some(Number.isNaN)) continue;
        for (let i = Math.floor(Math.min(...xs) / CELL); i <= Math.floor(Math.max(...xs) / CELL); i++) {
          for (let j = Math.floor(Math.min(...ys) / CELL); j <= Math.floor(Math.max(...ys) / CELL); j++) {
            const list = cells.get(cellKey(i, j));
            if (list) list.push(t); else cells.set(cellKey(i, j), [t]);
          }
        }
      }
    }
    const chart = { vertices, x, y, cells };
    this.charts = [{ key, chart }, ...this.charts].slice(0, 2);
    return chart;
  }

  /** Quad that wrote a neighbour entry. */
  private quadOf(entry: number): number {
    this.entryQuads ??= (() => {
      const { quads } = this.mesh;
      const out = new Uint32Array(quads.length);
      const fill = this.start.slice();
      for (let i = 0; i < quads.length; i++) { out[fill[quads[i]!]! >> 1] = i >> 2; fill[quads[i]!]! += 2; }
      return out;
    })();
    return this.entryQuads[entry >> 1]!;
  }

  private entryQuads: Uint32Array | null = null;

  private triangle(t: number): [number, number, number] {
    const { triangles } = this.mesh;
    return [triangles[t * 3]!, triangles[t * 3 + 1]!, triangles[t * 3 + 2]!];
  }

  /** Surface point at an offset from the center, or null where the chart has none, as inside an eye opening. */
  private locate(chart: Chart, [px, py]: Point): Anchor | null {
    for (const t of chart.cells.get(cellKey(Math.floor(px / CELL), Math.floor(py / CELL))) ?? []) {
      const [a, b, c] = this.triangle(t);
      const [ax, ay] = [chart.x[a]!, chart.y[a]!];
      const [bx, by, cx, cy] = [chart.x[b]! - ax, chart.y[b]! - ay, chart.x[c]! - ax, chart.y[c]! - ay];
      const det = bx * cy - by * cx;
      const wb = ((px - ax) * cy - (py - ay) * cx) / det;
      const wc = (bx * (py - ay) - by * (px - ax)) / det;
      if (!(wb >= -1e-9 && wc >= -1e-9 && wb + wc <= 1 + 1e-9)) continue;
      return toCage(inTriangle(t, wb, wc), LEVEL);
    }
    return null;
  }

  /** The same lines seen on the left side, where every chart is computed. */
  private toLeft(lines: RegionLines, side: Side): RegionLines {
    return side === 'L' ? lines : { ...lines, center: this.model.mirrorAnchor(lines.center) };
  }

  /** Offset of a surface point from the center, before the range factor. Null if it is out of reach. */
  offset(lines: RegionLines, side: Side, at: Anchor): Point | null {
    const left = this.toLeft(lines, side);
    const chart = this.chart(left.center);
    const [quad, u, v] = toLevel(side === 'L' ? at : this.model.mirrorAnchor(at), LEVEL);
    const out: Point = [0, 0];
    cornerWeights(u, v).forEach((w, k) => {
      const vertex = this.mesh.quads[quad * 4 + k]!;
      out[0] += w * chart.x[vertex]!;
      out[1] += w * chart.y[vertex]!;
    });
    return Number.isFinite(out[0]) ? [out[0] / lines.range, out[1] / lines.range] : null;
  }

  /** Points along one line on the surface, with gaps where it crosses an opening. */
  trace(lines: RegionLines, side: Side, which: 'h' | 'v', steps: number): (Anchor | null)[] {
    const left = this.toLeft(lines, side);
    const chart = this.chart(left.center);
    return Array.from({ length: steps * 2 + 1 }, (_, i) => {
      if (i === steps) return lines.center;
      const [x, y] = linePoint(lines[which], i / steps - 1);
      const at = this.locate(chart, [x * lines.range, y * lines.range]);
      return at && side === 'R' ? this.model.mirrorAnchor(at) : at;
    });
  }

  /** Whether the full weight fits here, away from everything that is locked. */
  canCenter(at: Anchor): boolean {
    const [quad] = toLevel(at, LEVEL);
    return [0, 1, 2, 3].every((k) => this.guard[this.mesh.quads[quad * 4 + k]!]! > 0.98);
  }

  private field(lines: RegionLines): Float64Array {
    const key = JSON.stringify([lines.center, lines.h.ends, lines.v.ends, lines.range]);
    const cached = this.fields.find((f) => f.key === key);
    if (cached) return cached.field;
    const chart = this.chart(lines.center);
    const weight = weightField(lines, lines.range);
    const field = new Float64Array(this.mesh.count);
    for (const v of chart.vertices) field[v] = weight(chart.x[v]!, chart.y[v]!) * this.guard[v]!;
    this.fields = [{ key, field }, ...this.fields].slice(0, 4);
    return field;
  }

  /** Weights of every region for a mesh of the given level. */
  weights(regions: RegionSet, level: number): Weights {
    const { count } = this.model.mesh(level);
    const groups: Record<string, Float64Array> = {};
    const names = new Set(Object.keys(regions).map((name) => name.slice(0, -2)));
    for (const name of names) {
      const left = this.field(regions[`${name}_L`]!);
      const right = this.field(this.toLeft(regions[`${name}_R`]!, 'R'));
      const L = new Float64Array(this.mesh.count);
      const R = new Float64Array(this.mesh.count);
      for (let v = 0; v < L.length; v++) {
        const l = left[v]!;
        const r = right[this.mirror[v]!]!;
        // Where the sides overlap they share the movement, so the sum never passes 1.
        const share = l > 0 && r > 0 ? 1 - (l * r) / (l + r) : 1;
        L[v] = l * share;
        R[v] = r * share;
      }
      groups[`${name}_L`] = this.model.carry(L, LEVEL, level);
      groups[`${name}_R`] = this.model.carry(R, LEVEL, level);
    }
    const moving: number[] = [];
    const lists = Object.values(groups);
    for (let v = 0; v < count; v++) if (lists.some((g) => g[v]! > 0)) moving.push(v);
    return { groups, moving: new Uint32Array(moving) };
  }
}

/** The package's own lines on both sides. */
export function defaultRegions(model: HeadModel): RegionSet {
  return Object.fromEntries(Object.entries(model.rig.regions).flatMap(([name, lines]) => [
    [`${name}_L`, { ...lines, range: 1 }],
    [`${name}_R`, { ...lines, center: model.mirrorAnchor(lines.center), range: 1 }],
  ]));
}

/** Why saved regions do not fit this head, or null. */
export function regionsError(regions: RegionSet, { rig }: HeadModel): string | null {
  const wanted = Object.keys(rig.regions).flatMap((name) => [`${name}_L`, `${name}_R`]);
  if (Object.keys(regions).sort().join() !== wanted.sort().join()) return '控制线与头模不匹配';
  for (const lines of Object.values(regions)) {
    const problem = linesError(lines, rig.quads.length / 4);
    if (problem) return `控制线${problem}`;
    if (!(lines.range >= MIN_RANGE && lines.range <= MAX_RANGE)) return '影响范围超出限制';
  }
  return null;
}
