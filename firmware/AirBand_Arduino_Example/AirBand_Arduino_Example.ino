/*
 * AirBand — Arduino firmware reference (Protocol v1.0)
 * ---------------------------------------------------
 * NOTE: this shrinking sketch is kept only as a minimal protocol demo
 * (serial keys + STATE parser). The production firmware for the actual
 * hardware - APDS-9960 gestures, B10K volume pot, WS2812B ring, OLED - lives
 * in ../AirBand_UNO/AirBand_UNO.ino and is the one to flash for the demo.
 *
 * This sketch is the hardware half of the AirBand contract. It is deliberately
 * small: read a gesture once, filter it, print ONE line, then keep looping.
 * The web app owns the music; the Arduino owns the sensing and the physical
 * feedback (OLED / LED ring).
 *
 * What works out of the box (no extra libraries):
 *   - READY handshake
 *   - single-letter test keys from the Serial Monitor
 *   - STATE,<INSTRUMENT>,<CHORD>,<BPM>,<PLAYING|PAUSED> parser
 *   - gesture debounce (450 ms) + same-gesture lockout (1.2 s)
 *
 * Two switches below enable the real hardware when it is wired:
 *   USE_PAJ7620 -> DFRobot_PAJ7620U2 gesture sensor on I2C (A4/A5, 3.3 V)
 *   USE_OLED    -> 0.96" SSD1306 OLED via U8glib on the same I2C bus
 *
 * Test keys (115200 baud, newline ending):
 *   n = INSTRUMENT,NEXT      p = INSTRUMENT,PREV
 *   + = VOLUME,UP            - = VOLUME,DOWN
 *   ] = BPM,UP               [ = BPM,DOWN
 *   t = PLAY,TOGGLE          r = re-send READY
 *   s = print the last received STATE
 */

#include <Wire.h>

// ---------------------------------------------------------------- switches ---
#define USE_PAJ7620 0
#define USE_OLED 0

#if USE_PAJ7620
#include <DFRobot_PAJ7620U2.h>
DFRobot_PAJ7620U2 paj;
#endif

#if USE_OLED
#include <U8glib.h>
U8GLIB_SSD1306_128X64 oled(U8G_I2C_OPT_NONE);
String oledLine1 = "AirBand";
String oledLine2 = "waiting...";
bool oledDirty = true;
#endif

// ------------------------------------------------------------------ timing ---
const unsigned long GESTURE_COOLDOWN_MS = 450;   // ignore everything right after a send
const unsigned long SAME_GESTURE_MS = 1200;      // same direction cannot repeat this fast
const unsigned long STATE_REFRESH_MS = 400;      // OLED refresh period

unsigned long lastSendAt = 0;
unsigned long lastGestureAt = 0;
String lastGesture = "";

// ------------------------------------------------------------- music state ---
struct MusicState {
  String instrument = "PIANO";
  String chord = "C";
  int bpm = 90;
  bool playing = false;
  bool valid = false;
};

MusicState music;

// ------------------------------------------------------------------- output ---
void sendCommand(const String &command) {
  Serial.println(command);
  lastSendAt = millis();
}

// One place for every outgoing gesture, so the filter cannot be bypassed.
bool emitGesture(const String &gesture, const String &command) {
  unsigned long now = millis();
  if (now - lastSendAt < GESTURE_COOLDOWN_MS) return false;
  if (gesture == lastGesture && now - lastGestureAt < SAME_GESTURE_MS) return false;

  lastGesture = gesture;
  lastGestureAt = now;
  sendCommand(command);
  return true;
}

// -------------------------------------------------------------------- STATE ---
void parseStateLine(String line) {
  // STATE,PIANO,C,90,PLAYING
  if (!line.startsWith("STATE,")) return;

  int p1 = line.indexOf(',', 0);
  int p2 = line.indexOf(',', p1 + 1);
  int p3 = line.indexOf(',', p2 + 1);
  int p4 = line.indexOf(',', p3 + 1);
  if (p1 < 0 || p2 < 0 || p3 < 0 || p4 < 0) return;

  String instrument = line.substring(p1 + 1, p2);
  String chord = line.substring(p2 + 1, p3);
  int bpm = line.substring(p3 + 1, p4).toInt();
  String playback = line.substring(p4 + 1);

  music.instrument = instrument;
  music.chord = chord;
  music.bpm = bpm;
  music.playing = playback == "PLAYING";
  music.valid = true;

#if USE_OLED
  oledLine1 = music.instrument + "  " + music.chord;
  oledLine2 = String(music.bpm) + " BPM  " + (music.playing ? "PLAY" : "PAUSE");
  oledDirty = true;
#endif

  // Hook for the LED ring: map instrument / playback to colours here.
  onStateChanged();
}

void onStateChanged() {
  // TODO (partner): drive WS2812B ring — e.g. colour per instrument,
  // pulse while playing, dim while paused.
}

// -------------------------------------------------------------- test console ---
void handleSerialByte(char c) {
  switch (c) {
    case 'n': emitGesture("TEST_NEXT", "INSTRUMENT,NEXT"); break;
    case 'p': emitGesture("TEST_PREV", "INSTRUMENT,PREV"); break;
    case '+': emitGesture("TEST_VOL_UP", "VOLUME,UP"); break;
    case '-': emitGesture("TEST_VOL_DOWN", "VOLUME,DOWN"); break;
    case ']': emitGesture("TEST_BPM_UP", "BPM,UP"); break;
    case '[': emitGesture("TEST_BPM_DOWN", "BPM,DOWN"); break;
    case 't': emitGesture("TEST_PLAY", "PLAY,TOGGLE"); break;
    case 'r': sendCommand("READY"); break;
    case 's':
      Serial.print("STATE?,");
      Serial.print(music.instrument);
      Serial.print(",");
      Serial.print(music.chord);
      Serial.print(",");
      Serial.print(music.bpm);
      Serial.print(",");
      Serial.println(music.playing ? "PLAYING" : "PAUSED");
      break;
    default: break;  // ignore '\r', '\n', and anything else
  }
}

// --------------------------------------------------------------- PAJ gestures ---
void pollGestureSensor() {
#if USE_PAJ7620
  // getGesture() is non-blocking in high-rate mode: it just reads the flag
  // registers and returns eGestureNone when nothing happened.
  DFRobot_PAJ7620U2::eGesture_t g = paj.getGesture();
  switch (g) {
    case DFRobot_PAJ7620U2::eGestureRight: emitGesture("RIGHT", "INSTRUMENT,NEXT"); break;
    case DFRobot_PAJ7620U2::eGestureLeft: emitGesture("LEFT", "INSTRUMENT,PREV"); break;
    case DFRobot_PAJ7620U2::eGestureUp: emitGesture("UP", "VOLUME,UP"); break;
    case DFRobot_PAJ7620U2::eGestureDown: emitGesture("DOWN", "VOLUME,DOWN"); break;
    case DFRobot_PAJ7620U2::eGestureClockwise: emitGesture("CW", "BPM,UP"); break;
    case DFRobot_PAJ7620U2::eGestureAntiClockwise: emitGesture("CCW", "BPM,DOWN"); break;
    case DFRobot_PAJ7620U2::eGestureWave: emitGesture("WAVE", "PLAY,TOGGLE"); break;
    default: break;
  }
#endif
}

// ------------------------------------------------------------------- OLED ---
void drawOled() {
#if USE_OLED
  if (!oledDirty) return;
  oledDirty = false;
  oled.firstPage();
  do {
    oled.setFont(u8g_font_6x10);
    oled.drawStr(2, 12, oledLine1.c_str());
    oled.drawStr(2, 30, oledLine2.c_str());
    oled.drawStr(2, 50, "AirBand v1.0");
  } while (oled.nextPage());
#endif
}

// ------------------------------------------------------------------ setup ---
void setup() {
  Serial.begin(115200);
  delay(200);  // let the USB CDC port settle on boards that need it

  Wire.begin();

#if USE_PAJ7620
  while (paj.begin() != 0) {
    Serial.println("ERROR,PAJ7620_NOT_FOUND");
    delay(500);
  }
  paj.setGestureHighRate(true);
#endif

#if USE_OLED
  // U8glib picks up the I2C bus started above.
#endif

  Serial.println("READY");
}

// ------------------------------------------------------------------- loop ---
void loop() {
  // 1. Input from the web app (STATE echo) or the test console.
  static String rx = "";
  while (Serial.available() > 0) {
    char c = (char)Serial.read();
    if (c == '\n') {
      String line = rx;
      line.trim();
      if (line.length()) {
        if (line.startsWith("STATE,")) parseStateLine(line);
        else if (line.length() == 1) handleSerialByte(line[0]);
      }
      rx = "";
    } else if (c != '\r') {
      rx += c;
      if (rx.length() > 96) rx = "";  // protect the small SRAM
    }
  }

  // 2. Gesture polling (non-blocking).
  pollGestureSensor();

  // 3. Physical feedback, throttled.
  static unsigned long lastDraw = 0;
  if (millis() - lastDraw > STATE_REFRESH_MS) {
    lastDraw = millis();
    drawOled();
  }
}
