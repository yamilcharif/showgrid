/**
 * Truck loading: road cases placed on the floor of a truck seen from above, stacked where they overlap.
 * Everything is in inches. x runs from the front wall (behind the cab) to the doors, y across the width, z up.
 */

export interface TruckSize {
  /** "16", "21", "26", "53" or "custom" */
  key: string;
  l: number;
  w: number;
  h: number;
  /** most it should carry, in pounds; 0 when unknown */
  payload?: number;
  /** a low bar across the truck (a door header, a load bar): the height under it, how far it is from the doors and how deep */
  bar?: LowBar | null;
}

export interface LowBar {
  clear: number;
  from: number;
  depth: number;
}

/** Usual inside dimensions; trucks vary, so the planner lets you change them. */
export const TRUCKS: TruckSize[] = [
  { key: "16", l: 192, w: 90, h: 90, payload: 3500 },
  { key: "21", l: 252, w: 96, h: 96, payload: 5500 },
  { key: "26", l: 312, w: 98, h: 99, payload: 10000 },
  { key: "53", l: 630, w: 100, h: 108, payload: 44000 },
];

export interface CaseType {
  id: string;
  name: string;
  l: number;
  w: number;
  h: number;
  /** pounds, case and contents */
  wt?: number;
  /** the department it belongs to (lighting, audio…), whose color it takes */
  group?: string | null;
  qty: number;
  color: string;
}

export interface Placed {
  uid: string;
  type: string;
  x: number;
  y: number;
  z: number;
  /** turned 90°: length runs across the truck */
  rot: boolean;
  /** tipped over: 90° stands it on its end (length becomes height), 180° is upside down (wheels up) */
  tilt?: 0 | 90 | 180;
}

export const CASE_COLORS = ["#e4572e", "#4c9be8", "#f2c14e", "#59c9a5", "#b07fe0", "#ff8fab", "#90be6d", "#f3a712", "#5dd9c1", "#c9ada7"];

/** Common road cases, to start from. Sizes are typical; edit them to match yours. */
export const CASE_PRESETS: Omit<CaseType, "id" | "qty" | "color">[] = [
  { name: "Moving head 2-way", l: 47, w: 24, h: 35, wt: 170 },
  { name: "Console case", l: 66, w: 38, h: 22, wt: 190 },
  { name: "Truss 10' (12\" box)", l: 120, w: 12, h: 12, wt: 50 },
  { name: "Motor case 1T", l: 24, w: 24, h: 30, wt: 150 },
  { name: "Cable trunk", l: 48, w: 24, h: 30, wt: 250 },
  { name: "Power distro", l: 30, w: 24, h: 46, wt: 300 },
  { name: "LED wall case (6 panels)", l: 44, w: 28, h: 46, wt: 290 },
  { name: "Speaker cart", l: 56, w: 30, h: 48, wt: 450 },
];

/**
 * Plans used to open with three sample cases, which stayed on as if they were yours. Takes out the ones never touched
 * or loaded: same name, size, weight and quantity as the sample.
 */
export function dropSamples<T extends Pick<TruckPlan, "types" | "placed" | "fleet">>(plan: T, names: readonly string[]): T {
  const used = new Set([...plan.placed, ...(plan.fleet ?? []).flatMap((f) => f.placed)].map((p) => p.type));
  const sample = (ty: CaseType) =>
    !used.has(ty.id) &&
    !ty.group &&
    CASE_PRESETS.slice(0, 3).some((p, i) => (ty.name === p.name || ty.name === names[i]) && ty.l === p.l && ty.w === p.w && ty.h === p.h && ty.wt === p.wt && ty.qty === [8, 1, 6][i]);
  return plan.types.some(sample) ? { ...plan, types: plan.types.filter((ty) => !sample(ty)) } : plan;
}

/** Footprint of a placed case on the floor plan. */
export function footprint(p: Placed, t: CaseType) {
  // standing on its end, the length becomes the height
  const up = p.tilt === 90;
  const l = up ? t.h : t.l;
  return { x: p.x, y: p.y, l: p.rot ? t.w : l, w: p.rot ? l : t.w, h: up ? t.l : t.h };
}

const overlaps = (a: { x: number; y: number; l: number; w: number }, b: { x: number; y: number; l: number; w: number }) =>
  a.x < b.x + b.l - 0.01 && b.x < a.x + a.l - 0.01 && a.y < b.y + b.w - 0.01 && b.y < a.y + a.w - 0.01;

type Rect = { x: number; y: number; l: number; w: number };
/** A case already in place: its footprint, and the height of its bottom and its top. */
type Box = Rect & { h: number; z: number; top: number };

const boxesOf = (placed: Placed[], types: Map<string, CaseType>, skip?: string): Box[] =>
  placed.flatMap((p) => {
    const t = types.get(p.type);
    if (!t || p.uid === skip) return [];
    const f = footprint(p, t);
    return [{ ...f, z: p.z, top: p.z + f.h }];
  });

const topUnder = (f: Rect, boxes: Box[]) => boxes.reduce((z, b) => (b.top > z && overlaps(f, b) ? b.top : z), 0);

/** Cases this close in height (inches) carry a case across them together. */
const LEVEL = 1;
/** How much of a case what it rests on has to span: the rest may hang over an edge. */
const HELD = 0.7;

/**
 * Whether a case resting at height z is really held up. What counts is the area its supports span (their outline), so a
 * truss across two cases is held by its ends, and a case with only a corner on another one is not.
 */
function held(f: Rect, z: number, boxes: Box[]) {
  if (z <= 0.01) return true;
  const pts: [number, number][] = [];
  for (const b of boxes) {
    if (b.top > z + 0.01 || b.top < z - LEVEL || !overlaps(f, b)) continue;
    const x0 = Math.max(f.x, b.x);
    const x1 = Math.min(f.x + f.l, b.x + b.l);
    const y0 = Math.max(f.y, b.y);
    const y1 = Math.min(f.y + f.w, b.y + b.w);
    pts.push([x0, y0], [x1, y0], [x0, y1], [x1, y1]);
  }
  if (!pts.length) return false;
  // the outline around every contact (convex hull), and its area
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: [number, number][]) => {
    const out: [number, number][] = [];
    for (const p of list) {
      while (out.length > 1) {
        const [a, b] = [out[out.length - 2], out[out.length - 1]];
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        out.pop();
      }
      out.push(p);
    }
    return out.slice(0, -1);
  };
  const hull = [...half(pts), ...half([...pts].reverse())];
  const area = Math.abs(hull.reduce((a, p, i) => a + p[0] * hull[(i + 1) % hull.length][1] - hull[(i + 1) % hull.length][0] * p[1], 0)) / 2;
  return area >= HELD * f.l * f.w;
}

/**
 * Where a case put down at f comes to rest: right there if the floor or the cases under it hold it, else the nearest
 * place that does (beside the case it was touching, or squarely on top). Null when nothing in the truck holds it.
 */
function rest(f: Rect & { h: number }, boxes: Box[], truck: TruckSize): { x: number; y: number; z: number } | null {
  const z0 = topUnder(f, boxes);
  const inside = f.x + f.l <= truck.l + 0.01 && f.y + f.w <= truck.w + 0.01;
  if (inside && held(f, z0, boxes)) return { x: f.x, y: f.y, z: z0 };
  const line = (v: number, size: number, max: number, edges: number[]) =>
    [...new Set([v, 0, max - size, ...edges].map((c) => Math.round(c * 1000) / 1000))]
      .filter((c) => c >= 0 && c + size <= max + 0.01)
      .map((c) => ({ c, d: Math.abs(c - v) }))
      .sort((a, b) => a.d - b.d);
  const xs = line(f.x, f.l, truck.l, boxes.flatMap((b) => [b.x, b.x + b.l, b.x - f.l, b.x + b.l - f.l]));
  const ys = line(f.y, f.w, truck.w, boxes.flatMap((b) => [b.y, b.y + b.w, b.y - f.w, b.y + b.w - f.w]));
  let best: { x: number; y: number; z: number } | null = null;
  let far = Infinity;
  for (const x of xs) {
    if (x.d >= far) break;
    for (const y of ys) {
      const d = Math.hypot(x.d, y.d);
      if (d >= far) break;
      const g = { ...f, x: x.c, y: y.c };
      const z = topUnder(g, boxes);
      if (tooHigh(g, z, truck) || !held(g, z, boxes)) continue;
      best = { x: x.c, y: y.c, z };
      far = d;
    }
  }
  return best;
}

/**
 * Gravity: every case rests on the floor or on the highest case under it. Cases are settled from the bottom up,
 * so one dropped on top of a stack (given a high z) lands on it, and taking a case out lets the ones above come down.
 * Given the truck, a case left without enough under it is also moved to the nearest place that holds it. Without it
 * (while a size is being typed) nothing moves sideways: `looseCases` tells which ones hang.
 */
export function settle(placed: Placed[], types: Map<string, CaseType>, truck?: TruckSize): Placed[] {
  const order = [...placed].sort((a, b) => a.z - b.z);
  const boxes: Box[] = [];
  const at = new Map<string, { x: number; y: number; z: number }>();
  for (const p of order) {
    const t = types.get(p.type);
    if (!t) continue;
    const f = footprint(p, t);
    const to = (truck && rest(f, boxes, truck)) ?? { x: p.x, y: p.y, z: topUnder(f, boxes) };
    at.set(p.uid, to);
    boxes.push({ ...f, ...to, top: to.z + f.h });
  }
  return placed.filter((p) => at.has(p.uid)).map((p) => ({ ...p, ...at.get(p.uid)! }));
}

/** Where a dragged case would end up if dropped here, or null when nothing would hold it. */
export function landing(f: Rect & { h: number }, truck: TruckSize, placed: Placed[], types: Map<string, CaseType>) {
  return rest(f, boxesOf(placed, types), truck);
}

/** The load with one case turned or tipped where it stands, or null when it has no room for that. */
export function turned(placed: Placed[], types: Map<string, CaseType>, truck: TruckSize, id: string, change: Partial<Pick<Placed, "rot" | "tilt">>): Placed[] | null {
  const p = placed.find((x) => x.uid === id);
  const t = p && types.get(p.type);
  if (!p || !t) return null;
  const at = snap(footprint({ ...p, ...change }, t), truck, placed, types, id, 0);
  // a hair higher: it gives way to its neighbours, and still goes in before the cases on top of it
  const next = settle(placed.map((x) => (x.uid === id ? { ...x, ...change, ...at, z: x.z + 0.001 } : x)), types, truck);
  const q = next.find((x) => x.uid === id)!;
  const f = footprint(q, t);
  const fits = f.x + f.l <= truck.l + 0.01 && f.y + f.w <= truck.w + 0.01;
  // nor may it leave the cases it was holding in the air
  return fits && held(f, q.z, boxesOf(next, types, id)) && looseCases(next, types).size <= looseCases(placed, types).size ? next : null;
}

/** How many places are tried in each direction when a group does not fit where it was dropped. */
const TRIES = 250;

/**
 * The load with several cases moved together, keeping their places relative to each other, or null when they fit nowhere.
 * They land where they are dropped (lined up with walls and cases nearby) if everything under them holds each one, else
 * at the nearest place that does.
 */
export function moveGroup(placed: Placed[], types: Map<string, CaseType>, truck: TruckSize, ids: ReadonlySet<string>, dx: number, dy: number): Placed[] | null {
  const group = placed.filter((p) => ids.has(p.uid) && types.has(p.type)).sort((a, b) => a.z - b.z);
  if (!group.length) return placed;
  // the ones they were holding come down first
  const others = settle(placed.filter((p) => !ids.has(p.uid)), types, truck);
  const under = boxesOf(others, types);
  const feet = group.map((p) => footprint(p, types.get(p.type)!));
  const x0 = Math.min(...feet.map((f) => f.x));
  const y0 = Math.min(...feet.map((f) => f.y));
  const all = { x: x0 + dx, y: y0 + dy, l: Math.max(...feet.map((f) => f.x + f.l)) - x0, w: Math.max(...feet.map((f) => f.y + f.w)) - y0 };
  if (all.l > truck.l + 0.01 || all.w > truck.w + 0.01) return null;

  /** Each one's height with the group's corner at (x, y), or null when one of them would hang (or hit the ceiling). */
  const put = (x: number, y: number, low: boolean): number[] | null => {
    const boxes = [...under];
    const zs: number[] = [];
    for (const f0 of feet) {
      const f = { ...f0, x: f0.x - x0 + x, y: f0.y - y0 + y };
      const z = topUnder(f, boxes);
      if (!held(f, z, boxes) || (low && tooHigh(f, z, truck))) return null;
      zs.push(z);
      boxes.push({ ...f, z, top: z + f.h });
    }
    return zs;
  };

  const at = snap(all, truck, others, types);
  let best = { ...at, zs: put(at.x, at.y, false) };
  if (!best.zs) {
    const line = (v: number, max: number, edges: number[]) =>
      [...new Set([v, 0, max, ...edges].map((c) => Math.round(c * 1000) / 1000))]
        .filter((c) => c >= 0 && c <= max + 0.01)
        .map((c) => ({ c, d: Math.abs(c - v) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, TRIES);
    // every way one of the group can sit against, or line up with, a case that stays
    const xs = line(at.x, truck.l - all.l, feet.flatMap((f) => under.flatMap((b) => [b.x, b.x + b.l, b.x - f.l, b.x + b.l - f.l].map((v) => v - (f.x - x0)))));
    const ys = line(at.y, truck.w - all.w, feet.flatMap((f) => under.flatMap((b) => [b.y, b.y + b.w, b.y - f.w, b.y + b.w - f.w].map((v) => v - (f.y - y0)))));
    let far = Infinity;
    for (const x of xs) {
      if (x.d >= far) break;
      for (const y of ys) {
        const d = Math.hypot(x.d, y.d);
        if (d >= far) break;
        const zs = put(x.c, y.c, true);
        if (!zs) continue;
        best = { x: x.c, y: y.c, zs };
        far = d;
      }
    }
  }
  if (!best.zs) return null;
  const moved = group.map((p, i) => ({ ...p, x: feet[i].x - x0 + best.x, y: feet[i].y - y0 + best.y, z: best.zs![i] }));
  return [...others, ...moved];
}

/**
 * The load centered between the side walls. It goes row by row: cases that share any length of the truck (side by side
 * or stacked) move together, so nothing bumps into anything or loses what holds it. Front to back nothing moves.
 */
export function centered(placed: Placed[], types: Map<string, CaseType>, truck: TruckSize): Placed[] {
  const items = placed
    .flatMap((p) => {
      const t = types.get(p.type);
      return t ? [{ uid: p.uid, f: footprint(p, t) }] : [];
    })
    .sort((a, b) => a.f.x - b.f.x);
  const rows: { end: number; items: typeof items }[] = [];
  for (const it of items) {
    const row = rows[rows.length - 1];
    if (row && it.f.x < row.end - 0.01) {
      row.items.push(it);
      row.end = Math.max(row.end, it.f.x + it.f.l);
    } else rows.push({ end: it.f.x + it.f.l, items: [it] });
  }
  const shift = new Map<string, number>();
  for (const row of rows) {
    const lo = Math.min(...row.items.map((i) => i.f.y));
    const hi = Math.max(...row.items.map((i) => i.f.y + i.f.w));
    const by = (truck.w - (hi - lo)) / 2 - lo;
    // wider than the truck: left alone
    if (hi - lo <= truck.w && Math.abs(by) > 0.05) for (const i of row.items) shift.set(i.uid, by);
  }
  return shift.size ? placed.map((p) => (shift.has(p.uid) ? { ...p, y: p.y + shift.get(p.uid)! } : p)) : placed;
}

/** The cases without enough under them, by uid: from a plan saved before this was checked, or after a size changed. */
export function looseCases(placed: Placed[], types: Map<string, CaseType>): Set<string> {
  const out = new Set<string>();
  for (const p of placed) {
    const t = types.get(p.type);
    if (t && !held(footprint(p, t), p.z, boxesOf(placed, types, p.uid))) out.add(p.uid);
  }
  return out;
}

/** The height a case would rest at here: the top of whatever is under it. */
export function restingZ(f: Rect, placed: Placed[], types: Map<string, CaseType>, skip?: string) {
  return topUnder(f, boxesOf(placed, types, skip));
}

/** Keeps a case inside the walls and pulls its edges onto nearby walls and case edges, so rows line up. */
export function snap(
  f: { x: number; y: number; l: number; w: number },
  truck: TruckSize,
  placed: Placed[],
  types: Map<string, CaseType>,
  skip?: string,
  reach = 4,
) {
  const xs = [0, truck.l - f.l];
  const ys = [0, truck.w - f.w];
  for (const p of placed) {
    const t = types.get(p.type);
    if (!t || p.uid === skip) continue;
    const g = footprint(p, t);
    xs.push(g.x + g.l, g.x - f.l, g.x);
    ys.push(g.y + g.w, g.y - f.w, g.y);
  }
  const near = (v: number, cands: number[]) => {
    let best = Math.round(v);
    let d = reach;
    for (const c of cands) if (Math.abs(c - v) < d) [best, d] = [c, Math.abs(c - v)];
    return best;
  };
  const clamp = (v: number, max: number) => Math.min(Math.max(0, v), Math.max(0, max));
  return { x: clamp(near(f.x, xs), truck.l - f.l), y: clamp(near(f.y, ys), truck.w - f.w) };
}

/**
 * A place for one more case without dragging it: the first free spot on the floor from the front, turned if that is
 * the only way it fits, else on top of a stack that leaves room under the ceiling. Null when it fits nowhere.
 */
export function findSpot(t: CaseType, truck: TruckSize, placed: Placed[], types: Map<string, CaseType>) {
  const boxes = placed.flatMap((p) => {
    const ty = types.get(p.type);
    return ty ? [footprint(p, ty)] : [];
  });
  const xs = [...new Set([0, ...boxes.map((b) => b.x + b.l), ...boxes.map((b) => b.x)])].sort((a, b) => a - b);
  const ys = [...new Set([0, ...boxes.map((b) => b.y + b.w), ...boxes.map((b) => b.y)])].sort((a, b) => a - b);
  let best: { x: number; y: number; z: number; rot: boolean } | null = null;
  for (const rot of [false, true]) {
    const l = rot ? t.w : t.l;
    const w = rot ? t.l : t.w;
    for (const x of xs)
      for (const y of ys) {
        if (x + l > truck.l + 0.01 || y + w > truck.w + 0.01) continue;
        const f = { x, y, l, w, h: t.h };
        const z = restingZ(f, placed, types);
        if (tooHigh(f, z, truck)) continue;
        if (z > 0) {
          // on a stack only when one case holds all of it
          const whole = boxes.some((b, i) => Math.abs(placed[i].z + b.h - z) < 0.01 && b.x <= x + 0.01 && b.y <= y + 0.01 && b.x + b.l >= x + l - 0.01 && b.y + b.w >= y + w - 0.01);
          if (!whole) continue;
        }
        if (!best || (z > 0 ? 1 : 0) < (best.z > 0 ? 1 : 0) || ((z > 0) === (best.z > 0) && (x < best.x - 0.01 || (Math.abs(x - best.x) < 0.01 && y < best.y - 0.01)))) best = { x, y, z, rot };
      }
  }
  return best;
}

/** The ceiling over a case: the truck's height, or the clearance under the low bar where the case reaches it. */
export function ceilingOver(f: { x: number; l: number }, truck: TruckSize) {
  const b = truck.bar;
  if (!b) return truck.h;
  const x0 = truck.l - b.from - b.depth;
  const x1 = truck.l - b.from;
  return f.x < x1 - 0.01 && x0 < f.x + f.l - 0.01 ? Math.min(truck.h, b.clear) : truck.h;
}

/** Whether a case at height z hits the ceiling or the low bar. */
export const tooHigh = (f: { x: number; l: number; h: number }, z: number, truck: TruckSize) => z + f.h > ceilingOver(f, truck) + 0.01;

/** Space the low bar takes away, in cubic inches. */
export const barLoss = (truck: TruckSize) => (truck.bar ? Math.max(0, truck.bar.depth) * truck.w * Math.max(0, truck.h - truck.bar.clear) : 0);

export function stats(truck: TruckSize, placed: Placed[], types: Map<string, CaseType>) {
  let floor = 0;
  let vol = 0;
  let depth = 0;
  let tooTall = 0;
  let weight = 0;
  let front = 0;
  for (const p of placed) {
    const t = types.get(p.type);
    if (!t) continue;
    const f = footprint(p, t);
    if (p.z === 0) floor += f.l * f.w;
    vol += f.l * f.w * f.h;
    depth = Math.max(depth, f.x + f.l);
    if (tooHigh(f, p.z, truck)) tooTall++;
    weight += t.wt ?? 0;
    if (f.x + f.l / 2 < truck.l / 2) front += t.wt ?? 0;
  }
  return {
    floor: floor / (truck.l * truck.w),
    // of the space you can actually use: the truck minus what the low bar takes
    volume: vol / Math.max(1, truck.l * truck.w * truck.h - barLoss(truck)),
    lost: barLoss(truck),
    /** how far from the front wall the load reaches */
    depth,
    tooTall,
    /** pounds in the truck, and the share of it in the front half */
    weight,
    frontShare: weight ? front / weight : 0,
    over: truck.payload ? Math.max(0, weight - truck.payload) : 0,
  };
}

/** 1,250 lb, or 567 kg in metric. */
export function fmtWeight(lb: number, metric: boolean) {
  return metric ? `${Math.round(lb * 0.4536).toLocaleString("en-US")} kg` : `${Math.round(lb).toLocaleString("en-US")} lb`;
}

/**
 * The order cases go in: front of the truck first, and a case only after the cases it sits on.
 * Returns placed uids in loading order.
 */
export function loadOrder(placed: Placed[], types: Map<string, CaseType>): string[] {
  const items = placed
    .map((p) => ({ p, f: footprint(p, types.get(p.type)!) }))
    .filter((x) => x.f)
    .sort((a, b) => Math.round(a.f.x / 12) - Math.round(b.f.x / 12) || a.p.z - b.p.z || a.f.y - b.f.y);
  const below = (a: (typeof items)[number]) =>
    items.filter((b) => b !== a && b.p.z + b.f.h <= a.p.z + 0.01 && overlaps(a.f, b.f)).map((b) => b.p.uid);
  const done = new Set<string>();
  const out: string[] = [];
  while (out.length < items.length) {
    const next = items.find((a) => !done.has(a.p.uid) && below(a).every((u) => done.has(u)));
    if (!next) break;
    done.add(next.p.uid);
    out.push(next.p.uid);
  }
  return out;
}

export type Zone = "front" | "mid" | "back";
export type Side = "driver" | "center" | "passenger";

/**
 * Where a case goes, in words a crew can follow: a third of the truck, a side, and floor or stack level.
 * y = 0 is the passenger side, y = width the driver side (US trucks, cab facing forward).
 */
export function position(p: Placed, t: CaseType, truck: TruckSize, placed: Placed[], types: Map<string, CaseType>) {
  const f = footprint(p, t);
  const cx = (f.x + f.l / 2) / truck.l;
  const cy = (f.y + f.w / 2) / truck.w;
  const zone: Zone = cx < 1 / 3 ? "front" : cx < 2 / 3 ? "mid" : "back";
  const side: Side = cy < 0.36 ? "passenger" : cy > 0.64 ? "driver" : "center";
  // the stack level: 1 on the floor, then one more for every case it rests on
  let level = 1;
  let on: string | null = null;
  let cur = { p, f };
  for (let guard = 0; cur.p.z > 0 && guard < 20; guard++) {
    const under = placed
      .filter((q) => q.uid !== cur.p.uid)
      .map((q) => ({ p: q, f: footprint(q, types.get(q.type)!) }))
      .find((q) => Math.abs(q.p.z + q.f.h - cur.p.z) < 0.01 && overlaps(cur.f, q.f));
    if (!under) break;
    if (level === 1) on = under.p.uid;
    level++;
    cur = under;
  }
  return { zone, side, level, on, tilt: p.tilt ?? 0 };
}

/** 98 → 8' 2"; in metric, 98 → 249 cm. */
export function fmtLen(inches: number, metric: boolean) {
  if (metric) return `${Math.round(inches * 2.54)} cm`;
  const ft = Math.floor(Math.round(inches) / 12);
  const inch = Math.round(inches) - ft * 12;
  return ft ? `${ft}'${inch ? ` ${inch}"` : ""}` : `${inch}"`;
}

/** Everything the truck planner keeps: the truck, the case list and where each case sits. */
export interface TruckPlan {
  truck: TruckSize;
  types: CaseType[];
  placed: Placed[];
  metric: boolean;
  /** case #1 at the doors (first out) rather than at the front (first in) */
  fromDoors?: boolean;
  /** your logo, printed on the plan and the case labels */
  logo?: string | null;
  /** departments: lighting, audio, video, rigging… each with its color */
  groups?: Group[];
  /**
   * Every truck of the tour (Truck 1, Truck 2…), sharing the case list. `truck` and `placed` above are the one open in
   * the planner, kept live; its entry here (at `cur`) is refreshed when another truck is opened. Missing on one-truck plans.
   */
  fleet?: FleetTruck[];
  cur?: number;
  /** printing one truck of several: its name ("Truck 2"), shown on the plan and the labels */
  truckLabel?: string;
}

export interface FleetTruck {
  id: string;
  /** what the crew calls it; empty shows as "Truck 2" */
  name: string;
  truck: TruckSize;
  placed: Placed[];
}

/** Every truck of the plan, the open one up to date. A plan without a fleet is one truck. */
export function fleetOf(plan: TruckPlan): FleetTruck[] {
  const list = plan.fleet?.length ? plan.fleet : [{ id: "t1", name: "", truck: plan.truck, placed: plan.placed }];
  const cur = Math.min(Math.max(0, plan.cur ?? 0), list.length - 1);
  return list.map((f, i) => (i === cur ? { ...f, truck: plan.truck, placed: plan.placed } : f));
}

/** The plan with another truck open in the planner. */
export function openTruck(plan: TruckPlan, i: number): TruckPlan {
  const fleet = fleetOf(plan);
  const f = fleet[i];
  return f ? { ...plan, fleet, cur: i, truck: f.truck, placed: f.placed } : plan;
}

/** A truck's name: the one typed, or "Truck 2". */
export const truckName = (f: Pick<FleetTruck, "name">, i: number, word: string) => f.name.trim() || `${word} ${i + 1}`;

/**
 * How many trucks of the plan's size the whole case list takes: by space, since cases never fill a truck (about 70% of
 * it, after the low bar), and by weight. A rough count to plan with, not a load plan for each truck.
 */
export function trucksNeeded(plan: TruckPlan) {
  const { truck, types } = plan;
  const cases = types.reduce((a, t) => a + Math.max(0, t.qty), 0);
  const vol = types.reduce((a, t) => a + Math.max(0, t.qty) * t.l * t.w * t.h, 0);
  const weight = types.reduce((a, t) => a + Math.max(0, t.qty) * (t.wt ?? 0), 0);
  const usable = Math.max(1, (truck.l * truck.w * truck.h - barLoss(truck)) * 0.7);
  const byVolume = Math.ceil(vol / usable);
  const byWeight = truck.payload ? Math.ceil(weight / truck.payload) : 0;
  // trucks set up in the planner (Truck 1, Truck 2…) count as they are
  const fleet = plan.fleet?.length ?? 0;
  const n = fleet > 1 ? fleet : Math.max(cases ? 1 : 0, byVolume, byWeight);
  return { n, cases, size: truck.key, byWeight: fleet <= 1 && byWeight > byVolume };
}

/** Case numbers: load order from the front, or counted from the doors (#1 comes out first). */
export function caseNumbers(placed: Placed[], types: Map<string, CaseType>, fromDoors: boolean) {
  const order = loadOrder(placed, types);
  return new Map(order.map((uid, i) => [uid, fromDoors ? order.length - i : i + 1]));
}

export interface Group {
  id: string;
  name: string;
  color: string;
}

/** The usual departments, to start from. */
export const GROUP_PRESETS: Omit<Group, "id">[] = [
  { name: "Lighting", color: "#e53935" },
  { name: "Audio", color: "#1e88e5" },
  { name: "Video", color: "#43a047" },
  { name: "Rigging", color: "#fdd835" },
  { name: "Power", color: "#fb8c00" },
  { name: "Backline", color: "#8e24aa" },
  { name: "Staging", color: "#6d4c41" },
];

/** Per department: cases loaded and listed, weight, and space taken, for the load summary. */
export function groupSummary(plan: TruckPlan) {
  const types = new Map(plan.types.map((x) => [x.id, x]));
  const rows = [...(plan.groups ?? []), { id: "", name: "", color: "#9e9e9e" }].map((g) => ({ ...g, loaded: 0, listed: 0, weight: 0, volume: 0 }));
  const of = (groupId: string | null | undefined) => rows.find((r) => r.id === (groupId ?? "")) ?? rows[rows.length - 1];
  for (const ty of plan.types) of(ty.group).listed += ty.qty;
  for (const p of plan.placed) {
    const ty = types.get(p.type);
    if (!ty) continue;
    const r = of(ty.group);
    r.loaded++;
    r.weight += ty.wt ?? 0;
    r.volume += ty.l * ty.w * ty.h;
  }
  return rows.filter((r) => r.listed || r.loaded);
}
