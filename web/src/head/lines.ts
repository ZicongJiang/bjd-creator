import type { Anchor } from './rig';

export type Point = [x: number, y: number];

/** Two arms that meet at the center. Ends are surface offsets from it: outward and up, in cage units. */
export interface ControlLine {
  ends: [Point, Point];
  /** Keep both ends on one straight line while editing. */
  straight: boolean;
  /** Where along each arm the weight has dropped to one half, from 0 (center) to 1 (end). */
  half: number;
}

/** Two crossing control lines that define where a region's weights reach. */
export interface ControlLines {
  center: Anchor;
  /** Across. */
  h: ControlLine;
  /** Up and down. */
  v: ControlLine;
}

export const MIN_ARM = 0.03;
export const MAX_ARM = 0.32;
export const MIN_HALF = 0.2;
export const MAX_HALF = 0.9;

const dot = (a: Point, b: Point): number => a[0] * b[0] + a[1] * b[1];
const cross = (a: Point, b: Point): number => a[0] * b[1] - a[1] * b[0];
const unit = (a: Point): Point => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l];
};

/** Direction at the center, from the first end to the second. Both arms share it, so the line has no kink. */
export function tangent({ ends: [a, b] }: ControlLine): Point {
  const [p, q] = [unit(a), unit(b)];
  return unit([q[0] - p[0], q[1] - p[1]]);
}

/** One line in its own frame: distance along the tangent and sideways offset = bend * along^2. */
interface Arms {
  t: Point;
  n: Point;
  length: [number, number];
  bend: [number, number];
}

function arms(line: ControlLine): Arms {
  const t = tangent(line);
  const n: Point = [-t[1], t[0]];
  const along = line.ends.map((e) => Math.abs(dot(e, t))) as [number, number];
  return { t, n, length: along, bend: line.ends.map((e, i) => dot(e, n) / along[i]! ** 2) as [number, number] };
}

/** A point of a line, from -1 (first end) through 0 (center) to 1 (second end). */
export function linePoint(line: ControlLine, s: number): Point {
  const { t, n, length, bend } = arms(line);
  const i = s < 0 ? 0 : 1;
  const a = s * length[i]!;
  const b = bend[i]! * a * a;
  return [a * t[0] + b * n[0], a * t[1] + b * n[1]];
}

const smootherstep = (x: number): number => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * t * (t * (6 * t - 15) + 10);
};

/**
 * Weight at a surface offset from the center. The offset is written as one step
 * along each line, x = H(s) + V(t). Each step is bent by its own power so that
 * the weight is one half at that line's `half`: r = hypot(|s|^p, |t|^q), with
 * half^p = 0.5. r is 0 at the center and 1 at the four ends, and the weight
 * falls smoothly from 1 to 0 over r.
 */
export function weightField(lines: ControlLines): (x: number, y: number) => number {
  const h = arms(lines.h);
  const v = arms(lines.v);
  const det0 = cross(h.t, v.t);
  const reach = 1.1 * (Math.max(...lines.h.ends.map((e) => Math.hypot(...e))) + Math.max(...lines.v.ends.map((e) => Math.hypot(...e))));
  const powerH = Math.log(0.5) / Math.log(lines.h.half);
  const powerV = Math.log(0.5) / Math.log(lines.v.half);
  return (...x) => {
    if (Math.hypot(...x) > reach) return 0;
    let a = cross(x, v.t) / det0;
    let b = cross(h.t, x) / det0;
    for (let i = 0; i < 20; i++) {
      const p = h.bend[a < 0 ? 0 : 1]!;
      const q = v.bend[b < 0 ? 0 : 1]!;
      const e: Point = [
        a * h.t[0] + p * a * a * h.n[0] + b * v.t[0] + q * b * b * v.n[0] - x[0],
        a * h.t[1] + p * a * a * h.n[1] + b * v.t[1] + q * b * b * v.n[1] - x[1],
      ];
      if (Math.abs(e[0]) + Math.abs(e[1]) < 1e-10) {
        const r = Math.hypot((Math.abs(a) / h.length[a < 0 ? 0 : 1]!) ** powerH, (Math.abs(b) / v.length[b < 0 ? 0 : 1]!) ** powerV);
        return 1 - smootherstep(r);
      }
      const da: Point = [h.t[0] + 2 * p * a * h.n[0], h.t[1] + 2 * p * a * h.n[1]];
      const db: Point = [v.t[0] + 2 * q * b * v.n[0], v.t[1] + 2 * q * b * v.n[1]];
      const det = cross(da, db);
      if (det * det0 <= 0) return 0;
      a -= cross(e, db) / det;
      b -= cross(da, e) / det;
    }
    return 0;
  };
}

/** Why these lines cannot define a region, or null. */
export function linesError(value: unknown, quadCount: number): string | null {
  const lines = value as ControlLines | undefined;
  const isPoint = (p: unknown): boolean => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
  const isLine = (l: ControlLine | undefined): boolean =>
    Array.isArray(l?.ends) && l.ends.length === 2 && l.ends.every(isPoint) && typeof l.straight === 'boolean'
    && l.half >= MIN_HALF && l.half <= MAX_HALF;
  if (!lines || !isLine(lines.h) || !isLine(lines.v)) return '缺少控制线';
  const c = lines.center;
  if (!Array.isArray(c) || c.length !== 3 || !Number.isInteger(c[0]) || c[0] < 0 || c[0] >= quadCount
    || !(c[1] >= 0 && c[1] <= 1 && c[2] >= 0 && c[2] <= 1)) return '中心不在模型上';
  for (const { ends } of [lines.h, lines.v]) {
    if (!ends.every((e) => Math.hypot(...e) >= MIN_ARM - 1e-9 && Math.hypot(...e) <= MAX_ARM + 1e-9)) return '长度超出范围';
    if (dot(unit(ends[0]), unit(ends[1])) > -0.17) return '弯折过大';
  }
  const h = arms(lines.h);
  const v = arms(lines.v);
  const sign = Math.sign(cross(h.t, v.t));
  if (Math.abs(cross(h.t, v.t)) < 0.5) return '两条线接近平行';
  // The two lines must span the whole region without folding over.
  for (let i = 0; i < 32; i++) {
    const [s, t] = [Math.cos((i * Math.PI) / 16), Math.sin((i * Math.PI) / 16)];
    const p = 2 * h.bend[s < 0 ? 0 : 1]! * s * h.length[s < 0 ? 0 : 1]!;
    const q = 2 * v.bend[t < 0 ? 0 : 1]! * t * v.length[t < 0 ? 0 : 1]!;
    const da: Point = [h.t[0] + p * h.n[0], h.t[1] + p * h.n[1]];
    const db: Point = [v.t[0] + q * v.n[0], v.t[1] + q * v.n[1]];
    if (cross(da, db) * sign < 0.2) return '弯折过大';
  }
  return null;
}

const withLength = (p: Point, length: number): Point => {
  const [x, y] = unit(p);
  return [x * length, y * length];
};

/** Move one end. A straight line turns as a whole. Returns the old lines if the result would be invalid. */
export function moveEnd(lines: ControlLines, which: 'h' | 'v', index: 0 | 1, to: Point): ControlLines {
  const end = withLength(to, Math.min(MAX_ARM, Math.max(MIN_ARM, Math.hypot(...to))));
  const line = lines[which];
  const other = line.straight ? withLength([-end[0], -end[1]], Math.hypot(...line.ends[1 - index]!)) : line.ends[1 - index]!;
  const next = { ...lines, [which]: { ...line, ends: index === 0 ? [end, other] : [other, end] } };
  return linesError(next, Infinity) ? lines : next;
}

export function setStraight(lines: ControlLines, which: 'h' | 'v', straight: boolean): ControlLines {
  const line = lines[which];
  if (!straight) return { ...lines, [which]: { ...line, straight } };
  const t = tangent(line);
  const ends = line.ends.map((e, i) => withLength(i === 0 ? [-t[0], -t[1]] : t, Math.hypot(...e)));
  const next = { ...lines, [which]: { ...line, ends, straight } };
  return linesError(next, Infinity) ? lines : next;
}
