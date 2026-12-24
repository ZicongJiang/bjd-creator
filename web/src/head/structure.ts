/**
 * Parameters of everything inside the head: wall, cut and connection.
 * All lengths are real millimetres and never scale with the head.
 */
export interface Structure {
  /** Wall at the sides, and at the front, back, top and bottom. */
  a1: number;
  a2: number;
  /** Shift of the cutting plane along its normal, toward the cap. */
  offset: number;
  /** Extra tilt of the cutting plane in degrees. Positive raises the back edge. */
  tilt: number;
  /** The user has accepted the cut, so the connection gets built. */
  confirmed: boolean;
  /** Radius of the magnet seat. The latch recess (r3) always equals it. */
  r2: number;
  /** Width of the blend between seat and inner wall. */
  s: number;
  /** Magnet radius, thickness and radial gap. */
  r1: number;
  h1: number;
  c1: number;
  /** Height of the latch and its radial gap. */
  h2: number;
  c2: number;
}

export type StructureKey = Exclude<keyof Structure, 'confirmed'>;

/** Thinnest wall that the connection may leave anywhere. */
export const WALL_MM = 1.4;
/** A wall between this and WALL_MM only gets a warning. */
export const THIN_MM = 1;
/** Rounding of the latch's leading edge. */
export const FILLET_MM = 0.5;
/** Space between the latch's end and the bottom of its recess, and so between the magnets. */
export const LATCH_CLEARANCE_MM = 0.1;

/** Default parameters by doll size. Add an entry here for another size. */
export const PRESETS = {
  quarter: {
    nameZh: '特四头模',
    values: { a1: 4.5, a2: 6, offset: 0, tilt: 0, confirmed: false, r2: 4.5, s: 1, r1: 3, h1: 3, c1: 0.1, h2: 1.5, c2: 0.1 },
  },
} satisfies Record<string, { nameZh: string; values: Structure }>;

export const DEFAULT_STRUCTURE: Structure = PRESETS.quarter.values;

export const STRUCTURE_LABELS: Record<StructureKey, string> = {
  a1: '左右壁厚 a1', a2: '前后壁厚 a2', offset: '位置偏移', tilt: '倾斜角度', r2: '磁铁座半径 r2', s: '接缝平滑度 s',
  r1: '磁铁半径 r1', h1: '磁铁厚度 h1', c1: '组装间隙 c1', h2: '凸出高度 h2', c2: '组装间隙 c2',
};

export interface Limit {
  value: number;
  /** The other parameters that set this limit. */
  by: StructureKey[];
}

const EPS = 1e-6;
/** Drops the noise of decimal arithmetic, so that 3 + 0.1 + 1.4 equals 4.5. */
const tidy = (x: number): number => Math.round(x / EPS) * EPS;
const fixed = (value: number): Limit => ({ value, by: [] });

/** The range one parameter may take while all others keep their value. */
export function limits(key: StructureKey, p: Structure): { min: Limit; max: Limit } {
  const most = (...all: Limit[]): Limit => all.reduce((a, b) => (b.value > a.value ? b : a));
  const at = (value: number, ...by: StructureKey[]): Limit => ({ value: Math.round(value * 1e4) / 1e4, by });
  switch (key) {
    case 'a1': return { min: fixed(3), max: at(p.a2, 'a2') };
    case 'a2': return { min: most(at(p.a1, 'a1'), at(p.r2 + p.c2 + WALL_MM, 'r2', 'c2')), max: fixed(12) };
    case 'offset': return { min: fixed(-10), max: fixed(10) };
    case 'tilt': return { min: fixed(-15), max: fixed(15) };
    case 'r2': return { min: at(p.r1 + p.c1 + WALL_MM, 'r1', 'c1'), max: at(p.a2 - p.c2 - WALL_MM, 'a2', 'c2') };
    case 's': return { min: fixed(0), max: fixed(2) };
    case 'r1': return { min: fixed(1), max: at(p.r2 - p.c1 - WALL_MM, 'r2', 'c1') };
    case 'h1': return { min: fixed(1), max: fixed(5) };
    case 'c1': return { min: fixed(0), max: at(p.r2 - p.r1 - WALL_MM, 'r2', 'r1') };
    case 'h2': return { min: fixed(1), max: fixed(2.5) };
    case 'c2': return { min: fixed(0), max: at(p.a2 - p.r2 - WALL_MM, 'a2', 'r2') };
  }
}

export const STRUCTURE_KEYS = Object.keys(STRUCTURE_LABELS) as StructureKey[];

/** The first parameter outside its range, or null. Used on files from outside. */
export function structureError(p: Structure): string | null {
  for (const key of STRUCTURE_KEYS) {
    const { min, max } = limits(key, p);
    if (tidy(p[key]) < min.value - EPS || tidy(p[key]) > max.value + EPS) {
      return `${STRUCTURE_LABELS[key]} ${p[key]} 超出范围 ${min.value}–${max.value}`;
    }
  }
  return null;
}
