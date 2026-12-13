import { useState } from "react";
import {
  CHORDS,
  INSTRUMENTS,
  type ChordName,
  type ConnectionState,
  type LogEntry,
  type MusicState,
} from "../types";
import { HARDWARE_COMMANDS, type HardwareCommand } from "../lib/protocol";

type Tab = "instrument" | "chord" | "hardware" | "simulator";

interface PanelProps {
  state: MusicState;
  connection: ConnectionState;
  serialSupported: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
  onCommand: (command: HardwareCommand) => void;
  onChord: (chord: ChordName) => void;
  holdMs: number;
  onHoldMs: (value: number) => void;
  onReset: () => void;
  arduinoNote: string | null;
}

const TAB_LABEL: Record<Tab, string> = {
  instrument: "Instrument",
  chord: "Chords",
  hardware: "Hardware",
  simulator: "Simulator",
};

const COMMAND_LABEL: Record<HardwareCommand, string> = {
  "INSTRUMENT,NEXT": "Next instrument",
  "INSTRUMENT,PREV": "Prev instrument",
  "VOLUME,UP": "Volume +",
  "VOLUME,DOWN": "Volume −",
  "BPM,UP": "Tempo +",
  "BPM,DOWN": "Tempo −",
  "PLAY,TOGGLE": "Play / pause",
};

const CHORD_NOTES: Record<ChordName, string> = {
  C: "C · E · G",
  G: "G · B · D",
  Am: "A · C · E",
  F: "F · A · C",
};

const CHORD_DEGREE: Record<ChordName, string> = { C: "I", G: "V", Am: "vi", F: "IV" };

export function ControlPanel({
  state,
  connection,
  serialSupported,
  onConnect,
  onDisconnect,
  onCommand,
  onChord,
  holdMs,
  onHoldMs,
  onReset,
  arduinoNote,
}: PanelProps) {
  const [tab, setTab] = useState<Tab>("instrument");
  const instrument = INSTRUMENTS[state.instrumentIndex];

  return (
    <aside className="panel">
      <div className="panel__tabs" role="tablist">
        {(Object.keys(TAB_LABEL) as Tab[]).map((key) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            className={`tab ${tab === key ? "is-active" : ""}`}
            onClick={() => setTab(key)}
          >
            {TAB_LABEL[key]}
          </button>
        ))}
      </div>

      <div className="panel__body">
        {tab === "instrument" && (
          <div className="stack">
            <div className="card">
              <p className="label">Instrument</p>
              <p className="display display--md">{instrument}</p>
              <p className="hint">Arduino: swipe left / right · keys ← →</p>
              <div className="instruments">
                {INSTRUMENTS.map((name, index) => (
                  <button
                    key={name}
                    className={`instrument ${index === state.instrumentIndex ? "is-active" : ""}`}
                    onClick={() => {
                      const delta =
                        (index - state.instrumentIndex + INSTRUMENTS.length) % INSTRUMENTS.length;
                      for (let i = 0; i < delta; i += 1) onCommand("INSTRUMENT,NEXT");
                    }}
                  >
                    <span className="instrument__index mono">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <span className="instrument__name">{name}</span>
                    <span className="instrument__bar" aria-hidden="true" />
                  </button>
                ))}
              </div>
            </div>

            <div className="grid2">
              <div className="card">
                <p className="label">Tempo</p>
                <div className="stepper">
                  <button className="btn btn--icon" onClick={() => onCommand("BPM,DOWN")} aria-label="Tempo down">
                    −
                  </button>
                  <span className="stepper__value">{state.bpm}</span>
                  <button className="btn btn--icon" onClick={() => onCommand("BPM,UP")} aria-label="Tempo up">
                    +
                  </button>
                </div>
                <p className="hint">BPM · 40–180</p>
              </div>
              <div className="card">
                <p className="label">Master</p>
                <div className="stepper">
                  <button className="btn btn--icon" onClick={() => onCommand("VOLUME,DOWN")} aria-label="Volume down">
                    −
                  </button>
                  <span className="stepper__value">{state.volume}%</span>
                  <button className="btn btn--icon" onClick={() => onCommand("VOLUME,UP")} aria-label="Volume up">
                    +
                  </button>
                </div>
                <div className="bar">
                  <span style={{ width: `${state.volume}%` }} />
                </div>
              </div>
            </div>

            <button className="btn btn--play" onClick={() => onCommand("PLAY,TOGGLE")}>
              {state.playing ? "Pause performance" : "Start performance"}
              <span className="btn__kbd">space</span>
            </button>
            <p className="hint hint--center">
              Audio starts in the browser. Keep this tab focused while playing.
            </p>
          </div>
        )}

        {tab === "chord" && (
          <div className="stack">
            <div className="card">
              <p className="label">Camera gesture → chord</p>
              <div className="chords">
                {CHORDS.map((name, index) => (
                  <button
                    key={name}
                    className={`chord ${state.chord === name ? "is-active" : ""} ${
                      state.pendingChord === name ? "is-pending" : ""
                    }`}
                    onClick={() => onChord(name)}
                  >
                    <span className="chord__name">{name}</span>
                    <span className="chord__notes mono">{CHORD_NOTES[name]}</span>
                    <span className="chord__degree">{CHORD_DEGREE[name]}</span>
                    <span className="chord__fingers">
                      {index === 0 ? "1 finger" : index === 1 ? "2 fingers" : index === 2 ? "3 fingers" : "open hand"}
                    </span>
                  </button>
                ))}
              </div>
              <p className="hint">
                Card keys 1–4 also work. While playing, a new chord waits for the next
                bar line so the groove stays in time.
              </p>
            </div>

            <div className="card">
              <p className="label">Pose stability</p>
              <div className="row">
                <input
                  type="range"
                  min={100}
                  max={600}
                  step={20}
                  value={holdMs}
                  onChange={(event) => onHoldMs(Number(event.target.value))}
                />
                <span className="mono">{holdMs} ms</span>
              </div>
              <p className="hint">
                Lower = snappier but easier to misfire. 200–260 ms is a good demo
                setting under normal room light.
              </p>
            </div>
          </div>
        )}

        {tab === "hardware" && (
          <div className="stack">
            <div className="card">
              <div className="row row--between">
                <div>
                  <p className="label">Arduino link</p>
                  <p className="display display--sm">
                    <span className={`dot ${connection === "connected" ? "dot--live" : ""}`} />
                    {connection === "connected"
                      ? "Connected"
                      : connection === "connecting"
                        ? "Requesting port…"
                        : "Disconnected"}
                  </p>
                </div>
                {connection === "connected" ? (
                  <button className="btn btn--ghost btn--sm" onClick={onDisconnect}>
                    Disconnect
                  </button>
                ) : (
                  <button
                    className="btn btn--primary btn--sm"
                    onClick={onConnect}
                    disabled={!serialSupported || connection === "connecting"}
                  >
                    Connect Arduino
                  </button>
                )}
              </div>
              {arduinoNote && <p className="note mono">{arduinoNote}</p>}
              {!serialSupported && (
                <p className="note note--warn">
                  Web Serial needs desktop Chrome or Edge over https:// or localhost.
                </p>
              )}
            </div>

            <div className="card">
              <p className="label">Protocol v1.0 · 115200 baud</p>
              <div className="protocol">
                <div>
                  <p className="protocol__title">Arduino → web</p>
                  <ul className="mono protocol__list">
                    {HARDWARE_COMMANDS.map((cmd) => (
                      <li key={cmd}>{cmd}</li>
                    ))}
                    <li>READY</li>
                  </ul>
                </div>
                <div>
                  <p className="protocol__title">web → Arduino</p>
                  <p className="mono protocol__state">STATE,PIANO,C,90,PLAYING</p>
                  <p className="hint">
                    Sent after every change: instrument, chord, BPM, playback state.
                  </p>
                </div>
              </div>
            </div>

            <div className="card">
              <p className="label">Session</p>
              <button className="btn btn--ghost btn--sm" onClick={onReset}>
                Reset to defaults
              </button>
              <p className="hint">
                Resets instrument, chord, tempo, volume and playback without reloading
                the page.
              </p>
            </div>
          </div>
        )}

        {tab === "simulator" && (
          <div className="stack">
            <div className="card">
              <p className="label">Hardware simulator</p>
              <p className="hint hint--tight">
                Same code path as the serial input — useful before the Arduino is
                wired, and a fallback if the port fails on demo day.
              </p>
              <div className="simGrid">
                {HARDWARE_COMMANDS.map((cmd) => (
                  <button key={cmd} className="btn btn--sim" onClick={() => onCommand(cmd)}>
                    {COMMAND_LABEL[cmd]}
                    <span className="mono btn__code">{cmd}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="card">
              <p className="label">Camera simulator</p>
              <div className="simGrid simGrid--chords">
                {CHORDS.map((chord) => (
                  <button key={chord} className="btn btn--sim" onClick={() => onChord(chord)}>
                    {chord}
                    <span className="mono btn__code">CHORD,{chord}</span>
                  </button>
                ))}
              </div>
              <p className="hint">
                These emit interior camera events, not Arduino commands — the log marks
                them with a CAMERA prefix.
              </p>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}

interface LogProps {
  logs: LogEntry[];
  onClear: () => void;
}

export function LogConsole({ logs, onClear }: LogProps) {
  const [open, setOpen] = useState(true);
  return (
    <section className={`console ${open ? "is-open" : ""}`} aria-label="Serial monitor">
      <header className="console__head">
        <div className="row">
          <span className="label">Serial monitor</span>
          <span className="mono console__count">{logs.length}</span>
        </div>
        <div className="row">
          <button className="btn btn--ghost btn--xs" onClick={onClear}>
            Clear
          </button>
          <button
            className="btn btn--ghost btn--xs"
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
          >
            {open ? "Collapse" : "Expand"}
          </button>
        </div>
      </header>
      {open && (
        <ol className="console__body">
          {logs.length === 0 && <li className="log log--SYSTEM">[SYSTEM] Log cleared.</li>}
          {logs.map((entry) => (
            <li key={entry.id} className={`log log--${entry.kind}`}>
              <span className="log__prefix">[{entry.kind === "ERROR" ? "ERROR" : entry.kind}]</span>
              <span className="log__text">{entry.text}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
