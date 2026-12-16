import { distanceAlong, nearestOnTrack, REACH_TRACK_WIDTHS } from './curve.ts';
import { STANDARD_GAUGE, SCALE_TO_RATIO } from './data.ts';
import { getDPT, type ManifestData, type Point } from './manifest.schema.ts';

/** Why a block has no length. FORMAT.md § A block's length. */
export type BlockLengthReason =
  /** DPT does not resolve. */
  | 'not-calibrated'
  /** A sensor lies on no track, or the two lie on different tracks. */
  | 'not-on-one-track';

/**
 * The length of the block whose sensors are at `a` and `b`, in whole mm at
 * the reference height, or the reason there is none: the distance along
 * their track between them, over DPT, times the scale's gauge, rounded, a
 * half up. A sensor lies on the track whose nearest point is within the
 * reach, 1.5 track widths. FORMAT.md § A block's length.
 */
export function blockLength(manifest: ManifestData, a: Point, b: Point): number | BlockLengthReason {
  const dpt = getDPT(manifest);
  if (dpt === null) return 'not-calibrated';
  const tracks = manifest.layout.tracks ?? [];
  const reach = REACH_TRACK_WIDTHS * dpt;
  const onA = nearestOnTrack(tracks, a);
  const onB = nearestOnTrack(tracks, b);
  if (!onA || !onB || onA.distance > reach || onB.distance > reach || onA.track !== onB.track) {
    return 'not-on-one-track';
  }
  const px = distanceAlong(tracks[onA.track], onA.along, onB.along, dpt);
  return Math.round((px / dpt) * (STANDARD_GAUGE / SCALE_TO_RATIO[manifest.layout.scale]));
}
