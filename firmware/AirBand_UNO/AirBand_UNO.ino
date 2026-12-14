/*
 * AirBand - Arduino UNO firmware (serial protocol v1.1)
 * =====================================================
 * Hardware half of the AirBand instrument. The Arduino only senses and shows
 * state; every sound is rendered by the web app, which talks to this sketch
 * over USB serial at 115200 baud.
 *
 * Hardware
 *  - APDS-9960 gesture / proximity module (I2C)
 *  - B10K potentiometer (analog volume; see POT_ROLE_VOLUME for BPM)
 *  - 12-LED WS2812B ring (status colours + volume arc)
 *  - 0.96" SSD1306 OLED (I2C, address 0x3C)
 *
 * Wiring (Arduino UNO, ATmega328P @ 16 MHz)
 *   APDS-9960    VCC -> 3V3   GND -> GND   SDA -> A4   SCL -> A5
 *   SSD1306      VCC -> 3V3   GND -> GND   SDA -> A4   SCL -> A5
 *   B10K pot     end -> 5V    end -> GND   wiper -> A0
 *   WS2812B      5V  -> 5V    GND -> GND   DIN -> D6 (through 470 ohm)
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
 * Gesture mapping
 *   swipe right  -> INSTRUMENT,NEXT
 *   swipe left   -> INSTRUMENT,PREV
 *   swipe up     -> PLAY,TOGGLE while paused  (raise hand to start)
 *   swipe down   -> PLAY,TOGGLE while playing (lower hand to stop)
 *   pot rotation -> VOLUME,<0-100>            (absolute value)
 *
 * The web app echoes after every change:
 *   STATE,<INSTRUMENT>,<CHORD>,<BPM>,<PLAYING|PAUSED>,<VOLUME>
 * OLED and ring follow that echo, so chords and camera-driven volume appear
 * on the hardware too.
 *
 * Serial test keys (Serial Monitor, 115200, newline):
 *   n / p  INSTRUMENT,NEXT / PREV      + / -  VOLUME,UP / DOWN
 *   t      PLAY,TOGGLE                 r      re-send READY
 *   s      dump the last STATE received
 */

#include <Wire.h>
#include <Arduino_APDS9960.h>

#define USE_OLED 1
#define USE_RING 1

// Set to 0 to let the pot drive BPM,<40-180> instead of the volume.
#define POT_ROLE_VOLUME 1

#if USE_RING
#include <Adafruit_NeoPixel.h>
#endif

#if USE_OLED
#include "U8glib.h"
#endif

// ------------------------------------------------------------------ pins ---
const uint8_t PIN_POT = A0;
const uint8_t PIN_RING = 6;
const uint8_t RING_LEDS = 12;

// ---------------------------------------------------------------- timing ---
const uint32_t GESTURE_COOLDOWN_MS = 550;  // ignore everything right after a send
const uint32_t SAME_GESTURE_MS = 900;      // same direction cannot repeat this fast
const uint32_t POT_SEND_MS = 120;          // minimum spacing between pot lines
const uint8_t POT_CHANGE_MIN = 2;          // percent points before a line is sent
const uint32_t CHORD_FLASH_MS = 420;       // ring flash after a chord change
const uint32_t RING_PERIOD_MS = 40;        // ~25 fps is plenty for 12 LEDs
const uint32_t OLED_PERIOD_MS = 200;       // a U8glib page render costs ~60 ms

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

const uint8_t RING_CAP = 45;  // 12 LEDs must stay well inside the USB current budget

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
  bool playing;
  bool valid;
};

WebState web = { "PIANO", "C", 90, 40, false, false };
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
const char* lastGesture = "";

// Single exit point for every outgoing gesture so the debounce cannot be
// bypassed by a new code path.
bool emitGesture(const char* gesture, const char* command) {
  const uint32_t now = millis();
  if (now - lastSendAt < GESTURE_COOLDOWN_MS) return false;
  if (gesture == lastGesture && now - lastGestureAt < SAME_GESTURE_MS) return false;

  lastGesture = gesture;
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
void pollGesture() {
  if (!apdsOk || !APDS.gestureAvailable()) return;

  switch (APDS.readGesture()) {
    case GESTURE_RIGHT: emitGesture("RIGHT", "INSTRUMENT,NEXT"); break;
    case GESTURE_LEFT: emitGesture("LEFT", "INSTRUMENT,PREV"); break;
    case GESTURE_UP:
      // Raise the hand to start; nothing happens while already playing, so a
      // stray upward swipe can never stop the groove.
      if (!web.playing && emitGesture("UP", "PLAY,TOGGLE")) {
        web.playing = true;
        oledDirty = true;
      }
      break;
    case GESTURE_DOWN:
      if (web.playing && emitGesture("DOWN", "PLAY,TOGGLE")) {
        web.playing = false;
        oledDirty = true;
      }
      break;
    default: break;
  }
}

// ------------------------------------------------------------------- pot ----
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

// ------------------------------------------------------------------ ring ----
#if USE_RING
uint8_t scale8(uint8_t value, uint8_t level) {
  return (uint16_t)value * level / 255;
}

// 1.4 s breathing triangle, level 16..30, while the groove plays.
uint8_t pulseLevel(uint32_t now) {
  const uint16_t phase = (now / 7) % 200;
  const uint16_t tri = phase < 100 ? phase : 200 - phase;
  return (uint8_t)(16 + tri * 14 / 100);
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

  const uint8_t restLevel = web.playing ? pulseLevel(now) : 10;
  const uint8_t litCount = (uint8_t)((web.volume * RING_LEDS + 50) / 100);

  for (uint8_t i = 0; i < RING_LEDS; i++) {
    uint8_t level = (i < litCount ? 60 : 6);
    if (level > RING_CAP) level = RING_CAP;

    uint8_t r = scale8(base.r, level);
    uint8_t g = scale8(base.g, level);
    uint8_t b = scale8(base.b, level);

    if (flash) {
      r = scale8(accent.r, 55);
      g = scale8(accent.g, 55);
      b = scale8(accent.b, 55);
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

    snprintf(line, sizeof(line), "%-5s VOL %3d%%", web.playing ? "PLAY" : "PAUSE", web.volume);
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
  if (apdsOk) APDS.setGestureSensitivity(95);
  else Serial.println("ERROR,APDS9960_NOT_FOUND");

  sendLine("READY");
}

// ----------------------------------------------------------------- loop ----
void loop() {
  const uint32_t now = millis();

  pollSerial();
  pollGesture();
  pollPot();

  // The web only echoes STATE; if the port opened while the board was still
  // booting, that first echo can be lost - ask for it again a few times.
  static uint8_t readyRetries = 0;
  static uint32_t nextRetry = 2000;
  if (!stateSeen && readyRetries < 3 && now >= nextRetry) {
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