---
AIGC:
  ContentProducer: '001191110102MAD55U9H0F10002'
  ContentPropagator: '001191110102MAD55U9H0F10002'
  Label: '1'
  ProduceID: '02ef4e01-7182-4a07-9c8f-e5d07fb6a150'
  PropagateID: '02ef4e01-7182-4a07-9c8f-e5d07fb6a150'
  ReservedCode1: '1e6318d7-f3ad-4501-a60e-6564e519418e'
  ReservedCode2: '1e6318d7-f3ad-4501-a60e-6564e519418e'
---

# AirBand Serial Protocol v1.1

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
| `INSTRUMENT,NEXT` | next instrument (wraps Piano→…→Organ→Piano) | swipe right |
| `INSTRUMENT,PREV` | previous instrument | swipe left |
| `VOLUME,UP` | +10 % (max 100) | swipe up (v1.0 style) |
| `VOLUME,DOWN` | −10 % (min 0) | swipe down (v1.0 style) |
| `VOLUME,<0-100>` | absolute level, e.g. `VOLUME,55` | analog potentiometer |
| `BPM,UP` | +5 BPM (max 180) | clockwise |
| `BPM,DOWN` | −5 BPM (min 40) | counter-clockwise |
| `BPM,<40-180>` | absolute tempo, e.g. `BPM,120` | optional analog control |
| `PLAY,TOGGLE` | start / pause the groove | wave |
| `READY` | sent once after boot; web logs it and shows "Arduino ready" | — |

Rules for the firmware:

* Send **upper-case** exactly as written above. The web parser upper-cases defensively, but do not rely on it.
* Send a command **once per gesture**. Debounce inside the firmware (the reference sketch uses a 550 ms cooldown plus a 900 ms same-gesture lockout).
* Analog sources (potentiometer) must rate-limit themselves: send only when the value moved by at least 2 points and at most one line per ~120 ms.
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

Protocol version is carried in the UI footer (`protocol v1.1`). Any breaking change —
new fields, renamed commands — bumps the minor version and is announced to both members
before firmware is re-flashed.

v1.1 (2026-12-14): added absolute `VOLUME,<n>` / `BPM,<n>` commands for the analog
potentiometer and appended the volume to the `STATE` echo. Step commands are unchanged,
and a 5-field `STATE` line is still accepted by the v1.1 firmware.

> AI生成