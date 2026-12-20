import { useState } from 'react';

/**
 * Loading state over the video area: before the stream URL exists, between
 * tapping play and the first frame, and during mid-stream stalls. Gold ring
 * (rotation only, per the motion rules) with the channel logo when we have one.
 */
export default function StreamLoading({
  label,
  logo,
  delayed = false,
  aboveControls = false,
}: {
  label: string;
  logo?: string;
  delayed?: boolean;
  /** Player controls are showing along the bottom: center in the space above them. */
  aboveControls?: boolean;
}) {
  const [logoOk, setLogoOk] = useState(true);
  return (
    <div
      className={`stream-loading${delayed ? ' is-delayed' : ''}${aboveControls ? ' is-above-controls' : ''}`}
      role="status"
      aria-live="polite"
    >
      <div className="stream-loading-mark">
        <span className="stream-loading-ring" aria-hidden="true" />
        {logo && logoOk && (
          <img src={logo} alt="" referrerPolicy="no-referrer" onError={() => setLogoOk(false)} />
        )}
      </div>
      <span className="stream-loading-label">{label}</span>
    </div>
  );
}
