---
AIGC:
  ContentProducer: '001191110102MAD55U9H0F10002'
  ContentPropagator: '001191110102MAD55U9H0F10002'
  Label: '1'
  ProduceID: '0dbc3909-b017-4e1e-8f88-b8a3748d8e0b'
  PropagateID: '0dbc3909-b017-4e1e-8f88-b8a3748d8e0b'
  ReservedCode1: '7fdb5e7a-ba60-486f-adaa-f0a59800fcba'
  ReservedCode2: '7fdb5e7a-ba60-486f-adaa-f0a59800fcba'
---

# AirBand

**A hybrid gesture-controlled music performance system.**
Webcam hand shapes select chords. A physical Arduino gesture sensor switches instruments, volume, tempo and playback. Everything is synthesised in the browser with Tone.js — no samples, no server, no cloud.

BE202 *Introduction to Sensors and Instruments* · Group 14

---

## Why it is built this way

The project has two independent halves that meet at a documented serial contract:

```
┌──────────────┐   MediaPipe    ┌──────────────────────┐   Tone.js   ┌──────────┐
│  Webcam      │ ─────────────► │  AirBand web app     │ ──────────► │ Speakers │
│  hand shapes │  21 landmarks  │  music state machine │             └──────────┘
└──────────────┘                └──────────┬───────────┘
                                           │  USB serial 115200, ASCII lines
                                ┌──────────▼───────────┐
                                │ Arduino + sensor     │  ← instruments / volume / play
                                │ OLED + LED ring      │  ← STATE echo for feedback
                                └──────────────────────┘
```

* **Camera → chords** (this repo): 1 finger = C, 2 = G, 3 = Am, open hand = F.
* **Sensor → instruments** (partner's firmware): swipe right / left = next / previous instrument, swipe up = play, swipe down = pause, potentiometer = volume. The 12-LED ring and OLED mirror whatever the web app is playing.
* Both inputs feed one music state machine, so a chord change requested while playing is queued and lands on the **next bar line** instead of cutting the groove.

The full contract is in [`docs/PROTOCOL.md`](docs/PROTOCOL.md).

## Features (v1.0)

- **Offline-first**: MediaPipe wasm + gesture model and all audio are bundled/local. After the first load the page works without any network request.
- **Five synthesised instruments** — Piano, Guitar, Synth, Strings, Organ — with distinct envelopes and filters.
- **Band-style backing** — bass line, kick/hat/snare groove, 4/4 transport, 90 BPM default, 40–180 BPM range.
- **Stable pose detection** — rotation-invariant finger counting from 21 landmarks, plus a hold timer (default 220 ms) and cooldown so a shaky hand never retriggers.
- **Bar-quantised chord changes** — no mid-beat jumps.
- **Web Serial bridge** — connect/disconnect, line parser, automatic `STATE` echo, graceful unplug handling.
- **Simulator mode** — every hardware command and every camera chord is playable from the UI, so the website is fully demo-able before the Arduino exists.
- **Serial monitor** — `[SYSTEM] [RX] [TX] [CAMERA] [ERROR]` prefixed log, 120 line history.
- **Keyboard play** — `1–4` chords, `space` play/pause, `←/→` instrument, `↑/↓` volume.
- **Live visualisation** — hand skeleton overlay, finger meter, waveform and level meter.

## Quick start

```bash
npm install
npm run dev        # http://127.0.0.1:5173
```

Production build:

```bash
npm run build      # -> dist/
npm run preview    # http://127.0.0.1:4173
```

`npm run typecheck` runs TypeScript in strict mode.

## Deploy to GitHub Pages

The repo already contains `.github/workflows/deploy.yml`.

1. Push the folder to a GitHub repository (`main` branch).
2. Repository → **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. Every push to `main` builds and publishes to `https://<user>.github.io/<repo>/`.

`vite.config.ts` uses `base: "./"`, so the same `dist/` also works from a sub-folder, a USB stick, or a custom domain. No server-side code is required.

> Web Serial and camera access require **https://** or **localhost**. GitHub Pages provides https, so both work there. Opening `dist/index.html` straight from the file system will *not* give you camera/serial permissions.

## Browser support

| Feature | Requirement |
| --- | --- |
| Camera + hand tracking | Any modern Chromium/Firefox/Safari with WebGL or WASM |
| Web Serial (Arduino) | Desktop **Chrome / Edge 89+**, `https://` or `localhost` |
| Audio | Any browser; requires one click (autoplay policy) |

Safari and Firefox can still run the camera + audio + simulator; only the serial link is Chromium-only.

## Project layout

```
src/
  App.tsx                 orchestration: state, serial, vision, keyboard
  types.ts                domain types (MusicState, Detection, logs)
  lib/
    protocol.ts           Serial Protocol v1.0: parse / serialise / reducer
    music.ts              Tone.js engine (5 instruments, bass, drums, bar quantise)
    gestures.ts           landmark → finger count → chord, PoseStabilizer
    vision.ts             MediaPipe GestureRecognizer wrapper + skeleton drawing
    serial.ts             defensive Web Serial wrapper
  components/
    Landing.tsx           camera-first entry screen
    Stage.tsx             video, hand overlay, pose HUD
    Panels.tsx            instrument / chord / hardware / simulator tabs + log console
    Visualizer.tsx        waveform + level meter
public/
  mediapipe/wasm/         MediaPipe runtime (local copy)
  models/gesture_recognizer.task
firmware/
  AirBand_UNO/            production sketch (UNO + APDS-9960 + pot + ring + OLED)
  libraries/              the three libraries it needs, ready to copy into Arduino/libraries
  AirBand_Arduino_Example/  minimal protocol-only sketch (superseded by AirBand_UNO)
docs/
  PROTOCOL.md             the contract both halves must follow (v1.1)
```

## Troubleshooting

**`INFO: Created TensorFlow Lite XNNPACK delegate for CPU`**
Printed by the MediaPipe wasm runtime through `console.error`. It is informational, not an error.

**Camera stays black / “Camera permission was blocked”**
Allow camera access in the address bar, close other apps holding the camera, and make sure the page is served from `localhost` or `https`.

**`Connect Arduino` does nothing / no port in the list**
Use desktop Chrome or Edge, close the Arduino IDE Serial Monitor (it holds the port), and check the USB cable carries data.

**No sound**
Click once anywhere (autoplay policy). The diagnostics hook `window.__airband.getContextState()` should return `"running"`.

**Chords change too easily / not easily enough**
The **Chords** tab exposes the hold time (100–600 ms). 200–260 ms works well in normal room light.

**Arduino receives nothing**
Check baud rate 115200, `\n` line endings, and that both sides share a common ground through USB.

## Roadmap (not in v1.0)

- Performance recording (canvas + audio mux) and loop tracks.
- Two-hand mode: one hand shapes the chord, the other shapes volume/tone.
- Scale-aware chord sets and more instruments.
- Optional OLED mirror of the serial monitor for on-stage debugging.

## Credits

Reference interaction concept: [Gesture Synth](https://synthgesture.com/) (inspiration only — no code or assets copied).
Hand tracking: [MediaPipe Tasks Vision](https://ai.google.dev/edge/mediapipe/solutions/vision/gesture_recognizer/web_js).
Audio: [Tone.js](https://tonejs.github.io/).
Serial: [Web Serial API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Serial_API).

---

## 中文速览

- `npm install && npm run dev` 即可本地运行；摄像头和弦 + 模拟器 + 串口三套输入共用一套音乐状态机。
- 手势：1 指 C、2 指 G、3 指 Am、张开手掌 F；需要稳定保持约 220 ms 才确认，避免抖动误触。
- 硬件接口：115200 波特率、ASCII 文本、`\n` 结尾；Arduino 发 `INSTRUMENT,NEXT`、`VOLUME,55` 等指令，网页回 `STATE,PIANO,C,90,PLAYING,55`。详见 `docs/PROTOCOL.md`。
- 搭档直接烧 `firmware/AirBand_UNO/AirBand_UNO.ino`，接线与装库步骤见同目录 `README.md`。
- 部署：推到 GitHub，仓库 Settings → Pages 选择 GitHub Actions，即可得到 https 地址（摄像头与串口都需要 https 或 localhost）。

> AI生成