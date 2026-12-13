import {
  CHORDS,
  INSTRUMENTS,
  type ChordName,
  type MusicState,
} from "../types";

/**
 * AirBand Serial Protocol v1.0
 * ----------------------------
 * Transport : USB CDC serial, 115200 baud, ASCII text, '\n' terminated
 * Arduino → web : INSTRUMENT,NEXT | INSTRUMENT,PREV | VOLUME,UP | VOLUME,DOWN
 *                 BPM,UP | BPM,DOWN | PLAY,TOGGLE | READY
 * web → Arduino : STATE,<INSTRUMENT>,<CHORD>,<BPM>,<PLAYING|PAUSED>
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
  | { type: "noise"; text: string };

export function parseArduinoLine(rawLine: string): ParsedLine {
  const line = rawLine.replace(/\r/g, "").trim();
  if (!line) return { type: "noise", text: "" };

  const upper = line.toUpperCase();
  if (upper === "READY") return { type: "ready" };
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
