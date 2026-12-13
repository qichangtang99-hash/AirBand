import {
  FilesetResolver,
  GestureRecognizer,
  type GestureRecognizerResult,
} from "@mediapipe/tasks-vision";

const asset = (path: string) => `${import.meta.env.BASE_URL}${path}`;

/**
 * Camera + MediaPipe hand landmark pipeline.
 *
 * The wasm runtime and the gesture model are copied into /public during setup,
 * so recognition starts instantly and keeps working without any network access
 * (important for a live demo on campus Wi-Fi).
 */
export class HandTracker {
  private recognizer: GestureRecognizer | null = null;
  private raf = 0;
  private running = false;
  private lastVideoTime = -1;

  onResult:
    | ((result: GestureRecognizerResult, video: HTMLVideoElement, inferenceMs: number) => void)
    | null = null;
  onError: ((message: string) => void) | null = null;

  get ready(): boolean {
    return this.recognizer !== null;
  }

  async init(): Promise<void> {
    if (this.recognizer) return;
    const fileset = await FilesetResolver.forVisionTasks(asset("mediapipe/wasm"));
    const common = {
      runningMode: "VIDEO" as const,
      numHands: 2,
      minHandDetectionConfidence: 0.55,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    };
    try {
      this.recognizer = await GestureRecognizer.createFromOptions(fileset, {
        ...common,
        baseOptions: {
          modelAssetPath: asset("models/gesture_recognizer.task"),
          delegate: "GPU",
        },
      });
    } catch {
      // Some integrated GPUs / remote sessions cannot create a WebGL context.
      this.recognizer = await GestureRecognizer.createFromOptions(fileset, {
        ...common,
        baseOptions: {
          modelAssetPath: asset("models/gesture_recognizer.task"),
          delegate: "CPU",
        },
      });
    }
  }

  start(video: HTMLVideoElement) {
    if (!this.recognizer) throw new Error("Hand tracker was not initialised");
    if (this.running) return;
    this.running = true;
    const loop = () => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);
      if (!this.recognizer) return;
      if (video.readyState < 2) return;
      if (video.currentTime === this.lastVideoTime) return;
      this.lastVideoTime = video.currentTime;
      try {
        const start = performance.now();
        const result = this.recognizer.recognizeForVideo(video, start);
        this.onResult?.(result, video, performance.now() - start);
      } catch (error) {
        if (error instanceof Error && /closed|disposed/i.test(error.message)) return;
        this.onError?.(error instanceof Error ? error.message : String(error));
      }
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.lastVideoTime = -1;
  }

  dispose() {
    this.stop();
    this.recognizer?.close();
    this.recognizer = null;
  }
}

export async function openCamera(video: HTMLVideoElement): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("This browser cannot access the camera (getUserMedia unavailable).");
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" },
    audio: false,
  });
  video.srcObject = stream;
  await video.play().catch(() => undefined);
  return stream;
}

export function stopStream(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => track.stop());
}

/** Draws the 21 hand landmarks and the bone connections on a 2D canvas. */
const CONNECTIONS: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

export function drawHand(
  ctx: CanvasRenderingContext2D,
  landmarks: Array<{ x: number; y: number }>,
  width: number,
  height: number,
  accent: string,
  clear = true,
) {
  if (clear) ctx.clearRect(0, 0, width, height);
  if (!landmarks.length) return;

  ctx.lineWidth = Math.max(2, width / 320);
  ctx.lineCap = "round";
  ctx.strokeStyle = accent;
  ctx.shadowColor = accent;
  ctx.shadowBlur = 12;

  for (const [a, b] of CONNECTIONS) {
    const p1 = landmarks[a];
    const p2 = landmarks[b];
    if (!p1 || !p2) continue;
    ctx.beginPath();
    // Mirror horizontally so the overlay matches the selfie view.
    ctx.moveTo((1 - p1.x) * width, p1.y * height);
    ctx.lineTo((1 - p2.x) * width, p2.y * height);
    ctx.stroke();
  }

  ctx.shadowBlur = 0;
  ctx.fillStyle = "rgba(255,255,255,0.92)";
  for (const point of landmarks) {
    ctx.beginPath();
    ctx.arc((1 - point.x) * width, point.y * height, Math.max(2.2, width / 260), 0, Math.PI * 2);
    ctx.fill();
  }
}
