/*
 * AirBand - Arduino UNO firmware (serial protocol v1.4)
 * =====================================================
 * Hardware half of the AirBand instrument. The Arduino only senses and shows
 * state; every sound is rendered by the web app, which talks to this sketch
 * over USB serial at 115200 baud.
 *
 * Hardware
 *  - APDS-9960 gesture / proximity module (I2C)
 *  - B10K potentiometer (analog tempo by default; see POT_ROLE_VOLUME)
 *  - 4x4 membrane matrix keyboard (keys 1-7 = single notes do..ti)
 *  - Photoresistor module (analog tone filter: dark = muffled)
 *  - 12-LED WS2812B ring (status colours, volume arc, beat ambience)
 *  - 0.96" SSD1306 OLED (I2C, address 0x3C)
 *
 * Wiring (Arduino UNO, ATmega328P @ 16 MHz)
 *   APDS-9960    VCC -> 3V3   GND -> GND   SDA -> A4   SCL -> A5
 *   SSD1306      VCC -> 3V3   GND -> GND   SDA -> A4   SCL -> A5
 *   B10K pot     end -> 5V    end -> GND   wiper -> A0
 *   Photores.    VCC -> 5V     GND -> GND   AO -> A1  (DO unused)
 *   WS2812B      5V  -> 5V    GND -> GND   DIN -> D2 (through 470 ohm)
 *   Keyboard     pins 1-4 (rows) -> D4 D5 D6 D7
 *                pins 5-8 (cols) -> D8 D9 D10 D11
 *
 * Both I2C modules run from 3V3 on purpose: the bare APDS-9960 is not 5 V
 * tolerant, and whichever module carries the pull-up resistors must not pull
 * the bus above 3.3 V. The UNO still reads 3.3 V as a valid HIGH.
 *
 * Libraries - copy the three folders from firmware/libraries into
 * Documents/Arduino/libraries (or Sketch > Include Library > Add .ZIP
 * Library), then restart the IDE:
 *   Arduino_APDS9960   course-pack copy, accepts chip ID 0xA8 and 0xAB
 *   U8glib             course-pack copy
 *   Adafruit_NeoPixel  bundled copy
 *
 * Gesture mapping (protocol v1.4)
 *   swipe left   -> INSTRUMENT,ORGAN
 *   swipe right  -> INSTRUMENT,STRINGS
 *   swipe up     -> INSTRUMENT,GUITAR
 *   swipe down   -> INSTRUMENT,PIANO
 *   palm hold    -> PLAY,TOGGLE  (start when silent, stop while playing)
 *   pot rotation -> BPM,<40-180> (set POT_ROLE_VOLUME to 1 for volume)
 *   keys 1-7     -> NOTE,<1-7> / NOTEOFF,<1-7>  (do..ti, hold to sound)
 *   light level  -> FILTER,<0-100> (bright = open tone, dark = muffled)
 * Synth stays selectable from the web app only.
 *
 * The web app echoes after every change:
 *   STATE,<INSTRUMENT>,<CHORD>,<BPM>,<PLAYING|PAUSED>,<VOLUME>
 * OLED and ring follow that echo, so chords and camera-driven volume appear
 * on the hardware too.
 *
 * Serial test keys (Serial Monitor, 115200, newline):
 *   n / p  INSTRUMENT,NEXT / PREV      + / -  VOLUME,UP / DOWN
 *   t      PLAY,TOGGLE                 r      re-send READY
 *   1-7    NOTE,<n> for 200 ms then NOTEOFF,<n> (keyboard simulation)
 *   l      one raw photoresistor sample (polarity calibration)
 *   s      dump the last STATE received
 *   x      one raw proximity sample (palm-hold calibration)
 */

#include <Wire.h>
#include <Arduino_APDS9960.h>

#define USE_OLED 1
#define USE_RING 1
#define USE_KEYPAD 1

// Set to 1 if the light module reads a LOWER number when bright (check with
// the 'l' test key: light on the sensor must read higher, covering it lower;
// if it is the other way round, set this to 1 and re-flash).
#define PHOTO_INVERT 0

// Default: the pot drives BPM,<40-180> (absolute). Set to 1 for volume.
#define POT_ROLE_VOLUME 0

#if USE_RING
#include <Adafruit_NeoPixel.h>
#endif

#if USE_OLED
#include "U8glib.h"
#endif

#if USE_KEYPAD
#include "Keypad.h"
#endif

// ------------------------------------------------------------------ pins ---
const uint8_t PIN_POT = A0;
const uint8_t PIN_LIGHT = A1;
const uint8_t PIN_RING = 2;   // D2; the keyboard occupies D4..D11
const uint8_t RING_LEDS = 12;

// 4x4 membrane keyboard, wired exactly like the course-pack experiment
// ("矩阵键盘实验" page 3): keypad pins 1-4 = rows on D4..D7, pins 5-8 =
// columns on D8..D11. Left-to-right on the keypad tail: 1 2 3 4 5 6 7 8.
#if USE_KEYPAD
const byte KEY_ROWS = 4;
const byte KEY_COLS = 4;
const byte KEY_ROW_PINS[KEY_ROWS] = { 4, 5, 6, 7 };
const byte KEY_COL_PINS[KEY_COLS] = { 8, 9, 10, 11 };
char KEYMAP[KEY_ROWS][KEY_COLS] = {
  { '1', '2', '3', 'A' },
  { '4', '5', '6', 'B' },
  { '7', '8', '9', 'C' },
  { '*', '0', '#', 'D' },
};
Keypad keypad = Keypad(makeKeymap(KEYMAP), KEY_ROW_PINS, KEY_COL_PINS, KEY_ROWS, KEY_COLS);
#endif

// ---------------------------------------------------------------- timing ---
const uint32_t GESTURE_COOLDOWN_MS = 550;  // ignore everything right after a send
const uint32_t SAME_GESTURE_MS = 900;      // same direction cannot repeat this fast
const uint32_t POT_SEND_MS = 120;          // minimum spacing between pot lines
const uint8_t POT_CHANGE_MIN = 2;          // percent points before a line is sent
const uint32_t CHORD_FLASH_MS = 420;       // ring flash after a chord change
const uint32_t RING_PERIOD_MS = 40;        // ~25 fps is plenty for 12 LEDs
const uint32_t OLED_PERIOD_MS = 200;       // a U8glib page render costs ~60 ms

// Palm-hold play/pause (proximity engine; the library returns 255 - PDATA,
// so we work on a "closeness = 255 - level" scale: high = hand close).
const int PROX_NEAR_THRESHOLD = 165;      // closeness >= this counts as hovering (hand ~5 cm)
const int PROX_AWAY_THRESHOLD = 215;      // closeness <= this (hand far) re-arms the hold
const uint32_t PROX_HOLD_MS = 180;       // hover must last this long
const uint32_t PROX_REARM_MS = 150;      // hand away this long re-arms the sensor
const uint32_t PROX_GESTURE_GAP_MS = 600; // recent swipes suppress the hover
const uint32_t PROX_POLL_MS = 120;       // proximity polls are throttled (shared photodiodes)

// ------------------------------------------------------------- palettes ----
struct Rgb {
  uint8_t r, g, b;
};

const Rgb INSTRUMENT_COLORS[] = {
  { 200, 210, 255 },  // Piano   cool white
  { 255, 150, 40 },   // Guitar  amber
  { 210, 60, 255 },   // Synth   magenta
  { 40, 200, 200 },   // Strings teal
  { 120, 90, 255 },   // Organ   violet
};

const Rgb CHORD_COLORS[] = {
  { 60, 220, 120 },   // C
  { 255, 200, 60 },   // G
  { 240, 70, 140 },   // Am
  { 255, 110, 40 },   // F
};

const char* const INSTRUMENT_NAMES[] = { "PIANO", "GUITAR", "SYNTH", "STRINGS", "ORGAN" };
const char* const CHORD_NAMES[] = { "C", "G", "Am", "F" };

const uint8_t RING_CAP = 70;  // 12 LEDs stay inside the USB budget even fully lit

// ---------------------------------------------------------------- objects ---
#if USE_RING
Adafruit_NeoPixel strip(RING_LEDS, PIN_RING, NEO_GRB + NEO_KHZ800);
#endif

#if USE_OLED
U8GLIB_SSD1306_128X64 oled(U8G_I2C_OPT_NONE);
#endif

bool apdsOk = false;

// -------------------------------------------------------------- web state ---
struct WebState {
  char instrument[8];
  char chord[4];
  uint8_t bpm;
  uint8_t volume;
  uint8_t filter;
  bool playing;
  bool valid;
};

WebState web = { "PIANO", "C", 90, 40, 100, false, false };
bool stateSeen = false;
uint32_t flashUntil = 0;

bool oledDirty = true;
uint32_t lastOledDraw = 0;
uint32_t lastRingDraw = 0;

// ------------------------------------------------------------- protocol ----
void sendLine(const char* line) {
  Serial.println(line);
}

uint32_t lastSendAt = 0;
uint32_t lastGestureAt = 0;
char lastGestureBuf[12] = "";
const char* lastGesture = lastGestureBuf;

// Single exit point for every outgoing gesture so the debounce cannot be
// bypassed by a new code path.
bool emitGesture(const char* gesture, const char* command) {
  const uint32_t now = millis();
  if (now - lastSendAt < GESTURE_COOLDOWN_MS) return false;
  if (strcmp(gesture, lastGesture) == 0 && now - lastGestureAt < SAME_GESTURE_MS) return false;

  strncpy(lastGestureBuf, gesture, sizeof(lastGestureBuf) - 1);
  lastGestureBuf[sizeof(lastGestureBuf) - 1] = '\0';
  lastGesture = lastGestureBuf;
  lastGestureAt = now;
  lastSendAt = now;
  sendLine(command);
  return true;
}

int8_t instrumentIndex(const char* name) {
  for (uint8_t i = 0; i < 5; i++) {
    if (strcmp(name, INSTRUMENT_NAMES[i]) == 0) return (int8_t)i;
  }
  return -1;
}

int8_t chordIndex(const char* name) {
  for (uint8_t i = 0; i < 4; i++) {
    if (strcmp(name, CHORD_NAMES[i]) == 0) return (int8_t)i;
  }
  return -1;
}

// STATE,PIANO,C,90,PLAYING,55
// fields[0]=instrument [1]=chord [2]=bpm [3]=playback [4]=volume (v1.1).
// A v1.0 line has no volume field; it stays valid and keeps the old level.
void parseStateLine(char* line) {
  char* fields[5];
  uint8_t count = 0;

  char* cursor = line + 6;  // skip "STATE,"
  fields[count++] = cursor;
  while (*cursor && count < 5) {
    if (*cursor == ',') {
      *cursor = '\0';
      fields[count++] = cursor + 1;
    }
    cursor++;
  }
  if (count < 4) return;

  const int8_t inst = instrumentIndex(fields[0]);
  const int8_t chord = chordIndex(fields[1]);
  if (inst < 0 || chord < 0) return;

  const bool chordChanged = strcmp(web.chord, CHORD_NAMES[chord]) != 0;

  strncpy(web.instrument, INSTRUMENT_NAMES[inst], sizeof(web.instrument) - 1);
  web.instrument[sizeof(web.instrument) - 1] = '\0';
  strncpy(web.chord, CHORD_NAMES[chord], sizeof(web.chord) - 1);
  web.chord[sizeof(web.chord) - 1] = '\0';
  web.bpm = (uint8_t)constrain(atoi(fields[2]), 40, 180);
  web.playing = strcmp(fields[3], "PLAYING") == 0;
  if (count >= 5) web.volume = (uint8_t)constrain(atoi(fields[4]), 0, 100);
  web.valid = true;
  stateSeen = true;

  if (chordChanged) flashUntil = millis() + CHORD_FLASH_MS;
  oledDirty = true;
}

// ------------------------------------------------------------ test console ---
void handleTestKey(char c) {
  switch (c) {
    case 'n': emitGesture("T_NEXT", "INSTRUMENT,NEXT"); break;
    case 'p': emitGesture("T_PREV", "INSTRUMENT,PREV"); break;
    case '+': emitGesture("T_VOL_UP", "VOLUME,UP"); break;
    case '-': emitGesture("T_VOL_DOWN", "VOLUME,DOWN"); break;
    case 't':
      // Optimistic local flip only if the line actually went out, so the
      // play/pause logic stays in sync with the web even under debounce.
      if (emitGesture("T_PLAY", "PLAY,TOGGLE")) {
        web.playing = !web.playing;
        oledDirty = true;
      }
      break;
    case 'r': sendLine("READY"); break;
    case 'l': {
      // Raw light sample, for calibrating PHOTO_INVERT
      Serial.print("PHOTO,");
      Serial.println(analogRead(PIN_LIGHT));
      break;
    }
    case 'x': {
      // Raw proximity sample, for calibrating PROX_NEAR_THRESHOLD.
      // The library returns 255 - PDATA, i.e. LOW = hand close, HIGH = open
      // air (~255). Printed as closeness = 255 - level so higher = closer.
      const int sample = apdsOk && APDS.proximityAvailable() ? 255 - APDS.readProximity() : -1;
      Serial.print("PROX,");
      Serial.println(sample);
      break;
    }
    case '1': case '2': case '3': case '4':
    case '5': case '6': case '7': {
      // Keyboard simulation without the pad: strike then release.
      const int degree = c - '0';
      char line[12];
      snprintf(line, sizeof(line), "NOTE,%d", degree);
      sendLine(line);
      delay(200);
      snprintf(line, sizeof(line), "NOTEOFF,%d", degree);
      sendLine(line);
      break;
    }
    case 's':
      Serial.print("STATE,");
      Serial.print(web.instrument);
      Serial.print(",");
      Serial.print(web.chord);
      Serial.print(",");
      Serial.print(web.bpm);
      Serial.print(",");
      Serial.print(web.playing ? "PLAYING" : "PAUSED");
      Serial.print(",");
      Serial.println(web.volume);
      break;
    default: break;
  }
}

void pollSerial() {
  static char rx[48];
  static uint8_t rxLen = 0;

  while (Serial.available() > 0) {
    const char c = (char)Serial.read();
    if (c == '\n') {
      rx[rxLen] = '\0';
      if (rxLen > 0) {
        if (strncmp(rx, "STATE,", 6) == 0) parseStateLine(rx);
        else if (rxLen == 1) handleTestKey(rx[0]);
      }
      rxLen = 0;
    } else if (c != '\r') {
      if (rxLen < sizeof(rx) - 1) rx[rxLen++] = c;
      else rxLen = 0;  // runaway line, drop it
    }
  }
}

// ---------------------------------------------------------------- gestures ---
// One gesture = one instrument slot, sent as an absolute INSTRUMENT,<NAME>.
bool selectInstrument(uint8_t index) {
  char line[24];
  snprintf(line, sizeof(line), "INSTRUMENT,%s", INSTRUMENT_NAMES[index]);
  if (!emitGesture(INSTRUMENT_NAMES[index], line)) return false;

  // Optimistic local echo so the OLED also updates when the web is offline.
  strncpy(web.instrument, INSTRUMENT_NAMES[index], sizeof(web.instrument) - 1);
  web.instrument[sizeof(web.instrument) - 1] = '\0';
  web.valid = true;
  oledDirty = true;
  return true;
}

void pollGesture() {
  if (!apdsOk || !APDS.gestureAvailable()) return;

  switch (APDS.readGesture()) {
    case GESTURE_LEFT: selectInstrument(4); break;   // Organ
    case GESTURE_RIGHT: selectInstrument(3); break;  // Strings
    case GESTURE_UP: selectInstrument(1); break;    // Guitar
    case GESTURE_DOWN: selectInstrument(0); break;   // Piano
    default: break;
  }
}

// Palm hold = play/pause.
//
// Two library quirks must be worked around here:
//
//  1. readProximity() returns (255 - PDATA), i.e. HIGH = FAR, LOW = NEAR.
//     The original code compared against a "high means near" scale, so with
//     no hand present the level sat near 255 and the firmware believed a
//     palm was hovering - which fired PLAY,TOGGLE right after every swipe
//     ("switching instruments stopped the performance").
//  2. Every proximity read internally enables then disables the proximity
//     engine, and gestureAvailable() itself turns the gesture engine OFF
//     after reporting a gesture whenever proximity was enabled. Without
//     restoring gesture mode explicitly the swipe detection degrades
//     (left/right FIFO gets dropped).
// So: levels are interpreted near = low, and the gesture engine is explicitly
// re-enabled after every proximity poll.
void pollProximity() {
  static bool armed = true;
  static uint32_t nearSince = 0;
  static uint32_t awaySince = 0;
  static uint32_t lastPoll = 0;

  if (!apdsOk) return;

  const uint32_t now = millis();
  if (now - lastPoll < PROX_POLL_MS) return;  // throttle: leave time for gestures
  lastPoll = now;

  if (now - lastGestureAt < PROX_GESTURE_GAP_MS) {
    // A swipe just happened or a hand is moving: give the gesture engine the
    // chip to itself until things calm down again.
    nearSince = 0;
    return;
  }

  if (!APDS.proximityAvailable()) return;
  const int level = APDS.readProximity();
  if (level < 0) return;

  // Near = LOW (see note 1): a palm at ~5 cm reads roughly 0-90, open air
  // sits near 255. Thresholds below are on the "closeness" scale.
  const int closeness = 255 - level;

  if (armed) {
    if (closeness >= PROX_NEAR_THRESHOLD) {
      if (nearSince == 0) nearSince = now;
      if (now - nearSince >= PROX_HOLD_MS && emitGesture("HOLD", "PLAY,TOGGLE")) {
        web.playing = !web.playing;
        oledDirty = true;
        armed = false;
        nearSince = 0;
      }
    } else {
      nearSince = 0;
    }
  } else if (closeness <= PROX_AWAY_THRESHOLD) {
    if (awaySince == 0) awaySince = now;
    if (now - awaySince >= PROX_REARM_MS) {
      armed = true;
      awaySince = 0;
    }
  } else {
    awaySince = 0;
  }
}

// ------------------------------------------------------------------ keypad ---
#if USE_KEYPAD
// Keys 1-7 send NOTE,<n> on press and NOTEOFF,<n> on release, so the web app
// sounds the note for exactly as long as the key is held. Everything else on
// the pad is ignored.
//
// IMPORTANT: the hardware is only scanned inside getKeys() - without calling
// it every loop the key states never update and isPressed() is always false.
// We therefore drive everything off the library's own event list: getKeys()
// runs the scan and returns true when any key changed state; key[i] then
// holds the changed key with .kstate PRESSED / RELEASED (one scan each).
void pollKeypad() {
  if (!keypad.getKeys()) return;  // scan; nothing changed this pass

  for (byte i = 0; i < LIST_MAX; i++) {
    if (!keypad.key[i].stateChanged) continue;
    const char c = keypad.key[i].kchar;
    if (c < '1' || c > '7') continue;  // A-D, *, 0, # stay unused

    const int degree = c - '0';
    char line[12];
    if (keypad.key[i].kstate == PRESSED) {
      snprintf(line, sizeof(line), "NOTE,%d", degree);
      sendLine(line);
    } else if (keypad.key[i].kstate == RELEASED) {
      snprintf(line, sizeof(line), "NOTEOFF,%d", degree);
      sendLine(line);
    }
  }
}
#endif
void pollPot() {
  static float smoothed = -1;
  static uint8_t lastSent = 0;
  static bool primed = false;
  static uint32_t lastSentAt = 0;

  const int raw = analogRead(PIN_POT);
  smoothed = smoothed < 0 ? raw : smoothed + (raw - smoothed) * 0.25f;

  // Dead zones at both rails keep knob slack and ADC noise from jittering.
  int pct;
  if (smoothed < 15) pct = 0;
  else if (smoothed > 1008) pct = 100;
  else pct = (int)((smoothed - 15) * 100 / 993);

  if (!primed) {
    // Adopt the knob silently: no matter where it points at boot, it must not
    // fight the web default until the user actually turns it.
    lastSent = (uint8_t)pct;
    primed = true;
    return;
  }

#if POT_ROLE_VOLUME
  const int value = pct;
#else
  const int value = 40 + pct * 140 / 100;
#endif

  if (abs(value - (int)lastSent) < (int)POT_CHANGE_MIN) return;
  if (millis() - lastSentAt < POT_SEND_MS) return;

  lastSent = (uint8_t)value;
  lastSentAt = millis();

  char line[16];
#if POT_ROLE_VOLUME
  snprintf(line, sizeof(line), "VOLUME,%d", value);
  web.volume = (uint8_t)value;
#else
  snprintf(line, sizeof(line), "BPM,%d", value);
  web.bpm = (uint8_t)value;
#endif
  sendLine(line);
  oledDirty = true;
}

// ------------------------------------------------------------- photores. ---
// Room light -> FILTER,<0-100>: bright = open tone, hand covering the
// sensor = muffled. Same "silent until it really changes" rule as the pot:
// the boot light level is adopted quietly so a dark room does not slam the
// tone the moment the port opens.
void pollPhoto() {
  static float smoothed = -1;
  static uint8_t lastSent = 0;
  static bool primed = false;
  static uint32_t lastSentAt = 0;

  const int raw = analogRead(PIN_LIGHT);
  smoothed = smoothed < 0 ? raw : smoothed + (raw - smoothed) * 0.2f;

#if PHOTO_INVERT
  const int pct = (int)(100 - (smoothed * 100) / 1023);
#else
  const int pct = (int)((smoothed * 100) / 1023);
#endif

  if (!primed) {
    lastSent = (uint8_t)pct;
    primed = true;
    return;
  }
  if (abs(pct - (int)lastSent) < 3) return;   // shadows flicker: wide dead band
  if (millis() - lastSentAt < 150) return;

  lastSent = (uint8_t)pct;
  lastSentAt = millis();
  char line[16];
  snprintf(line, sizeof(line), "FILTER,%d", pct);
  sendLine(line);
  web.filter = (uint8_t)pct;
  oledDirty = true;
}

// ------------------------------------------------------------------ ring ----
#if USE_RING
uint8_t scale8(uint8_t value, uint8_t level) {
  return (uint16_t)value * level / 255;
}

// Beat flash while the groove plays: one bright pulse per beat, period taken
// from the echoed BPM - the ring doubles as a tempo ambience light.
uint8_t beatLevel(uint32_t now) {
  const uint32_t bpm = web.bpm < 40 ? 90 : web.bpm;
  const uint32_t period = 60000 / bpm;
  const uint32_t phase = now % period;
  return phase < period / 5 ? 60 : 16;
}

void renderRing() {
  const uint32_t now = millis();
  if (now - lastRingDraw < RING_PERIOD_MS) return;
  lastRingDraw = now;

  int8_t inst = instrumentIndex(web.instrument);
  if (inst < 0) inst = 0;
  const Rgb base = INSTRUMENT_COLORS[inst];

  const bool flash = (int32_t)(flashUntil - now) > 0;
  int8_t chord = chordIndex(web.chord);
  const Rgb accent = CHORD_COLORS[chord < 0 ? 0 : chord];

  const uint8_t restLevel = web.playing ? beatLevel(now) : 10;
  const uint8_t litCount = (uint8_t)((web.volume * RING_LEDS + 50) / 100);
  // The room light dims the ring with it: bright = 100 %, covered = 40 %.
  const uint8_t dim = (uint8_t)(40 + 60 * web.filter / 100);

  for (uint8_t i = 0; i < RING_LEDS; i++) {
    uint8_t level = (i < litCount ? 70 : restLevel);
    if (level > RING_CAP) level = RING_CAP;
    level = (uint8_t)((uint16_t)level * dim / 100);

    uint8_t r = scale8(base.r, level);
    uint8_t g = scale8(base.g, level);
    uint8_t b = scale8(base.b, level);

    if (flash) {
      const uint8_t flashLevel = (uint8_t)((uint16_t)55 * dim / 100);
      r = scale8(accent.r, flashLevel);
      g = scale8(accent.g, flashLevel);
      b = scale8(accent.b, flashLevel);
    }

    strip.setPixelColor(i, strip.Color(r, g, b));
  }
  strip.show();
}
#endif

// ------------------------------------------------------------------ oled ----
#if USE_OLED
void renderOled() {
  const uint32_t now = millis();
  if (!oledDirty || now - lastOledDraw < OLED_PERIOD_MS) return;
  lastOledDraw = now;
  oledDirty = false;

  char line[24];
  int8_t inst = instrumentIndex(web.instrument);

  oled.firstPage();
  do {
    oled.setFont(u8g_font_6x10);

    oled.drawStr(0, 9, "AirBand");
    if (!apdsOk) oled.drawStr(104, 9, "ERR");
    else oled.drawStr(104, 9, stateSeen ? "LINK" : "WAIT");

    snprintf(line, sizeof(line), "INST %s", inst >= 0 ? INSTRUMENT_NAMES[inst] : "?");
    oled.drawStr(0, 21, line);

    snprintf(line, sizeof(line), "CHORD %-2s %3dBPM", web.chord, web.bpm);
    oled.drawStr(0, 33, line);

    snprintf(line, sizeof(line), "%-5s V%3d F%3d", web.playing ? "PLAY" : "PAUSE", web.volume, web.filter);
    oled.drawStr(0, 45, line);

    oled.drawFrame(0, 50, 128, 12);
    if (web.volume > 0) {
      oled.drawBox(2, 52, (uint16_t)124 * web.volume / 100, 8);
    }
  } while (oled.nextPage());
}
#endif

// ---------------------------------------------------------------- setup ----
void setup() {
  Serial.begin(115200);
  delay(150);

  Wire.begin();

#if USE_RING
  strip.begin();
  strip.setBrightness(255);  // per-pixel levels stay below RING_CAP
  strip.clear();
  strip.show();
#endif

  // The APDS-9960 can be slow to answer on the first try after power-up.
  for (uint8_t attempt = 0; attempt < 5 && !apdsOk; attempt++) {
    if (APDS.begin()) apdsOk = true;
    else delay(200);
  }
  if (apdsOk) {
    // Full LED drive: the gesture engine sees further and reacts faster,
    // which is what makes the four swipes feel crisp.
    APDS.setLEDBoost(3);
    APDS.setGestureSensitivity(100);
  } else {
    Serial.println("ERROR,APDS9960_NOT_FOUND");
  }

  sendLine("READY");
}

// ----------------------------------------------------------------- loop ----
void loop() {
  const uint32_t now = millis();

  pollSerial();
  pollGesture();
  pollProximity();
  pollPot();
  pollPhoto();
#if USE_KEYPAD
  pollKeypad();
#endif

  // The web only echoes STATE; if the port opened while the board was still
  // booting, that first echo can be lost - ask for it again a few times.
  static uint8_t readyRetries = 0;
  static uint32_t nextRetry = 2000;
  if (!stateSeen && readyRetries < 3 && now >= nextRetry) {
  sendLine("AIRBAND,V1.4");
  sendLine("READY");
    readyRetries++;
    nextRetry = now + 2000;
  }

#if USE_RING
  renderRing();
#endif
#if USE_OLED
  renderOled();
#endif
}