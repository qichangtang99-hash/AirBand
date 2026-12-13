export const INSTRUMENTS = ["Piano", "Guitar", "Synth", "Strings", "Organ"] as const;
export type Instrument = (typeof INSTRUMENTS)[number];

export const CHORDS = ["C", "G", "Am", "F"] as const;
export type ChordName = (typeof CHORDS)[number];

export interface MusicState {
  instrumentIndex: number;
  chord: ChordName;
  bpm: number;
  volume: number;
  playing: boolean;
  /** Chord requested but not yet committed to the next bar line. */
  pendingChord: ChordName | null;
}

export const INITIAL_STATE: MusicState = {
  instrumentIndex: 0,
  chord: "C",
  bpm: 90,
  volume: 60,
  playing: false,
  pendingChord: null,
};

export type LogKind = "SYSTEM" | "RX" | "TX" | "CAMERA" | "ERROR";

export interface LogEntry {
  id: number;
  kind: LogKind;
  text: string;
  at: number;
}

export type ConnectionState = "disconnected" | "connecting" | "connected";

export interface Detection {
  /** Number of extended fingers detected (0-5). */
  fingers: number;
  /** MediaPipe canned gesture label, used for debugging / display only. */
  label: string;
  /** Detection confidence 0-1. */
  score: number;
  /** Candidate chord for the current pose, or null when the pose is not mapped. */
  chord: ChordName | null;
  /** True when the pose has been stable long enough to be committed. */
  committed: boolean;
  /** 0-1 progress of the stability timer. */
  progress: number;
  /** Milliseconds between frame capture and UI state update. */
  latencyMs: number;
  /** Volume hand target in percent when a second hand is visible, else null. */
  volumeValue: number | null;
}
