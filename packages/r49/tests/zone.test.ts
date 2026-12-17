import { describe, it } from 'node:test';
import { expect } from '../../../scripts/test/expect.ts';
import { spansOutsideZones, type ExclusionZone, type Point } from '../src/index.ts';

/**
 * A span's parts outside the exclusion zones. Which points are in a zone is
 * the conformance cases', `zone-*`.
 */

const at = (x: number, y: number): Point => ({ x, y });
const zone = (...points: [number, number][]): ExclusionZone => ({ points: points.map(([x, y]) => at(x, y)) });
const box = (x0: number, x1: number): ExclusionZone => zone([x0, 0], [x1, 0], [x1, 100], [x0, 100]);

/** The x of the ends of each part of the span along y = 50 from x0 to x1. */
const parts = (zones: ExclusionZone[], x0: number, x1: number) =>
  spansOutsideZones(zones, at(x0, 50), at(x1, 50)).map(({ p0, p1 }) => [p0.x, p1.x]);

describe('spansOutsideZones', () => {
  it('gives a span that no zone reaches as it is', () => {
    const p0 = at(0.1, 50.3);
    const p1 = at(33.7, 51.9);
    for (const zones of [[], [box(40, 60)]]) {
      expect(spansOutsideZones(zones, p0, p1)).toEqual([{ p0, p1 }]);
    }
  });

  it('gives nothing for a span wholly in a zone', () => {
    expect(parts([box(0, 100)], 10, 90)).toEqual([]);
  });

  it('cuts off the end in a zone, and keeps the direction of the span', () => {
    expect(parts([box(40, 60)], 0, 50)).toEqual([[0, 40]]);
    expect(parts([box(40, 60)], 50, 0)).toEqual([[40, 0]]);
    expect(parts([box(40, 60)], 50, 100)).toEqual([[60, 100]]);
  });

  it('gives both parts of a span a zone cuts in two, in order from p0', () => {
    expect(parts([box(40, 60)], 0, 100)).toEqual([[0, 40], [60, 100]]);
    expect(parts([box(40, 60)], 100, 0)).toEqual([[100, 60], [40, 0]]);
  });

  it('cuts at a slanted edge', () => {
    const [span, ...rest] = spansOutsideZones([zone([0, 100], [100, 0], [100, 100])], at(0, 0), at(90, 90));
    expect(rest).toEqual([]);
    expect(span.p1.x).toBeCloseTo(50, 9);
    expect(span.p1.y).toBeCloseTo(50, 9);
  });

  it('keeps a short part', () => {
    expect(parts([box(0.5, 60)], 0, 50)).toEqual([[0, 0.5]]);
  });

  it('gives no part between zones that overlap or share an edge', () => {
    expect(parts([box(20, 50), box(40, 60)], 0, 100)).toEqual([[0, 20], [60, 100]]);
    // Slanted, so that rounding puts the shared edge at two places on the span.
    for (let x = 1; x < 50; x++) {
      const left = zone([-10, -10], [x, -10], [x / 3, 110], [-10, 110]);
      const right = zone([x / 3, 110], [x, -10], [110, -10], [110, 110]);
      expect(spansOutsideZones([left, right], at(0, 10.1), at(100, 77.7))).toEqual([]);
    }
  });

  it('does not cut a span at a corner it only touches', () => {
    const corner = zone([50, 50], [60, 100], [40, 100]);
    expect(parts([corner], 0, 100)).toEqual([[0, 100]]);
  });

  it('gives no part to a span that starts on an edge and runs in', () => {
    expect(parts([box(40, 60)], 40, 55)).toEqual([]);
  });

  it('keeps the exact end of a span that ends where it leaves a zone', () => {
    const p1 = at(60 + 1e-9, 50);
    expect(spansOutsideZones([box(40, 60)], at(0, 50), p1)).toEqual([{ p0: at(0, 50), p1: at(40, 50) }]);
    expect(spansOutsideZones([box(60 + 2e-9, 80)], at(0, 50), p1)).toEqual([{ p0: at(0, 50), p1 }]);
  });

  it('takes an edge the span runs along as in the zone', () => {
    const below = zone([40, 50], [60, 50], [60, 100], [40, 100]);
    expect(parts([below], 0, 100)).toEqual([[0, 40], [60, 100]]);
  });

  it('gives a span of no length outside the zones, and not one in them', () => {
    expect(parts([box(40, 60)], 10, 10)).toEqual([[10, 10]]);
    expect(parts([box(40, 60)], 50, 50)).toEqual([]);
  });
});
