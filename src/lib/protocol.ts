import {
  CHORDS,
  INSTRUMENTS,
  type ChordName,
  type MusicState,
} from "../types";

/**
 * AirBand Serial Protocol v1.4
 * ----------------------------
 * Transport : USB CDC serial, 115200 baud, ASCII text, '\n' terminated
 * Arduino → web : INSTRUMENT,NEXT | INSTRUMENT,PREV | INSTRUMENT,<NAME>
 *                 VOLUME,UP | VOLUME,DOWN | VOLUME,<0-100>
 *                 BPM,UP | BPM,DOWN | BPM,<40-180>
 *                 PLAY,TOGGLE | NOTE,<1-7> | NOTEOFF,<1-7>
 *                 FILTER,<0-100> | READY
 * web → Arduino : STATE,<INSTRUMENT>,<CHORD>,<BPM>,<PLAYING|PAUSED>,<VOLUME>
 *
 * v1.1 added absolute values (VOLUME,<n> / BPM,<n>) for the analog
 * potentiometer and appended the volume to the STATE echo.
 * v1.2 added INSTRUMENT,<NAME> for direct instrument selection.
 * v1.3 added NOTE,<1-7> / NOTEOFF,<1-7>: the 4x4 membrane keyboard plays
 * single notes (do..ti) that layer over camera-driven chords independently.
 * v1.4 adds FILTER,<0-100>: the photoresistor drives a master low-pass so
 * covering the sensor muffles the whole mix (light = bright, dark = muffled).
 *
 * The protocol is intentionally tiny and human readable so both halves of the
 * project can be developed and debugged independently (Serial Monitor on the
 * Arduino side, simulator panel on the web side).
 */

export const SERIAL_BAUD_RATE = 115200;

export const HARDWARE_COMMANDS = [
  "INSTRUMENT,NEXT",
  "INSTRUMENT,PREV",
  "VOLUME,UP",
  "VOLUME,DOWN",
  "BPM,UP",
  "BPM,DOWN",
  "PLAY,TOGGLE",
] as const;

export type HardwareCommand = (typeof HARDWARE_COMMANDS)[number];

const HARDWARE_COMMAND_SET = new Set<string>(HARDWARE_COMMANDS);

export type ParsedLine =
  | { type: "ready" }
  | { type: "command"; command: HardwareCommand }
  | { type: "instrument"; index: number }
  | { type: "volume"; value: number }
  | { type: "bpm"; value: number }
  | { type: "note"; degree: number; on: boolean }
  | { type: "filter"; value: number }
  | { type: "noise"; text: string };

export function parseArduinoLine(rawLine: string): ParsedLine {
  const line = rawLine.replace(/\r/g, "").trim();
  if (!line) return { type: "noise", text: "" };

  const upper = line.toUpperCase();
  if (upper === "READY") return { type: "ready" };

  // Keyboard notes (v1.3): NOTE,3 / NOTEOFF,3 — degree 1-7 = do..ti
  const note = /^NOTE(OFF)?,(\d)$/.exec(upper);
  if (note) {
    const degree = Number(note[2]);
    if (degree >= 1 && degree <= 7) {
      return { type: "note", degree, on: !note[1] };
    }
  }

  // Direct instrument selection: INSTRUMENT,GUITAR (protocol v1.2)
  const instrument = /^INSTRUMENT,([A-Z]+)$/.exec(upper);
  if (instrument) {
    const index = INSTRUMENTS.findIndex(
      (name) => name.toUpperCase() === instrument[1],
    );
    if (index >= 0) return { type: "instrument", index };
  }

  // Absolute values from the analog controls: VOLUME,55 / BPM,120
  const numeric = /^(VOLUME|BPM),(\d{1,3})$/.exec(upper);
  if (numeric) {
    const value = Number(numeric[2]);
    if (numeric[1] === "VOLUME") {
      return { type: "volume", value: Math.max(0, Math.min(100, value)) };
    }
    return { type: "bpm", value: Math.max(40, Math.min(180, value)) };
  }

  // Photoresistor tone filter (v1.4): FILTER,0 = covered/dark, 100 = bright
  const light = /^FILTER,(\d{1,3})$/.exec(upper);
  if (light) {
    return { type: "filter", value: Math.max(0, Math.min(100, Number(light[1]))) };
  }

  if (HARDWARE_COMMAND_SET.has(upper)) {
    return { type: "command", command: upper as HardwareCommand };
  }
  return { type: "noise", text: line };
}

export function instrumentName(state: MusicState): string {
  return INSTRUMENTS[state.instrumentIndex] ?? INSTRUMENTS[0];
}

export function protocolInstrument(state: MusicState): string {
  return instrumentName(state).toUpperCase();
}

/** Build the status line the Arduino uses to refresh its OLED / LEDs. */
export function serializeState(state: MusicState): string {
  return [
    "STATE",
    protocolInstrument(state),
    state.chord,
    String(Math.round(state.bpm)),
    state.playing ? "PLAYING" : "PAUSED",
    String(Math.round(state.volume)),
  ].join(",");
}

/** Pure reducer shared by the serial input path and the simulator buttons. */
export function applyHardwareCommand(state: MusicState, command: HardwareCommand): MusicState {
  switch (command) {
    case "INSTRUMENT,NEXT":
      return {
        ...state,
        instrumentIndex: (state.instrumentIndex + 1) % INSTRUMENTS.length,
      };
    case "INSTRUMENT,PREV":
      return {
        ...state,
        instrumentIndex:
          (state.instrumentIndex + INSTRUMENTS.length - 1) % INSTRUMENTS.length,
      };
    case "VOLUME,UP":
      return { ...state, volume: Math.min(100, state.volume + 10) };
    case "VOLUME,DOWN":
      return { ...state, volume: Math.max(0, state.volume - 10) };
    case "BPM,UP":
      return { ...state, bpm: Math.min(180, state.bpm + 5) };
    case "BPM,DOWN":
      return { ...state, bpm: Math.max(40, state.bpm - 5) };
    case "PLAY,TOGGLE":
      return { ...state, playing: !state.playing };
    default:
      return state;
  }
}

export function isChordName(value: string): value is ChordName {
  return (CHORDS as readonly string[]).includes(value);
}
