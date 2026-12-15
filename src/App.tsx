import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GestureRecognizerResult } from "@mediapipe/tasks-vision";
import { Landing } from "./components/Landing";
import { Stage } from "./components/Stage";
import { ControlPanel, LogConsole } from "./components/Panels";
import { Visualizer } from "./components/Visualizer";
import { MusicEngine } from "./lib/music";
import { SerialLink, isSerialSupported } from "./lib/serial";
import { HandTracker, drawHand, openCamera, stopStream } from "./lib/vision";
import { PoseStabilizer, chordForFingers, countExtendedFingers, type Landmark } from "./lib/gestures";
import {
  applyHardwareCommand,
  parseArduinoLine,
  serializeState,
  type HardwareCommand,
} from "./lib/protocol";
import {
  CHORDS,
  INITIAL_STATE,
  INSTRUMENTS,
  type ChordName,
  type ConnectionState,
  type Detection,
  type LogEntry,
  type LogKind,
  type MusicState,
} from "./types";

const MAX_LOGS = 120;

export default function App() {
  const [started, setStarted] = useState(false);
  const [state, setState] = useState<MusicState>(INITIAL_STATE);
  const [connection, setConnection] = useState<ConnectionState>("disconnected");
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [detection, setDetection] = useState<Detection | null>(null);
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [visionReady, setVisionReady] = useState(false);
  const [holdMs, setHoldMs] = useState(220);
  const [arduinoNote, setArduinoNote] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<MusicEngine | null>(null);
  const serialRef = useRef<SerialLink | null>(null);
  const trackerRef = useRef<HandTracker | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const stabilizerRef = useRef(new PoseStabilizer(220));
  const stateRef = useRef(state);
  const logIdRef = useRef(0);
  const lastDetectionPaint = useRef(0);
  const wantCameraRef = useRef(false);
  const volumeSmoothRef = useRef<number | null>(null);
  const volumeHandSinceRef = useRef<number | null>(null);
  const chordHandSeenRef = useRef(0);
  const lastChordAtRef = useRef(0);
  const simReleaseTimerRef = useRef<number | null>(null);
  const chordWristRef = useRef<{ x: number; y: number } | null>(null);
  const lastBeatSentRef = useRef(0);

  const cameraSupported = useMemo(
    () => typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia),
    [],
  );
  const serialSupported = useMemo(() => isSerialSupported(), []);

  const pushLog = useCallback((kind: LogKind, text: string) => {
    logIdRef.current += 1;
    const entry: LogEntry = { id: logIdRef.current, kind, text, at: Date.now() };
    setLogs((previous) => [...previous.slice(-MAX_LOGS + 1), entry]);
  }, []);

  const sendState = useCallback(
    (next: MusicState) => {
      const link = serialRef.current;
      if (!link?.connected) return;
      const line = serializeState(next);
      void link.send(line).then((ok) => {
        if (ok) pushLog("TX", line);
      });
    },
    [pushLog],
  );

  const updateState = useCallback(
    (next: MusicState) => {
      stateRef.current = next;
      setState(next);
      sendState(next);
    },
    [sendState],
  );

  const applyCommand = useCallback(
    (command: HardwareCommand) => {
      const previous = stateRef.current;
      const next = applyHardwareCommand(previous, command);
      const engine = engineRef.current;

      if (engine) {
        if (next.instrumentIndex !== previous.instrumentIndex) {
          engine.setInstrument(INSTRUMENTS[next.instrumentIndex]);
        }
        if (next.volume !== previous.volume) engine.applyVolume(next.volume);
        if (next.bpm !== previous.bpm) engine.setBpm(next.bpm);
        if (next.playing !== previous.playing) {
          if (next.playing) void engine.play();
          else engine.pause();
        }
      }
      updateState(next);
    },
    [updateState],
  );

  const commitChord = useCallback(
    (chord: ChordName, origin: "camera" | "sim") => {
      const previous = stateRef.current;
      const engine = engineRef.current;

      if (!engine) {
        updateState({ ...previous, chord, pendingChord: null });
        return;
      }

      // Every confirmed request = exactly one strike, even for the same chord
      // (the stabiliser upstream guarantees camera gestures are discrete).
      engine.requestChord(chord);
      updateState({ ...previous, chord, pendingChord: null });
      if (origin === "sim") pushLog("CAMERA", `CHORD,${chord}`);
    },
    [pushLog, updateState],
  );

  const handleSerialLine = useCallback(
    (line: string) => {
      const parsed = parseArduinoLine(line);
      if (parsed.type === "noise") {
        if (parsed.text) pushLog("RX", `${parsed.text}   (unparsed)`);
        return;
      }
      if (parsed.type === "ready") {
        pushLog("RX", "READY");
        setArduinoNote("Arduino ready · OLED listening for STATE");
        return;
      }
      if (parsed.type === "filter") {
        pushLog("RX", `FILTER,${parsed.value}`);
        engineRef.current?.setFilter(parsed.value);
        return;
      }
      if (parsed.type === "note") {
        pushLog("RX", `${parsed.on ? "NOTE" : "NOTEOFF"},${parsed.degree}`);
        if (parsed.on) engineRef.current?.noteOn(parsed.degree);
        else engineRef.current?.noteOff(parsed.degree);
        return;
      }
      if (parsed.type === "instrument") {
        pushLog("RX", `INSTRUMENT,${INSTRUMENTS[parsed.index]}`);
        const previous = stateRef.current;
        if (parsed.index !== previous.instrumentIndex) {
          engineRef.current?.setInstrument(INSTRUMENTS[parsed.index]);
          updateState({ ...previous, instrumentIndex: parsed.index });
        }
        return;
      }
      if (parsed.type === "volume") {
        pushLog("RX", `VOLUME,${parsed.value}`);
        const previous = stateRef.current;
        if (parsed.value !== previous.volume) {
          engineRef.current?.applyVolume(parsed.value);
          updateState({ ...previous, volume: parsed.value });
        }
        return;
      }
      if (parsed.type === "bpm") {
        pushLog("RX", `BPM,${parsed.value}`);
        const previous = stateRef.current;
        if (parsed.value !== previous.bpm) {
          engineRef.current?.setBpm(parsed.value);
          updateState({ ...previous, bpm: parsed.value });
        }
        return;
      }
      pushLog("RX", parsed.command);
      applyCommand(parsed.command);
    },
    [applyCommand, pushLog, updateState],
  );

  const connectSerial = useCallback(async () => {
    if (!serialSupported) {
      pushLog("ERROR", "Web Serial is not available in this browser.");
      return;
    }
    if (!serialRef.current) serialRef.current = new SerialLink();
    const link = serialRef.current;
    link.onLine = handleSerialLine;
    link.onStateChange = (next, info) => {
      setConnection(next);
      if (info) {
        setArduinoNote(info);
        pushLog(next === "connected" ? "SYSTEM" : "SYSTEM", info);
      }
      if (next === "connected") sendState(stateRef.current);
    };
    try {
      await link.connect();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setConnection("disconnected");
      setArduinoNote(null);
      pushLog("ERROR", `Serial connection failed: ${message}`);
    }
  }, [handleSerialLine, pushLog, sendState, serialSupported]);

  const disconnectSerial = useCallback(async () => {
    await serialRef.current?.disconnect();
  }, []);

  const handleVision = useCallback(
    (result: GestureRecognizerResult, inferenceMs: number) => {
      const hands = ((result.landmarks ?? []) as Landmark[][]).slice(0, 2);
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");

      // Role assignment — FIXED spatial roles, like the reference site.
      //
      // Guessing "which hand wants volume" from finger counts proved
      // unreliable: an open palm is often counted as 3-4 fingers, i.e. a
      // chord pose, so the volume hand could never engage. Roles are now
      // purely spatial and pose-independent:
      //
      //   single hand -> it is the chord hand (any hand, any pose)
      //   two hands   -> the hand on the RIGHT of the mirrored view (the
      //                  user's right hand) plays chords; the other hand is
      //                  the volume hand with NO pose requirement — it only
      //                  has to be visible (plus the 400 ms arm / 10 % floor
      //                  guards below). When both wrists sit at a similar
      //                  height (stacked hands), keep the previous
      //                  assignment to avoid flip-flopping roles.
      let chordHand: Landmark[] | null = null;
      let volumeHand: Landmark[] | null = null;

      if (hands.length === 1) {
        chordHand = hands[0];
      } else if (hands.length >= 2) {
        const [a, b] = hands;
        const prev = chordWristRef.current;
        const stacked = Math.abs(a[0].y - b[0].y) < 0.25 && Math.abs(a[0].x - b[0].x) < 0.08;
        if (prev && stacked) {
          const da = Math.hypot(a[0].x - prev.x, a[0].y - prev.y);
          const db = Math.hypot(b[0].x - prev.x, b[0].y - prev.y);
          chordHand = da <= db ? a : b;
        } else {
          // Smaller raw wrist x = right side of the mirrored view = user's
          // right hand -> chords. The other hand always does volume.
          chordHand = a[0].x <= b[0].x ? a : b;
        }
        volumeHand = chordHand === a ? b : a;
      }
      if (chordHand) chordWristRef.current = { x: chordHand[0].x, y: chordHand[0].y };
      else if (!hands.length) chordWristRef.current = null;

      if (ctx && canvas) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const accentFor = (hand: Landmark[] | null) =>
          hand && hand === volumeHand ? "#8b7aff" : "#58e1c8";
        for (const hand of hands) {
          drawHand(ctx, hand, canvas.width, canvas.height, accentFor(hand), false);
        }
      }

      const now = performance.now();

      // Volume hand: map wrist y in a compact mid-frame band so a small,
      // comfortable hand movement covers the full 0-100 % range — no need to
      // reach the top of the frame.
      //   y = 0.70 (hand at mid-low height) ->   0 %
      //   y = 0.35 (hand at mid-high height) -> 100 %
      // Guards against accidental muting:
      //   1. the hand must be tracked continuously for VOLUME_ARM_MS before
      //      volume updates engage (a stray half-visible detection "warms up"
      //      silently instead of slamming the level);
      //   2. the camera can never push volume below 10 % — buttons, keys and
      //      the Arduino still can (intentional mute), stray hands cannot.
      const VOLUME_ARM_MS = 400;
      const VOLUME_FLOOR = 10;
      const VOLUME_Y_LOW = 0.7;
      const VOLUME_Y_HIGH = 0.35;
      let volumeValue: number | null = null;
      if (volumeHand) {
        if (volumeHandSinceRef.current == null) volumeHandSinceRef.current = now;
        const y = volumeHand[0].y;
        const clamped = Math.max(VOLUME_Y_HIGH, Math.min(VOLUME_Y_LOW, y));
        const pct = Math.round(((VOLUME_Y_LOW - clamped) / (VOLUME_Y_LOW - VOLUME_Y_HIGH)) * 100);
        const prev = volumeSmoothRef.current;
        volumeSmoothRef.current = prev == null ? pct : Math.round(prev * 0.5 + pct * 0.5);
        volumeValue = volumeSmoothRef.current;

        const armed = now - volumeHandSinceRef.current >= VOLUME_ARM_MS;
        if (armed) {
          const nextVol = Math.max(
            VOLUME_FLOOR,
            Math.min(100, Math.round(volumeSmoothRef.current / 10) * 10),
          );
          if (nextVol !== stateRef.current.volume) {
            engineRef.current?.applyVolume(nextVol);
            pushLog("CAMERA", `VOLUME,${nextVol}%`);
            updateState({ ...stateRef.current, volume: nextVol });
          }
        }
      } else {
        volumeSmoothRef.current = null;
        volumeHandSinceRef.current = null;
      }

      if (!chordHand) {
        stabilizerRef.current.update(null, now);
        if (now - lastDetectionPaint.current > 90) {
          lastDetectionPaint.current = now;
          setDetection(null);
        }
      } else {
        chordHandSeenRef.current = now;
      }

      const fingers = chordHand ? countExtendedFingers(chordHand) : 0;
      const chord = chordHand ? chordForFingers(fingers) : null;
      if (chord) lastChordAtRef.current = now;
      const stability = stabilizerRef.current.update(chord, now);
      const gesture = result.gestures?.[0]?.[0];

      // Sustain release: when a mapped pose or the hand itself disappears for
      // longer than the grace window, stop the ringing chord.
      const graceMs = 400;
      const engine = engineRef.current;
      if (
        engine?.sustainedChord &&
        (chord === null || now - chordHandSeenRef.current > graceMs) &&
        now - lastChordAtRef.current > graceMs
      ) {
        engine.releaseChord();
        pushLog("CAMERA", "CHORD,RELEASE");
      }

      if (!chordHand) return;

      if (now - lastDetectionPaint.current > 70 || stability.committed) {
        lastDetectionPaint.current = now;
        setDetection({
          fingers,
          chord,
          label: gesture?.categoryName ?? "None",
          score: gesture?.score ?? 0,
          committed: stability.committed,
          progress: stability.progress,
          latencyMs: inferenceMs,
          volumeValue,
        });
      }

      if (stability.committed && chord) {
        pushLog("CAMERA", `CHORD,${chord}  ·  held ${Math.round(stability.elapsedMs)} ms`);
        commitChord(chord, "camera");
      }
    },
    [commitChord, pushLog, updateState],
  );

  const enableCamera = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    setCameraError(null);
    try {
      if (!trackerRef.current) trackerRef.current = new HandTracker();
      const tracker = trackerRef.current;
      if (!tracker.ready) {
        pushLog("SYSTEM", "Loading hand tracking model...");
        await tracker.init();
        setVisionReady(true);
        pushLog("SYSTEM", "Hand tracking ready (runs on this device).");
      }
      if (!streamRef.current) {
        const stream = await openCamera(video);
        streamRef.current = stream;
      }
      setCameraOn(true);
      tracker.onResult = (result, _video, inferenceMs) => handleVision(result, inferenceMs);
      tracker.onError = (message) => {
        if (!/closed|disposed/i.test(message)) pushLog("ERROR", `Vision: ${message}`);
      };
      tracker.start(video);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setCameraOn(false);
      setCameraError(
        /permission|denied|NotAllowed/i.test(message)
          ? "Camera permission was blocked. Allow it in the address bar, then retry."
          : message,
      );
      pushLog("ERROR", `Camera: ${message}`);
    }
  }, [handleVision, pushLog]);

  const startSession = useCallback(
    async (withCamera: boolean) => {
      setStarted(true);
      wantCameraRef.current = withCamera;

      const engine = new MusicEngine(stateRef.current);
      engineRef.current = engine;
      engine.onChordCommitted = (chord) => {
        const previous = stateRef.current;
        if (previous.chord === chord && !previous.pendingChord) return;
        updateState({ ...previous, chord, pendingChord: null });
      };
      // Beat sync for the LED ring: one light-weight BEAT line per
      // down-beat, throttled to one per 600 ms. Unthrottled it floods the
      // write queue when STATE lines are also flowing, delaying those STATE
      // echoes - the ring then flashes with lag and, worse, stale STATE
      // lines arriving late desync the instrument tracking.
      engine.onBeat = () => {
        const link = serialRef.current;
        if (!link?.connected) return;
        const now = performance.now();
        if (now - lastBeatSentRef.current < 600) return;
        lastBeatSentRef.current = now;
        void link.send("BEAT");
      };

      try {
        await engine.start();
        engine.applyVolume(stateRef.current.volume, 0);
        pushLog("SYSTEM", "Audio engine ready · Tone.js");
      } catch (error) {
        pushLog("ERROR", `Audio engine failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      pushLog("SYSTEM", "Simulator initialized.");
        pushLog("SYSTEM", "Keys: 1-4 chords, space play, left/right instrument, up/down volume");
    },
    [pushLog, updateState],
  );

  // The video element only exists after the app view mounts, so the camera is
  // opened from an effect rather than directly inside the click handler.
  useEffect(() => {
    if (!started || !wantCameraRef.current) return;
    wantCameraRef.current = false;
    void enableCamera();
  }, [enableCamera, started]);

  useEffect(() => {
    stabilizerRef.current.setHold(holdMs);
  }, [holdMs]);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    if (!started) return;
    // Any real user gesture unlocks audio; camera/serial play() calls are
    // program events the browser refuses to start audio with (autoplay policy).
    const unlock = () => engineRef.current?.unlockAudio();
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, [started]);

  useEffect(() => {
    if (!started) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      engineRef.current?.unlockAudio();

      const chordByDigit: Record<string, ChordName> = {
        Digit1: "C",
        Digit2: "G",
        Digit3: "Am",
        Digit4: "F",
      };
      if (chordByDigit[event.code]) {
        event.preventDefault();
        commitChord(chordByDigit[event.code], "sim");
        return;
      }
      switch (event.code) {
        case "Space":
          event.preventDefault();
          pushLog("RX", "PLAY,TOGGLE");
          applyCommand("PLAY,TOGGLE");
          break;
        case "ArrowRight":
          event.preventDefault();
          pushLog("RX", "INSTRUMENT,NEXT");
          applyCommand("INSTRUMENT,NEXT");
          break;
        case "ArrowLeft":
          event.preventDefault();
          pushLog("RX", "INSTRUMENT,PREV");
          applyCommand("INSTRUMENT,PREV");
          break;
        case "ArrowUp":
          event.preventDefault();
          pushLog("RX", "VOLUME,UP");
          applyCommand("VOLUME,UP");
          break;
        case "ArrowDown":
          event.preventDefault();
          pushLog("RX", "VOLUME,DOWN");
          applyCommand("VOLUME,DOWN");
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKey);

    // Sustain mode: number keys behave like piano keys — press to sound,
    // release to stop.
    const onKeyUp = (event: KeyboardEvent) => {
      const chordByDigit: Record<string, ChordName> = {
        Digit1: "C",
        Digit2: "G",
        Digit3: "Am",
        Digit4: "F",
      };
      if (chordByDigit[event.code]) {
        engineRef.current?.releaseChord();
      }
    };
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [applyCommand, commitChord, pushLog, started]);

  useEffect(() => {
    if (!started) return;
    // Small diagnostics hook: handy on demo day and in the report's test section.
    (window as unknown as { __airband?: unknown }).__airband = {
      getState: () => stateRef.current,
      getContextState: () => engineRef.current?.contextState() ?? "not-started",
    };
  }, [started]);

  useEffect(() => {
    return () => {
      trackerRef.current?.dispose();
      stopStream(streamRef.current);
      engineRef.current?.dispose();
      void serialRef.current?.disconnect();
    };
  }, []);

  const resetSession = useCallback(() => {
    const engine = engineRef.current;
    engine?.pause();
    engine?.setInstrument(INSTRUMENTS[INITIAL_STATE.instrumentIndex]);
    engine?.applyVolume(INITIAL_STATE.volume, 0);
    engine?.setBpm(INITIAL_STATE.bpm);
    stabilizerRef.current.reset();
    setDetection(null);
    updateState({ ...INITIAL_STATE });
    pushLog("SYSTEM", "Session reset to defaults.");
  }, [pushLog, updateState]);

  const getWaveform = useCallback(() => engineRef.current?.getWaveform() ?? null, []);
  const getLevel = useCallback(() => engineRef.current?.getLevel() ?? 0, []);

  // Simulator chord buttons sound the sustained chord, then auto-release after
  // a short ring so a click equals a brief press of a piano key.
  const simChordPress = useCallback(
    (chord: ChordName) => {
      commitChord(chord, "sim");
      if (simReleaseTimerRef.current) window.clearTimeout(simReleaseTimerRef.current);
      simReleaseTimerRef.current = window.setTimeout(() => {
        engineRef.current?.releaseChord();
      }, 1500);
    },
    [commitChord],
  );

  if (!started) {
    return (
      <Landing
        onStart={startSession}
        cameraSupported={cameraSupported}
        serialSupported={serialSupported}
      />
    );
  }

  return (
    <div className="app">
      <header className="appbar">
        <div className="brand brand--sm">
          <span className="brand__mark" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <span className="brand__name">AirBand</span>
        </div>

        <div className="appbar__meta">
          <span className="appbar__tagline">Hybrid gesture music system</span>
        </div>

        <div className="appbar__right">
          <span className={`tag ${connection === "connected" ? "tag--live" : "tag--muted"}`}>
            <span className={`dot ${connection === "connected" ? "dot--live" : ""}`} />
            {connection === "connected" ? "Arduino live" : "Simulation"}
          </span>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => {
              if (cameraOn) {
                trackerRef.current?.stop();
                stopStream(streamRef.current);
                streamRef.current = null;
                if (videoRef.current) videoRef.current.srcObject = null;
                const canvas = canvasRef.current;
                canvas?.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
                setCameraOn(false);
                setDetection(null);
                pushLog("SYSTEM", "Camera stopped.");
              } else {
                void enableCamera();
              }
            }}
          >
            {cameraOn ? "Camera off" : "Camera on"}
          </button>
          <button
            className={`btn btn--sm ${state.playing ? "btn--ghost" : "btn--primary"}`}
            onClick={() => {
              pushLog("RX", "PLAY,TOGGLE");
              applyCommand("PLAY,TOGGLE");
            }}
          >
            {state.playing ? "Pause" : "Play"}
          </button>
        </div>
      </header>

      <main className="layout">
        <div className="layout__stage">
          <Stage
            videoRef={videoRef}
            canvasRef={canvasRef}
            cameraOn={cameraOn}
            detection={detection}
            chord={state.chord}
            pendingChord={state.pendingChord}
            playing={state.playing}
            onEnableCamera={() => void enableCamera()}
            cameraError={cameraError}
            visionReady={visionReady}
          />

          <section className="nowplaying">
            <div className="nowplaying__info">
              <p className="label">Now playing</p>
              <p className="nowplaying__line">
                <span className="nowplaying__instrument">{INSTRUMENTS[state.instrumentIndex]}</span>
                <span className="nowplaying__sep">/</span>
                <span className="nowplaying__chord">{state.chord}</span>
              </p>
              <p className="hint">
                {state.playing
                  ? `${state.bpm} BPM · 4/4 · chord changes land on the bar`
                  : "Paused · press space or the button to start the groove"}
              </p>
            </div>
            <div className="nowplaying__wave">
              <Visualizer getWaveform={getWaveform} getLevel={getLevel} playing={state.playing} />
            </div>
          </section>
        </div>

        <ControlPanel
          state={state}
          connection={connection}
          serialSupported={serialSupported}
          onConnect={() => void connectSerial()}
          onDisconnect={() => void disconnectSerial()}
          onCommand={(command) => {
            pushLog("RX", command);
            applyCommand(command);
          }}
          onChord={simChordPress}
          holdMs={holdMs}
          onHoldMs={setHoldMs}
          onReset={resetSession}
          arduinoNote={arduinoNote}
        />
      </main>

      <LogConsole logs={logs} onClear={() => setLogs([])} />

      <footer className="appfoot">
        <span className="mono">AirBand v1.0 · BE202 Group 14</span>
        <span className="mono">
          {CHORDS.join(" / ")} - camera chords, Arduino instruments
        </span>
      </footer>
    </div>
  );
}

