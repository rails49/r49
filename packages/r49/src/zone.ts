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
