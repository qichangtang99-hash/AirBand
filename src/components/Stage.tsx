import { useEffect, useRef } from "react";
import type { Detection } from "../types";

interface Props {
  videoRef: React.RefObject<HTMLVideoElement>;
  canvasRef: React.RefObject<HTMLCanvasElement>;
  cameraOn: boolean;
  detection: Detection | null;
  chord: string;
  pendingChord: string | null;
  playing: boolean;
  onEnableCamera: () => void;
  cameraError: string | null;
  visionReady: boolean;
}

const POSE_LABEL: Record<number, string> = {
  0: "no pose",
  1: "one finger",
  2: "two fingers",
  3: "three fingers",
  4: "four fingers",
  5: "open hand",
};

export function Stage({
  videoRef,
  canvasRef,
  cameraOn,
  detection,
  chord,
  pendingChord,
  playing,
  onEnableCamera,
  cameraError,
  visionReady,
}: Props) {
  const frameRef = useRef<HTMLDivElement | null>(null);

  // Keep the overlay pixel-exact with the video so landmarks sit on the hand.
  useEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    const sync = () => {
      if (video.videoWidth && video.videoHeight) {
        if (canvas.width !== video.videoWidth) canvas.width = video.videoWidth;
        if (canvas.height !== video.videoHeight) canvas.height = video.videoHeight;
      }
    };
    video.addEventListener("loadedmetadata", sync);
    const timer = window.setInterval(sync, 1000);
    sync();
    return () => {
      video.removeEventListener("loadedmetadata", sync);
      window.clearInterval(timer);
    };
  }, [canvasRef, videoRef]);

  const fingers = detection?.fingers ?? 0;
  const progress = Math.round((detection?.progress ?? 0) * 100);

  return (
    <section className="stage" aria-label="Camera stage">
      <div className="stage__frame" ref={frameRef}>
        <video
          ref={videoRef}
          className={`stage__video ${cameraOn ? "is-live" : ""}`}
          playsInline
          muted
          autoPlay
        />
        <canvas ref={canvasRef} className="stage__overlay" aria-hidden="true" />

        {!cameraOn && (
          <div className="stage__empty">
            <div className="stage__emptyIcon" aria-hidden="true">
              <svg viewBox="0 0 48 48" width="42" height="42" fill="none">
                <rect x="6" y="12" width="36" height="26" rx="5" stroke="currentColor" strokeWidth="1.6" />
                <circle cx="24" cy="25" r="6.5" stroke="currentColor" strokeWidth="1.6" />
                <path d="M18 12l2.5-4h7L30 12" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
              </svg>
            </div>
            <p className="stage__emptyTitle">
              {cameraError ? "Camera not available" : "Camera is off"}
            </p>
            <p className="stage__emptyText">
              {cameraError ??
                "Enable the webcam to play chords with hand shapes. The simulator and hardware input keep working without it."}
            </p>
            <button className="btn btn--primary btn--sm" onClick={onEnableCamera}>
              {visionReady ? "Enable camera" : "Load hand tracking"}
            </button>
          </div>
        )}

        {cameraOn && (
          <>
            <div className="stage__hud">
              <span className={`dot ${visionReady ? "dot--live" : ""}`} />
              <span className="mono">VISION</span>
              <span className="stage__hudSplit" />
              <span>{POSE_LABEL[fingers] ?? "pose"}</span>
              {detection && detection.score > 0 && (
                <span className="stage__conf mono">{Math.round(detection.score * 100)}%</span>
              )}
              {detection && detection.volumeValue != null && (
                <>
                  <span className="stage__hudSplit" />
                  <span className="mono stage__vol">VOL {Math.round(detection.volumeValue)}%</span>
                </>
              )}
            </div>

            <div className="stage__pose">
              <div className="stage__fingers">
                {[1, 2, 3, 4, 5].map((n) => (
                  <span key={n} className={`finger ${fingers >= n ? "is-on" : ""}`} />
                ))}
              </div>
              <div className="stage__meter" aria-hidden="true">
                <span style={{ width: `${progress}%` }} />
              </div>
              <p className="stage__poseText">
                {detection?.committed || pendingChord
                  ? `holding ${chord} · sounds while in view`
                  : `hold to confirm ${chord}`}
              </p>
              {detection && detection.volumeValue != null && (
                <span className="stage__poseVol mono">
                  hand height → volume {Math.round(detection.volumeValue)}%
                </span>
              )}
            </div>
          </>
        )}
      </div>

      <div className="stage__readout">
        <div>
          <p className="label">Current chord</p>
          <p className="stage__chord">
            {chord}
            {pendingChord && <span className="stage__arrow"> → {pendingChord}</span>}
          </p>
        </div>
        <div className="stage__meta">
          <span className={`tag ${playing ? "tag--live" : ""}`}>
            {playing ? "playing" : "paused"}
          </span>
          <span className="mono stage__latency">
            {detection ? `${Math.round(detection.latencyMs)} ms` : "— ms"}
          </span>
        </div>
      </div>
    </section>
  );
}
