---
AIGC:
  ContentProducer: '001191110102MAD55U9H0F10002'
  ContentPropagator: '001191110102MAD55U9H0F10002'
  Label: '1'
  ProduceID: '60945fe2-7499-4293-87b4-8f0f89327774'
  PropagateID: '60945fe2-7499-4293-87b4-8f0f89327774'
  ReservedCode1: 'bce75431-f7e3-4715-8f35-03e0775b8037'
  ReservedCode2: 'bce75431-f7e3-4715-8f35-03e0775b8037'
---

# AirBand Serial Protocol v1.4

The contract between the Arduino subsystem (sensor + OLED + LEDs) and the AirBand web
application. Both sides can be developed and tested independently as long as they follow
this document.

---

## 1. Transport

| Parameter | Value |
| --- | --- |
| Physical link | USB CDC serial (Arduino UNO over USB) |
| Baud rate | **115200** |
| Encoding | ASCII text |
| Line terminator | `\n` (LF). `\r\n` is tolerated on input. |
| Direction | Bidirectional |
| Web side | Desktop Chrome / Edge, page served from `https://` or `localhost` |

Every message is a single line. No binary framing, no checksums — keep it visible in a
Serial Monitor so both people can debug with the same tool.

## 2. Arduino → web (commands)

One gesture produces exactly one line.

| Line | Meaning on the web app | Typical gesture |
| --- | --- | --- |
| `INSTRUMENT,<NAME>` | select that instrument directly, e.g. `INSTRUMENT,GUITAR` (v1.2) | left / right swipe slots (Organ / Strings) |
| `INSTRUMENT,NEXT` | next instrument (wraps Piano→…→Organ→Piano) | swipe up |
| `INSTRUMENT,PREV` | previous instrument | swipe down |
| `VOLUME,UP` | +10 % (max 100) | — |
| `VOLUME,DOWN` | −10 % (min 0) | — |
| `VOLUME,<0-100>` | absolute level, e.g. `VOLUME,55` | analog potentiometer (volume role) |
| `BPM,UP` | +5 BPM (max 180) | — |
| `BPM,DOWN` | −5 BPM (min 40) | — |
| `BPM,<40-180>` | absolute tempo, e.g. `BPM,120` | analog potentiometer (tempo role) |
| `PLAY,TOGGLE` | start / pause the groove | web app only (camera gesture / buttons); the sensor no longer sends it |
| `NOTE,<1-7>` | start sounding that scale degree (do..ti, v1.3) | membrane keyboard keys 1-7, held |
| `NOTEOFF,<1-7>` | stop sounding that degree (v1.3) | keyboard key released |
| `FILTER,<0-100>` | master low-pass cutoff: 100 = bright/open (~12 kHz), 0 = covered/muffled (~200 Hz) (v1.4) | photoresistor, ambient light |
| `READY` | sent once after boot; web logs it and shows "Arduino ready" | — |

Rules for the firmware:

* Send **upper-case** exactly as written above. The web parser upper-cases defensively, but do not rely on it.
* Send a command **once per gesture**. Debounce inside the firmware (the reference sketch uses a 550 ms cooldown plus a 900 ms same-gesture lockout).
* Analog sources (potentiometer) must rate-limit themselves: send only when the value moved by at least 2 points and at most one line per ~120 ms.
* Keyboard notes are **event pairs**: `NOTE,<n>` on press, `NOTEOFF,<n>` on release. The web engine keeps each note ringing independently, so notes and camera-driven chords never block each other.
* Light sensors rate-limit the same way (≥ 3 points of change, one line per ~150 ms); the boot light level is adopted silently so a dark room cannot slam the tone at connect time.
* Never send more than ~10 lines per second.
* Unknown lines are ignored by the web app and shown in the monitor as `(unparsed)` — useful while debugging, but the demo should be clean.

## 3. Web → Arduino (state echo)

After **every** state change the web app sends one line:

```
STATE,<INSTRUMENT>,<CHORD>,<BPM>,<PLAYING|PAUSED>,<VOLUME>
```

Examples:

```
STATE,PIANO,C,90,PLAYING,55
STATE,GUITAR,Am,95,PAUSED,30
STATE,STRINGS,F,120,PLAYING,100
```

| Field | Values |
| --- | --- |
| `STATE` | literal |
| instrument | `PIANO` `GUITAR` `SYNTH` `STRINGS` `ORGAN` |
| chord | `C` `G` `Am` `F` |
| BPM | integer 40–180 |
| playback | `PLAYING` or `PAUSED` |
| volume | integer 0–100 (added in v1.1; firmware may ignore it) |

Firmware behaviour:

1. Parse 5–6 comma-separated fields; ignore malformed lines. A 5-field line (v1.0) is still valid and keeps the previous volume.
2. Store them in a small struct.
3. Refresh OLED / RGB ring in `loop()` (never inside the serial handler).

The echo is also what makes the two halves *feel* like one instrument: the physical
display always shows what the website is currently playing, even when the chord came
from the camera.

## 4. State model on the web side

```ts
interface MusicState {
  instrumentIndex: number;   // 0..4  -> Piano, Guitar, Synth, Strings, Organ
  chord: "C" | "G" | "Am" | "F";
  bpm: number;               // 40..180, step 5
  volume: number;            // 0..100, step 10
  playing: boolean;
  pendingChord: ChordName | null;  // queued, applies on the next bar
}
```

Command precedence:

* `INSTRUMENT,*` / `VOLUME,*` / `BPM,*` apply immediately.
* `PLAY,TOGGLE` starts or pauses the Tone.js transport immediately.
* A chord change (camera gesture, keyboard `1–4`, or simulator `CHORD,x`) is applied **immediately when paused**, and **queued to the next bar line when playing** (at 90 BPM a bar is ≈2.67 s).

## 5. Timing expectations

Two different latencies, measured separately (see report §7.2):

| Metric | Target | How to measure |
| --- | --- | --- |
| Gesture → UI acknowledgement | ≤ 500 ms | Detection HUD shows vision inference time; log line records how long the pose was held (`held 231 ms`) |
| Confirmed chord → audible change | immediate (sustain) | The chord is struck the moment the pose commits; there is no bar quantisation any more |
| Arduino gesture → web reaction | ≈ 1 frame + 550 ms max cooldown | Serial monitor timestamps |

A 220 ms hold requirement means the fastest possible confirmation is ≈220 ms + inference
(typically 15–40 ms on a laptop GPU, 40–80 ms on CPU).

## 6. Testing without hardware

**Web side:** open the app → *Simulator* tab. Every command button goes through the same
reducer as the serial input and prints `[RX] ...`.

**Arduino side:** open the Serial Monitor at 115200 and type the message, or use the
reference sketch's single-letter shortcuts:

```
n  -> INSTRUMENT,NEXT      p -> INSTRUMENT,PREV
+  -> VOLUME,UP            - -> VOLUME,DOWN
]  -> BPM,UP               [ -> BPM,DOWN
space or t -> PLAY,TOGGLE  r -> re-send READY
s  -> print current STATE snapshot
```

**End-to-end checklist**

1. Upload firmware, wait for `READY` in the monitor, then **close the monitor**.
2. Open the page → *Hardware* tab → `Connect Arduino` → pick the port.
3. Send one gesture; the monitor should show `[RX] INSTRUMENT,NEXT` and `[TX] STATE,GUITAR,C,90,PAUSED`.
4. Confirm the OLED updated. Press play in the web app; the OLED should show `PLAYING`.
5. Unplug the USB cable: the page must stay usable (badge switches to "Simulation", no crash).

## 7. Versioning

Protocol version is carried in the UI footer (`protocol v1.2`). Any breaking change —
new fields, renamed commands — bumps the minor version and is announced to both members
before firmware is re-flashed.

v1.1 (2026-12-14): added absolute `VOLUME,<n>` / `BPM,<n>` commands for the analog
potentiometer and appended the volume to the `STATE` echo. Step commands are unchanged,
and a 5-field `STATE` line is still accepted by the v1.1 firmware.

v1.2 (2026-12-14): added `INSTRUMENT,<NAME>` so the four gesture slots select four
specific instruments directly (the fifth stays web/simulator-only).

v1.3 (2026-12-14): added `NOTE,<1-7>` / `NOTEOFF,<1-7>` from the 4x4 membrane
keyboard; single notes layer over camera-driven chords on a dedicated synth voice.
Gesture slots remapped: left=PIANO right=GUITAR up=STRINGS down=ORGAN.

v1.4 (2026-12-14): added `FILTER,<0-100>` driven by the photoresistor - the web
app sweeps a master low-pass (200 Hz .. 12 kHz) so covering the sensor muffles the
whole mix; the LED ring dims with room light. Gesture slots remapped again:
left=ORGAN right=STRINGS up=GUITAR down=PIANO.

> AI生成