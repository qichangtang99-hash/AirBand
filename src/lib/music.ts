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

const CHORD_VOICINGS: Record<ChordName, ChordVoicing> = {
  C: { pad: ["C4", "E4", "G4"], bass: "C2", arp: ["C4", "E4", "G4", "E5"] },
  G: { pad: ["B3", "D4", "G4"], bass: "G2", arp: ["G3", "B3", "D4", "G4"] },
  Am: { pad: ["A3", "C4", "E4"], bass: "A2", arp: ["A3", "C4", "E4", "A4"] },
  F: { pad: ["A3", "C4", "F4"], bass: "F2", arp: ["F3", "A3", "C4", "F4"] },
};

/** Keyboard scale (protocol NOTE,1-7): do re mi fa so la ti. */
export const NOTE_SCALE = ["C4", "D4", "E4", "F4", "G4", "A4", "B4"] as const;

export const NOTE_NAMES = ["do", "re", "mi", "fa", "so", "la", "ti"] as const;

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

  /** Dedicated synth for keyboard single notes (protocol NOTE,1-7). */
  private noteSynth: Tone.PolySynth | null = null;
  private noteChannel: Tone.Channel | null = null;

  /** Photoresistor-driven master low-pass (protocol FILTER,0-100). */
  private filter: Tone.Filter | null = null;

  /** Fixed light drum bus: a quarter of the playing level, straight to the
   *  speakers. Neither the master volume nor the light filter touch it, so
   *  the groove never fades out mid-performance and never gets loud. */
  private drumBus: Tone.Gain | null = null;

  private state: MusicState;
  private tick = 0;
  private active: Instrument = "Piano";
  private chord: ChordName = "C";
  private pending: ChordName | null = null;
  /** Chord currently sounding in sustain mode, or null when silent. */
  private sustained: ChordName | null = null;

  onChordCommitted: ((chord: ChordName) => void) | null = null;
  /** Fired on every down-beat (1 & 3 of the bar) so the LED ring can flash
   *  exactly with the drum hits instead of guessing the tempo on its own. */
  onBeat: (() => void) | null = null;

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

    this.master = new Tone.Gain(0.6);
    // The photoresistor drives this low-pass: bright room = fully open,
    // hand covering the sensor = muffled "under a blanket" tone. It sits
    // between the master gain and the speakers, so every voice (chords,
    // keyboard notes, drums, bass) gets the same treatment.
    this.filter = new Tone.Filter({ type: "lowpass", frequency: 12000, rolloff: -12 });
    this.master.connect(this.filter);
    this.filter.toDestination();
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
        envelope: { attack: 0.004, decay: 0.9, sustain: 0.55, release: 1.2 },
      },
      Guitar: {
        oscillator: { type: "sawtooth" },
        envelope: { attack: 0.003, decay: 0.7, sustain: 0.4, release: 0.8 },
        filter: { Q: 1, type: "lowpass", rolloff: -24 },
        filterEnvelope: {
          attack: 0.002,
          decay: 0.3,
          sustain: 0.4,
          release: 0.4,
          baseFrequency: 320,
          octaves: 3.4,
        },
      },
      Synth: {
        oscillator: { type: "fatsawtooth", count: 3, spread: 28 },
        envelope: { attack: 0.012, decay: 0.28, sustain: 0.55, release: 0.6 },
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
    });
    this.hat = new Tone.NoiseSynth({
      noise: { type: "white" },
      envelope: { attack: 0.001, decay: 0.045, sustain: 0 },
    });
    this.snare = new Tone.NoiseSynth({
      noise: { type: "pink" },
      envelope: { attack: 0.001, decay: 0.16, sustain: 0 },
    });

    // Light backing drums at a FIXED ratio to the chord volume (three
    // quarters): they still bypass the photoresistor filter entirely, so
    // covering the light sensor never muffles or silences the beat, but they
    // now track the master volume so drum-vs-chord balance stays constant.
    this.drumBus = new Tone.Gain(0.45).toDestination();
    this.kick.volume.value = -12;
    this.hat.volume.value = -20;
    this.snare.volume.value = -18;
    this.kick.connect(this.drumBus);
    this.hat.connect(this.drumBus);
    this.snare.connect(this.drumBus);

    const transport = Tone.getTransport();
    transport.bpm.value = this.state.bpm;
    transport.timeSignature = [4, 4];

    // Keyboard note channel: its own synth + channel, always routed, so single
    // notes layer over any chord instrument without stealing voices from the
    // sustained chord (and vice versa - no releaseAll on this path).
    this.noteChannel = new Tone.Channel({ volume: -6 }).connect(this.master);
    this.noteChannel.connect(this.reverb);
    this.noteSynth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: "triangle" },
      envelope: { attack: 0.004, decay: 0.28, sustain: 0.18, release: 0.4 },
    });
    this.noteSynth.maxPolyphony = 16;
    this.noteSynth.volume.value = -6;
    this.noteSynth.connect(this.noteChannel);
    this.activeNotes.clear();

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
    // Backing groove only: drums + bass. The chord voice is fully gesture
    // driven — it sounds while the chord hand is in view (sustain mode).
    const step = this.tick % 8;
    this.tick += 1;
    if (step === 0 || step === 4) this.onBeat?.();
    this.playDrums(step, time);
  }

  /**
   * Sustain mode: strike the full chord voicing as one block and hold it.
   * The sound keeps ringing until releaseChord() is called (hand leaves the
   * camera). Switching chords releases the old voicing first. Re-invoking
   * with the same chord is a no-op.
   */
  sustainChord(chord: ChordName) {
    if (!this.started) return;
    const synth = this.currentSynth();
    if (!synth) return;

    if (this.sustained === chord) {
      this.chord = chord;
      return;
    }
    if (this.sustained) synth.releaseAll();

    this.sustained = chord;
    this.chord = chord;
    const voicing = CHORD_VOICINGS[chord];
    const velocity = 0.5;

    if (this.active === "Guitar") {
      // Arpeggio sweep: the voicing is plucked note by note (root, third,
      // fifth, octave) like a harp / fingerpicking pattern, and every note
      // keeps ringing until release.
      const t0 = Tone.now();
      voicing.arp.forEach((note, i) => {
        synth.triggerAttack(note, t0 + i * 0.09, velocity);
      });
    } else {
      synth.triggerAttack(voicing.pad, Tone.now(), velocity);
    }
    this.onChordCommitted?.(chord);
  }

  /** Stop the sustained chord (hand left the camera / key released). */
  releaseChord() {
    if (!this.sustained) return;
    this.currentSynth()?.releaseAll();
    this.sustained = null;
  }

  get sustainedChord(): ChordName | null {
    return this.sustained;
  }

  // ---- keyboard single notes (protocol NOTE,1-7) --------------------------

  private activeNotes = new Set<number>();

  /** Start sounding scale degree \`n\` (1-7). Repeats are ignored. */
  noteOn(n: number) {
    if (!this.started || !this.noteSynth) return;
    if (n < 1 || n > NOTE_SCALE.length) return;
    if (this.activeNotes.has(n)) return;
    this.activeNotes.add(n);
    this.noteSynth.triggerAttack(NOTE_SCALE[n - 1], Tone.now(), 0.6);
  }

  /** Stop sounding scale degree \`n\` (1-7). Unknown degrees are ignored. */
  noteOff(n: number) {
    if (!this.noteSynth) return;
    if (!this.activeNotes.delete(n)) return;
    this.noteSynth.triggerRelease(NOTE_SCALE[n - 1]);
  }

  releaseAllNotes() {
    if (!this.noteSynth) return;
    this.noteSynth.releaseAll();
    this.activeNotes.clear();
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
      });
      this.bassSynth.connect(this.master!);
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

  /**
   * Request a chord: it becomes current immediately and is sustained until
   * releaseChord(). One held gesture = one continuously sounding chord.
   */
  requestChord(chord: ChordName) {
    this.pending = null;
    this.sustainChord(chord);
    return { pending: false };
  }

  setInstrument(name: Instrument) {
    if (name === this.active) return;
    this.releaseChord();
    const current = this.currentSynth();
    current?.releaseAll();
    this.active = name;
    this.routeInstrument(name);
  }

  setBpm(bpm: number) {
    Tone.getTransport().bpm.rampTo(bpm, 0.15);
  }

  /**
   * Photoresistor tone control (protocol FILTER,0-100).
   * 100 = bright room, filter fully open (~12 kHz).
   * 0 = sensor covered, strongly muffled (~200 Hz).
   * Logarithmic sweep so the change feels even across the range.
   */
  setFilter(percent: number) {
    if (!this.filter) return;
    const clamped = Math.max(0, Math.min(100, percent));
    const hz = 200 * Math.pow(60, clamped / 100);
    this.filter.frequency.rampTo(hz, 0.15);
  }

  applyVolume(percent: number, ramp = 0.12) {
    if (!this.master) return;
    const gain = Math.max(0.0001, Math.min(1, percent / 100));
    const shaped = gain * gain;
    this.master.gain.rampTo(shaped, ramp);
    // Drums ride at three quarters of the chord volume: same control curve,
    // same ramp, so the mix balance never shifts as the volume changes.
    this.drumBus?.gain.rampTo(shaped * 0.75, ramp);
  }

  async play() {
    if (!this.started) await this.start();
    // Autoplay policy: the AudioContext is only unlocked by a real user
    // gesture. Camera/serial driven play() calls are program events, so if
    // the context is still suspended the Transport loop keeps "playing"
    // silently - no drums, no ring sync. Always try to resume it first.
    const context = Tone.getContext();
    if (context.state !== "running") {
      try {
        await context.resume();
      } catch {
        /* stays suspended until a real click/keypress arrives */
      }
    }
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

  /** Best-effort audio unlock for user gestures (click/keydown anywhere). */
  unlockAudio() {
    if (!this.started) return;
    const context = Tone.getContext();
    if (context.state === "suspended") void context.resume();
  }

  dispose() {
    this.arpLoop?.dispose();
    this.bassLoop?.dispose();
    this.barLoop?.dispose();
    this.noteSynth?.dispose();
    this.noteChannel?.dispose();
    this.drumBus?.dispose();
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
    this.filter?.dispose();
    this.started = false;
  }
}

