import type { ChordName } from "../types";

export type Landmark = { x: number; y: number; z: number };

const WRIST = 0;
const THUMB_IP = 3;
const THUMB_TIP = 4;
const INDEX_MCP = 5;
const INDEX_PIP = 6;
const INDEX_TIP = 8;
const MIDDLE_PIP = 10;
const MIDDLE_TIP = 12;
const RING_PIP = 14;
const RING_TIP = 16;
const PINKY_PIP = 18;
const PINKY_TIP = 20;

function dist(a: Landmark, b: Landmark): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = (a.z ?? 0) - (b.z ?? 0);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * Rotation invariant finger counting.
 *
 * Distance from the wrist is used instead of raw Y coordinates, so the result
 * does not depend on how the hand is tilted or whether the camera is mirrored.
 * The four fingers must have their tip clearly farther from the wrist than
 * their PIP joint; the thumb is measured against the index knuckle, which
 * works for both an open palm and a fist.
 */
export function countExtendedFingers(lm: Landmark[]): number {
  if (!lm || lm.length < 21) return 0;
  const wrist = lm[WRIST];
  const scale = Math.max(dist(wrist, lm[INDEX_MCP]), 1e-6);

  let count = 0;
  const fingerPairs: Array<[number, number]> = [
    [INDEX_PIP, INDEX_TIP],
    [MIDDLE_PIP, MIDDLE_TIP],
    [RING_PIP, RING_TIP],
    [PINKY_PIP, PINKY_TIP],
  ];

  for (const [pip, tip] of fingerPairs) {
    const tipOut = dist(lm[tip], wrist);
    const pipOut = dist(lm[pip], wrist);
    if (tipOut > pipOut + scale * 0.18) count += 1;
  }

  const thumbOut = dist(lm[THUMB_TIP], lm[INDEX_MCP]);
  const thumbBase = dist(lm[THUMB_IP], lm[INDEX_MCP]);
  if (thumbOut > thumbBase + scale * 0.22) count += 1;

  return count;
}

/**
 * Chord mapping for AirBand v1 (matches the report §3.2):
 *   1 finger → C, 2 → G, 3 → Am, open hand (4-5) → F
 * The mapping is deliberately simple to explain in the report and to demo.
 */
export function chordForFingers(fingers: number): ChordName | null {
  switch (fingers) {
    case 1:
      return "C";
    case 2:
      return "G";
    case 3:
      return "Am";
    case 4:
    case 5:
      return "F";
    default:
      return null;
  }
}

export interface StabilityResult {
  committed: boolean;
  progress: number;
  /** How long the accepted pose was held before it was committed. */
  elapsedMs: number;
}

/**
 * Requires a pose to be held for `holdMs` before it is accepted, and applies a
 * `cooldownMs` guard so a single held pose cannot retrigger. This is the
 * "visual gesture filter" that is described in the report.
 */
export class PoseStabilizer {
  private candidate: ChordName | null = null;
  private candidateSince = 0;
  private lastCommit = 0;
  private lastCommitted: ChordName | null = null;

  constructor(
    public holdMs = 220,
    private cooldownMs = 650,
  ) {}

  setHold(ms: number) {
    this.holdMs = Math.max(80, Math.min(900, ms));
  }

  reset() {
    this.candidate = null;
    this.candidateSince = 0;
    this.lastCommitted = null;
    this.lastCommit = 0;
  }

  update(chord: ChordName | null, now: number): StabilityResult {
    if (!chord) {
      // Hand withdrawn (or unmapped pose): re-arm so the same chord can be
      // triggered again once the hand comes back.
      this.candidate = null;
      this.candidateSince = 0;
      this.lastCommitted = null;
      return { committed: false, progress: 0, elapsedMs: 0 };
    }

    if (chord !== this.candidate) {
      this.candidate = chord;
      this.candidateSince = now;
    }

    const elapsed = now - this.candidateSince;
    const progress = Math.min(1, elapsed / this.holdMs);

    if (
      elapsed >= this.holdMs &&
      chord !== this.lastCommitted &&
      now - this.lastCommit >= this.cooldownMs
    ) {
      this.lastCommitted = chord;
      this.lastCommit = now;
      return { committed: true, progress: 1, elapsedMs: elapsed };
    }

    return { committed: false, progress, elapsedMs: elapsed };
  }
}
