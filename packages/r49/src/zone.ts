import type { ExclusionZone, Point } from './manifest.schema.ts';

/**
 * Whether `at` is in one of `zones`, as FORMAT.md § Exclusion zone defines
 * it: a point on an edge or a vertex is in, and so is a point the polygon
 * winds around any number of times but zero.
 */
export function inExclusionZone(zones: readonly ExclusionZone[], at: Point): boolean {
  return zones.some(({ points }) => {
    let winding = 0;
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      // The sign says which side of the line through a and b `at` is on; 0 is on it.
      const side = (b.x - a.x) * (at.y - a.y) - (at.x - a.x) * (b.y - a.y);
      if (side === 0 && between(a.x, at.x, b.x) && between(a.y, at.y, b.y)) return true;
      if (a.y <= at.y && b.y > at.y && side > 0) winding++;
      else if (a.y > at.y && b.y <= at.y && side < 0) winding--;
    }
    return winding !== 0;
  });
}

function between(a: number, v: number, b: number): boolean {
  return Math.min(a, b) <= v && v <= Math.max(a, b);
}

/** Two crossings of a span closer than this, in pixels, are one that rounding put at two places. */
const ROUNDING_PX = 1e-6;

/**
 * The parts of the span from `p0` to `p1` that are in none of `zones`, in
 * order and direction from `p0` to `p1`. Empty when the whole span is in a
 * zone, and the span itself, with its exact ends, when no part of it is.
 */
export function spansOutsideZones(
  zones: readonly ExclusionZone[],
  p0: Point,
  p1: Point,
): { p0: Point; p1: Point }[] {
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const length = Math.hypot(dx, dy);
  if (length <= ROUNDING_PX) return inExclusionZone(zones, p0) ? [] : [{ p0, p1 }];

  // Places on the span are fractions of its length.
  const at = (t: number): Point =>
    t === 0 ? p0 : t === 1 ? p1 : { x: p0.x + t * dx, y: p0.y + t * dy };
  const place = (p: Point) => ((p.x - p0.x) * dx + (p.y - p0.y) * dy) / length ** 2;
  const side = (p: Point) => dx * (p.y - p0.y) - dy * (p.x - p0.x);

  const crossings: number[] = [];
  for (const { points } of zones) {
    points.forEach((a, i) => {
      const b = points[(i + 1) % points.length];
      const [sideA, sideB] = [side(a), side(b)];
      if (sideA === 0) crossings.push(place(a));
      if (sideA * sideB < 0) {
        const t = sideA / (sideA - sideB);
        crossings.push(place({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) }));
      }
    });
  }
  const cuts = [0];
  for (const t of crossings.sort((a, b) => a - b)) {
    if ((t - cuts.at(-1)!) * length > ROUNDING_PX && (1 - t) * length > ROUNDING_PX) cuts.push(t);
  }
  cuts.push(1);

  const parts: { from: number; to: number }[] = [];
  for (let i = 1; i < cuts.length; i++) {
    const [from, to] = [cuts[i - 1], cuts[i]];
    if (inExclusionZone(zones, at((from + to) / 2))) continue;
    const last = parts.at(-1);
    if (last?.to === from) last.to = to;
    else parts.push({ from, to });
  }
  return parts.map(part => ({ p0: at(part.from), p1: at(part.to) }));
}
