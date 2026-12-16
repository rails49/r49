import type { Point, Track, TrackNode } from './manifest.schema.ts';

/**
 * The cubic Bézier between two consecutive nodes of a track: from `p0` to
 * `p1`, with control points `c0` and `c1`. FORMAT.md § Node defines it.
 */
export interface Segment {
  readonly p0: Point;
  readonly c0: Point;
  readonly c1: Point;
  readonly p1: Point;
}

/** The point on a set of tracks nearest a given one, from {@link nearestOnTrack}. */
export interface NearestPoint {
  /** The index of the track the point is on. */
  readonly track: number;
  /**
   * The point's place on that track: from 0 at its first node to one less
   * than its number of nodes at its last. The whole part is the segment, the
   * fraction its `t`. FORMAT.md § A place on a track.
   */
  readonly along: number;
  readonly point: Point;
  /** The direction the track runs at the point, in radians, in (−π, π]. */
  readonly heading: number;
  /** From the given point to `point`, in image pixels. */
  readonly distance: number;
}

/**
 * `angle`, in radians, brought into (−π, π]. Any finite number goes in;
 * angles that differ by a multiple of 2π come out the same. FORMAT.md § Node.
 */
export function wrapAngle(angle: number): number {
  const wrapped = angle - 2 * Math.PI * Math.floor((angle + Math.PI) / (2 * Math.PI));
  return wrapped === -Math.PI ? Math.PI : wrapped;
}

/**
 * The curve from node `a` to node `b`, as FORMAT.md § Node defines it: each
 * control point lies along its node's heading, at `d / (3 · cos²(φ / 4))`,
 * with `d` the distance from `a` to `b` and `φ` the turn brought into (−π, π].
 */
export function segment(a: TrackNode, b: TrackNode): Segment {
  const d = norm(b.x - a.x, b.y - a.y);
  const h = d / (3 * Math.cos(wrapAngle(b.heading - a.heading) / 4) ** 2);
  return {
    p0: { x: a.x, y: a.y },
    c0: { x: a.x + h * Math.cos(a.heading), y: a.y + h * Math.sin(a.heading) },
    c1: { x: b.x - h * Math.cos(b.heading), y: b.y - h * Math.sin(b.heading) },
    p1: { x: b.x, y: b.y },
  };
}

/** The point on `s` at `t` in [0, 1]: `p0` at 0, `p1` at 1. FORMAT.md § Node. */
export function pointAt(s: Segment, t: number): Point {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return {
    x: a * s.p0.x + b * s.c0.x + c * s.c1.x + d * s.p1.x,
    y: a * s.p0.y + b * s.c0.y + c * s.c1.y + d * s.p1.y,
  };
}

/**
 * The direction `s` runs at `t` in [0, 1], in radians, in (−π, π]: the
 * direction of the curve's derivative. FORMAT.md § Node.
 */
export function headingAt(s: Segment, t: number): number {
  const v = derivativeAt(s, t);
  return wrapAngle(Math.atan2(v.y, v.x));
}

/**
 * The point on `tracks` nearest `at`, at any distance, or null when there are
 * no tracks. Each segment is sampled every couple of image pixels, and the
 * nearest sample refined between its neighbours to where the distance stops
 * falling. FORMAT.md § Node.
 */
export function nearestOnTrack(tracks: readonly Track[], at: Point): NearestPoint | null {
  const offset = (s: Segment, t: number) => {
    const p = pointAt(s, t);
    return { x: p.x - at.x, y: p.y - at.y };
  };
  let best: { track: number; i: number; s: Segment; t: number; step: number } | null = null;
  let bestD = Infinity;
  for (const [track, { nodes }] of tracks.entries()) {
    for (let i = 1; i < nodes.length; i++) {
      const s = segment(nodes[i - 1], nodes[i]);
      const n = Math.max(4, Math.ceil(norm(s.p1.x - s.p0.x, s.p1.y - s.p0.y) / SAMPLE_PX));
      for (let k = 0; k <= n; k++) {
        const o = offset(s, k / n);
        const d = norm(o.x, o.y);
        if (d < bestD) {
          best = { track, i: i - 1, s, t: k / n, step: 1 / n };
          bestD = d;
        }
      }
    }
  }
  if (!best) return null;

  // Bisect on the sign of the distance's slope, (P(t) − at) · P'(t).
  const { track, i: index, s } = best;
  let lo = Math.max(0, best.t - best.step);
  let hi = Math.min(1, best.t + best.step);
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const o = offset(s, mid);
    const v = derivativeAt(s, mid);
    if (o.x * v.x + o.y * v.y < 0) lo = mid;
    else hi = mid;
  }
  const t = (lo + hi) / 2;
  const point = pointAt(s, t);
  return {
    track,
    along: index + t,
    point,
    heading: headingAt(s, t),
    distance: norm(point.x - at.x, point.y - at.y),
  };
}

/**
 * The distance along `track` between places `a` and `b`, in image pixels,
 * either way round: the arc length of the curve between them, by Simpson's
 * rule. On a closed track, one whose ends lie within the reach,
 * `1.5 · dpt`, of each other, it is the shorter way round. FORMAT.md § The
 * distance along a track.
 */
export function distanceAlong(track: Track, a: number, b: number, dpt: number): number {
  const { nodes } = track;
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const direct = arcLength(nodes, lo, hi);
  const end = nodes.length - 1;
  const gap = norm(nodes[end].x - nodes[0].x, nodes[end].y - nodes[0].y);
  if (gap > REACH_TRACK_WIDTHS * dpt) return direct;
  const round = arcLength(nodes, hi, end) + gap + arcLength(nodes, 0, lo);
  return round < direct ? round : direct;
}

/** How far from a track, in track widths, a point still lies on it. FORMAT.md § A block's length. */
export const REACH_TRACK_WIDTHS = 1.5;

/** The arc length of the line through `nodes` from place `lo` to place `hi`, by Simpson's rule. */
function arcLength(nodes: readonly TrackNode[], lo: number, hi: number): number {
  let length = 0;
  for (let i = 0; i < nodes.length - 1; i++) {
    const t0 = Math.min(Math.max(lo - i, 0), 1);
    const t1 = Math.min(Math.max(hi - i, 0), 1);
    if (t1 <= t0) continue;
    const s = segment(nodes[i], nodes[i + 1]);
    const h = (t1 - t0) / SIMPSON_STEPS;
    let sum = 0;
    for (let k = 0; k <= SIMPSON_STEPS; k++) {
      const weight = k === 0 || k === SIMPSON_STEPS ? 1 : k % 2 ? 4 : 2;
      const v = derivativeAt(s, t0 + k * h);
      sum += weight * norm(v.x, v.y);
    }
    length += (sum * h) / 3;
  }
  return length;
}

/** The steps of Simpson's rule over a segment's part. FORMAT.md § The distance along a track. */
const SIMPSON_STEPS = 32;

/** Spacing, in image pixels, of the samples `nearestOnTrack` starts from. */
const SAMPLE_PX = 2;

/** The length of the vector (x, y), √(x² + y²), computed as `rails49-r49` computes it. */
export function norm(x: number, y: number): number {
  return Math.sqrt(x * x + y * y);
}

function derivativeAt(s: Segment, t: number): Point {
  const u = 1 - t;
  return {
    x: 3 * (u * u * (s.c0.x - s.p0.x) + 2 * u * t * (s.c1.x - s.c0.x) + t * t * (s.p1.x - s.c1.x)),
    y: 3 * (u * u * (s.c0.y - s.p0.y) + 2 * u * t * (s.c1.y - s.c0.y) + t * t * (s.p1.y - s.c1.y)),
  };
}
