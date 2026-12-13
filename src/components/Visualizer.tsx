import { useEffect, useRef } from "react";

interface Props {
  getWaveform: () => Float32Array | null;
  getLevel: () => number;
  playing: boolean;
}

/** Canvas oscilloscope + level meter driven by the Tone.js analyser. */
export function Visualizer({ getWaveform, getLevel, playing }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const playingRef = useRef(playing);
  playingRef.current = playing;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    let phase = 0;
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);

    const render = () => {
      raf = requestAnimationFrame(render);
      const { width, height } = canvas;
      if (!width || !height) return;

      ctx.clearRect(0, 0, width, height);

      // Baseline grid
      ctx.strokeStyle = "rgba(126, 168, 255, 0.12)";
      ctx.lineWidth = 1;
      for (let i = 1; i < 4; i += 1) {
        const y = (height / 4) * i;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }

      const data = getWaveform();
      phase += 0.02;
      const level = getLevel();

      ctx.beginPath();
      if (data && data.length) {
        const step = data.length / width;
        for (let x = 0; x < width; x += 1) {
          const sample = data[Math.floor(x * step)] ?? 0;
          const y = height / 2 - sample * height * 0.42;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = playingRef.current ? "rgba(88, 225, 200, 0.9)" : "rgba(88, 225, 200, 0.35)";
      } else {
        // Idle: a calm standing wave so the panel never looks broken.
        for (let x = 0; x < width; x += 1) {
          const y =
            height / 2 +
            Math.sin(x / 46 + phase) * height * (playingRef.current ? 0.13 : 0.05);
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = playingRef.current ? "rgba(139, 122, 255, 0.8)" : "rgba(139, 122, 255, 0.4)";
      }
      ctx.lineWidth = 2 * dpr;
      ctx.stroke();

      // Level bar on the right edge
      const barWidth = Math.max(4, 6 * dpr);
      const barHeight = level * height;
      const grad = ctx.createLinearGradient(0, height, 0, height - barHeight);
      grad.addColorStop(0, "rgba(88,225,200,0.9)");
      grad.addColorStop(1, "rgba(139,122,255,0.9)");
      ctx.fillStyle = grad;
      ctx.fillRect(width - barWidth, height - barHeight, barWidth, barHeight);
    };
    raf = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [getLevel, getWaveform]);

  return <canvas ref={canvasRef} className="visualizer" aria-label="Live waveform" />;
}
