import * as Tone from "tone";
import {
  INSTRUMENTS,
  type ChordName,
  type Instrument,
  type MusicState,
} from "../types";

interface ChordVoicing {
  /** Sustained voicing used by pad-like instruments. */
  pad: string[];
  /** Bass root, always two octaves below the pad. */
  bass: string;
  /** Arpeggio order used by plucked instruments. */
  arp: string[];
}

export const CHORD_VOICINGS: Record<ChordName, ChordVoicing> = {
  C: { pad: ["C4", "E4", "G4"], bass: "C2", arp: ["C4", "E4", "G4", "E5"] },
  G: { pad: ["B3", "D4", "G4"], bass: "G2", arp: ["G3", "B3", "D4", "G4"] },
  Am: { pad: ["A3", "C4", "E4"], bass: "A2", arp: ["A3", "C4", "E4", "A4"] },
  F: { pad: ["A3", "C4", "F4"], bass: "F2", arp: ["F3", "A3", "C4", "F4"] },
};

const INSTRUMENT_TRIM: Record<Instrument, number> = {
  Piano: -4,
  Guitar: -8,
  Synth: -14,
  Strings: -16,
  Organ: -15,
};

/**
 * Small, dependency free music engine.
 *
 * Everything is synthesised with Tone.js oscillators, so the page never waits
 * for sample downloads and works offline once the bundle has loaded. The
 * engine keeps all five instruments alive and only routes the active one, which
 * removes the clicks and drop-outs you get from recreating synths on the fly.
 */
export class MusicEngine {
  private started = false;
  private master: Tone.Gain | null = null;
  private meter: Tone.Meter | null = null;
  private analyser: Tone.Analyser | null = null;
  private reverb: Tone.Freeverb | null = null;
  private instruments = new Map<Instrument, Tone.PolySynth>();
  private channels = new Map<Instrument, Tone.Channel>();

  private kick: Tone.MembraneSynth | null = null;
  private hat: Tone.NoiseSynth | null = null;
  private snare: Tone.NoiseSynth | null = null;
  private bassSynth: Tone.MonoSynth | null = null;

  private arpLoop: Tone.Loop | null = null;
  private bassLoop: Tone.Loop | null = null;
  private barLoop: Tone.Loop | null = null;

  private state: MusicState;
  private tick = 0;
  private active: Instrument = "Piano";
  private chord: ChordName = "C";
  private pending: ChordName | null = null;

  onChordCommitted: ((chord: ChordName) => void) | null = null;

  constructor(state: MusicState) {
    this.state = { ...state };
    this.active = INSTRUMENTS[state.instrumentIndex] ?? "Piano";
    this.chord = state.chord;
  }

  get isStarted() {
    return this.started;
  }

  async start() {
    if (this.started) return;
    await Tone.start();

    this.master = new Tone.Gain(0.6).toDestination();
    this.meter = new Tone.Meter({ smoothing: 0.85 });
    this.analyser = new Tone.Analyser("waveform", 1024);
    this.master.connect(this.meter);
    this.master.connect(this.analyser);

    this.reverb = new Tone.Freeverb({ roomSize: 0.72, dampening: 3200, wet: 0.16 }).connect(
      this.master,
    );

    const specs: Record<Instrument, Record<string, unknown>> = {
      Piano: {
        oscillator: { type: "triangle" },
        envelope: { attack: 0.004, decay: 0.75, sustain: 0.16, release: 1.1 },
      },
      Guitar: {
        oscillator: { type: "sawtooth" },
        envelope: { attack: 0.003, decay: 0.4, sustain: 0.02, release: 0.45 },
        filter: { Q: 1, type: "lowpass", rolloff: -24 },
        filterEnvelope: {
          attack: 0.002,
          decay: 0.16,
          sustain: 0.05,
          release: 0.3,
          baseFrequency: 320,
          octaves: 3.4,
        },
      },
      Synth: {
        oscillator: { type: "fatsawtooth", count: 3, spread: 28 },
        envelope: { attack: 0.012, decay: 0.28, sustain: 0.34, release: 0.6 },
        filter: { Q: 3, type: "lowpass", rolloff: -12 },
        filterEnvelope: {
          attack: 0.01,
          decay: 0.3,
          sustain: 0.4,
          release: 0.5,
          baseFrequency: 520,
          octaves: 2.6,
        },
      },
      Strings: {
        oscillator: { type: "fatsawtooth", count: 4, spread: 22 },
        envelope: { attack: 0.42, decay: 0.5, sustain: 0.82, release: 1.6 },
        filter: { Q: 0.6, type: "lowpass", rolloff: -12 },
      },
      Organ: {
        oscillator: { type: "square" },
        envelope: { attack: 0.02, decay: 0.12, sustain: 0.9, release: 0.35 },
        filter: { Q: 1, type: "lowpass", rolloff: -12 },
      },
    };

    for (const name of INSTRUMENTS) {
      const channel = new Tone.Channel({ volume: -8 }).connect(this.master);
      channel.connect(this.reverb);
      const synth = new Tone.PolySynth(
        Tone.Synth,
        specs[name] as never,
      );
      synth.maxPolyphony = 24;
      synth.volume.value = INSTRUMENT_TRIM[name];
      synth.connect(channel);
      this.instruments.set(name, synth);
      this.channels.set(name, channel);
    }

    this.kick = new Tone.MembraneSynth({
      pitchDecay: 0.03,
      octaves: 4,
      envelope: { attack: 0.001, decay: 0.34, sustain: 0, release: 0.2 },
    }).toDestination();
    this.kick.volume.value = -16;

    this.hat = new Tone.NoiseSynth({
      noise: { type: "white" },
      envelope: { attack: 0.001, decay: 0.045, sustain: 0 },
    }).toDestination();
    this.hat.volume.value = -26;

    this.snare = new Tone.NoiseSynth({
      noise: { type: "pink" },
      envelope: { attack: 0.001, decay: 0.16, sustain: 0 },
    }).toDestination();
    this.snare.volume.value = -24;

    const transport = Tone.getTransport();
    transport.bpm.value = this.state.bpm;
    transport.timeSignature = [4, 4];

    this.arpLoop = new Tone.Loop((time) => this.playStep(time), "8n");
    this.bassLoop = new Tone.Loop((time) => this.playBass(time), "2n");
    this.barLoop = new Tone.Loop((time) => this.commitPending(time), "1m");

    this.arpLoop.start(0);
    this.bassLoop.start(0);
    this.barLoop.start(0);

    this.applyVolume(this.state.volume, 0);
    this.routeInstrument(this.active);
    this.started = true;
  }

  private routeInstrument(name: Instrument) {
    for (const [key, channel] of this.channels) {
      channel.mute = key !== name;
    }
  }

  private currentSynth(): Tone.PolySynth | null {
    return this.instruments.get(this.active) ?? null;
  }

  private playStep(time: number) {
    if (!this.started) return;
    const synth = this.currentSynth();
    if (!synth) return;
    const voicing = CHORD_VOICINGS[this.chord];
    const step = this.tick % 8;
    this.tick += 1;

    // Block chords: every instrument strikes the full voicing together on the
    // beat grid, like the reference site. No arpeggio.
    if (this.active === "Guitar") {
      // Strum feel: the notes of the chord are released a few ms apart.
      if (step % 4 === 0) {
        voicing.pad.forEach((n, i) => {
          synth.triggerAttackRelease(n, "2n", time + i * 0.035, 0.42);
        });
      }
    } else if (this.active === "Piano") {
      if (step % 2 === 0) {
        synth.triggerAttackRelease(voicing.pad, "4n", time, 0.4);
      }
    } else if (this.active === "Synth") {
      if (step % 4 === 0) {
        synth.triggerAttackRelease(voicing.pad, "2n", time, 0.42);
      }
      if (step === 6) {
        synth.triggerAttackRelease(voicing.pad[2], "8n", time, 0.28);
      }
    } else if (this.active === "Strings") {
      if (step === 0) {
        synth.triggerAttackRelease(voicing.pad, "1m", time, 0.4);
      }
    } else {
      // Organ: sustained chord with a gentle top-note repeat on the back beat.
      if (step === 0) {
        synth.triggerAttackRelease(voicing.pad, "1m", time, 0.4);
      }
      if (step === 6) {
        synth.triggerAttackRelease(voicing.pad[2], "16n", time, 0.22);
      }
    }

    this.playDrums(step, time);
  }

  private playDrums(step: number, time: number) {
    if (!this.kick || !this.hat || !this.snare) return;
    if (step === 0 || step === 3 || step === 6) {
      this.kick.triggerAttackRelease("C1", "8n", time, step === 0 ? 0.9 : 0.55);
    }
    if (step % 2 === 0) {
      this.hat.triggerAttackRelease("32n", time, step % 4 === 0 ? 0.5 : 0.28);
    }
    if (step === 4) {
      this.snare.triggerAttackRelease("16n", time, 0.4);
    }
  }

  private playBass(time: number) {
    if (!this.started) return;
    // A dedicated sine bass keeps the low end clean on laptop speakers.
    if (!this.bassSynth) {
      this.bassSynth = new Tone.MonoSynth({
        oscillator: { type: "sine" },
        envelope: { attack: 0.01, decay: 0.3, sustain: 0.5, release: 0.4 },
        filter: { Q: 0.4, type: "lowpass" },
      }).toDestination();
      this.bassSynth.volume.value = -14;
    }
    this.bassSynth.triggerAttackRelease(CHORD_VOICINGS[this.chord].bass, "4n", time, 0.6);
  }

  private commitPending(_time: number) {
    // Immediate switching: the pending flag is now cleared instantly in
    // requestChord(); this bar-line callback stays only as a safety net.
    if (!this.pending) return;
    const next = this.pending;
    this.pending = null;
    this.chord = next;
    this.onChordCommitted?.(next);
  }

  /** Request a chord. It takes effect immediately, even while playing. */
  requestChord(chord: ChordName) {
    this.pending = null;
    this.chord = chord;
    this.onChordCommitted?.(chord);
    return { pending: false };
  }

  setInstrument(name: Instrument) {
    if (name === this.active) return;
    const current = this.currentSynth();
    current?.releaseAll();
    this.active = name;
    this.routeInstrument(name);
  }

  setBpm(bpm: number) {
    Tone.getTransport().bpm.rampTo(bpm, 0.15);
  }

  applyVolume(percent: number, ramp = 0.12) {
    if (!this.master) return;
    const gain = Math.max(0.0001, Math.min(1, percent / 100));
    this.master.gain.rampTo(gain * gain, ramp);
  }

  async play() {
    if (!this.started) await this.start();
    const transport = Tone.getTransport();
    if (transport.state !== "started") transport.start();
    this.state.playing = true;
  }

  pause() {
    const transport = Tone.getTransport();
    if (transport.state === "started") transport.pause();
    for (const synth of this.instruments.values()) synth.releaseAll();
    this.state.playing = false;
  }

  getWaveform(): Float32Array | null {
    const value = this.analyser?.getValue();
    return value instanceof Float32Array ? value : null;
  }

  getLevel(): number {
    const value = this.meter?.getValue();
    if (typeof value !== "number") return 0;
    // Meter reports dBFS; -60 dB maps to 0 and 0 dB maps to 1.
    return Math.max(0, Math.min(1, (value + 60) / 60));
  }

  /** Exposed for the on-page diagnostics and for manual smoke tests. */
  contextState(): string {
    return Tone.getContext().state;
  }

  dispose() {
    this.arpLoop?.dispose();
    this.bassLoop?.dispose();
    this.barLoop?.dispose();
    for (const synth of this.instruments.values()) synth.dispose();
    for (const channel of this.channels.values()) channel.dispose();
    this.kick?.dispose();
    this.hat?.dispose();
    this.snare?.dispose();
    this.bassSynth?.dispose();
    this.reverb?.dispose();
    this.meter?.dispose();
    this.analyser?.dispose();
    this.master?.dispose();
    this.started = false;
  }
}

