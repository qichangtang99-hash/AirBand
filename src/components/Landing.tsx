interface Props {
  onStart: (withCamera: boolean) => void;
  cameraSupported: boolean;
  serialSupported: boolean;
}

export function Landing({ onStart, cameraSupported, serialSupported }: Props) {
  return (
    <div className="landing">
      <div className="landing__glow" aria-hidden="true" />

      <header className="landing__top">
        <div className="brand">
          <span className="brand__mark" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <span className="brand__name">AirBand</span>
        </div>
        <span className="pill pill--ghost">BE202 · Group 14</span>
      </header>

      <main className="landing__hero">
        <p className="eyebrow">Hybrid gesture instrument</p>
        <h1>
          Two hands.
          <br />
          <span className="grad">One band.</span>
        </h1>
        <p className="lede">
          Your left hand plays chords — every gesture strikes the chord once.
          Your right hand slides up and down to shape the volume. A physical
          Arduino gesture sensor switches instruments and playback. Everything
          is synthesised in the browser — no install, no cloud, no samples to
          download.
        </p>

        <div className="landing__actions">
          <button
            className="btn btn--primary btn--lg"
            onClick={() => onStart(true)}
            disabled={!cameraSupported}
          >
            {cameraSupported ? "Start with camera" : "Camera unavailable"}
            <span className="btn__kbd">webcam</span>
          </button>
          <button className="btn btn--ghost btn--lg" onClick={() => onStart(false)}>
            Continue without camera
          </button>
        </div>

        <ul className="chips">
          <li>1 finger · C</li>
          <li>2 fingers · G</li>
          <li>3 fingers · Am</li>
          <li>open hand · F</li>
          <li>other hand · volume</li>
        </ul>

        <div className="landing__grid">
          <article className="mini">
            <h2>01 · Hands → chords & volume</h2>
            <p>
              MediaPipe tracks 21 landmarks per hand. A confirmed pose strikes the
              chord and it keeps ringing while your hand stays in view. A second
              hand shapes the volume by height.
            </p>
          </article>
          <article className="mini">
            <h2>02 · Sensor → instruments</h2>
            <p>
              The Arduino sends one line per gesture at 115200 baud —
              <code>INSTRUMENT,NEXT</code>, <code>VOLUME,UP</code>,
              <code>PLAY,TOGGLE</code>. The page echoes its state back for the OLED.
            </p>
          </article>
          <article className="mini">
            <h2>03 · One music engine</h2>
            <p>
              Five synthesised instruments, a bass line and a drum groove share the same
              transport, so chord changes land on the next bar line instead of mid-beat.
            </p>
          </article>
        </div>

        <p className="landing__note">
          {serialSupported
            ? "Web Serial is available in this browser — you can connect the Arduino any time."
            : "This browser has no Web Serial API. Use desktop Chrome or Edge to connect hardware; the simulator still works."}
        </p>
      </main>

      <footer className="landing__foot">
        <span>Local-first · camera frames never leave this device</span>
        <span className="mono">protocol v1.2</span>
      </footer>
    </div>
  );
}
