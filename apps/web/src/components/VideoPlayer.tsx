import { useEffect, useRef, useState } from 'react';
import type mpegts from 'mpegts.js';
import { PlayIcon, PauseIcon, VolumeIcon, PipIcon, FullscreenIcon, AirPlayIcon } from './icons';
import StreamLoading from './StreamLoading';

export interface VideoPlayerProps {
  src: string;
  isLive: boolean;
  via: 'cloud' | 'homelab';
  /** `src` is a server-side HLS playlist (live, for AirPlay): play it with a native <video src>, not mpegts.js. */
  hls?: boolean;
  providerName?: string;
  /** Channel/title artwork shown while the stream loads. */
  logo?: string;
  /** Called when playback fails to start; `status` is the proxy's HTTP status when known (e.g. 429). */
  onPlaybackError?: (status?: number) => void;
}

/** Safari's AirPlay + the standard Remote Playback API, as far as we use them. */
type AirPlayVideo = HTMLVideoElement & {
  webkitShowPlaybackTargetPicker?: () => void;
  webkitCurrentPlaybackTargetIsWireless?: boolean;
  remote?: {
    state: 'connecting' | 'connected' | 'disconnected';
    watchAvailability: (cb: (available: boolean) => void) => Promise<number>;
    cancelWatchAvailability: (id?: number) => Promise<void>;
    prompt: () => Promise<void>;
    addEventListener: (type: string, cb: () => void) => void;
    removeEventListener: (type: string, cb: () => void) => void;
  };
};

/** True when the browser can play an HLS playlist natively (iOS/iPadOS/macOS Safari). */
export function canPlayNativeHls(): boolean {
  try {
    return document.createElement('video').canPlayType('application/vnd.apple.mpegurl') !== '';
  } catch {
    return false;
  }
}

function isIos(): boolean {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) && !('MSStream' in window);
}

export default function VideoPlayer({ src, isLive, hls, via, providerName, logo, onPlaybackError }: VideoPlayerProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const errRef = useRef(onPlaybackError);
  errRef.current = onPlaybackError;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mpegtsRef = useRef<ReturnType<typeof mpegts.createPlayer> | null>(null);
  const [started, setStarted] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [airplayAvailable, setAirplayAvailable] = useState(false);
  const [onTv, setOnTv] = useState(false);
  const [useRemote, setUseRemote] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  // First frame not yet shown since play was tapped (or the source changed).
  const [awaitingFirstFrame, setAwaitingFirstFrame] = useState(true);
  // Playback stalled waiting for data after it had started.
  const [stalled, setStalled] = useState(false);

  useEffect(() => {
    setAwaitingFirstFrame(true);
    setStalled(false);
  }, [src]);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function scheduleHide() {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setControlsVisible(false), 3000);
  }

  function showControls() {
    setControlsVisible(true);
    scheduleHide();
  }

  useEffect(() => {
    if (!started) return;
    scheduleHide();
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [started]);

  useEffect(() => {
    if (!started) return;
    const video = videoRef.current;
    if (!video) return;
    let cancelled = false;

    async function attach() {
      if (isLive && hls) {
        // Server-side HLS (remuxed from the provider's raw TS): plays natively
        // on Safari and is the only form an Apple TV can fetch for AirPlay.
        video!.src = src;
        video!.play().catch(() => {});
        return;
      }
      if (isLive) {
        // Our backend serves live channels as a continuous raw MPEG-TS
        // stream, not real segmented HLS (this provider's .m3u8 "HLS"
        // output is a non-functional wrapper — see xtreamUpstream.ts).
        // mpegts.js (MSE) is what actually plays continuous TS-over-HTTP.
        const { default: mpegts } = await import('mpegts.js');
        if (cancelled) return;
        if (mpegts.isSupported()) {
          const player = mpegts.createPlayer({ type: 'mse', isLive: true, url: src });
          mpegtsRef.current = player;
          player.attachMediaElement(video!);
          // The proxy answers 429 when the provider is out of connections.
          player.on(mpegts.Events.ERROR, (_type: string, _detail: string, info?: { code?: number }) => {
            errRef.current?.(info?.code);
          });
          player.load();
          try {
            void player.play();
          } catch {
            /* ignore — e.g. autoplay restrictions; user already tapped play */
          }
        } else {
          // No MSE support (some older iOS Safari versions) — best-effort
          // native playback; Safari has some native MPEG-TS support.
          video!.src = src;
          video!.play().catch(() => {});
        }
        return;
      }

      // VOD: the backend passes the real movie file straight through with
      // Range support (not HLS either) — native <video> playback just
      // works for anything the browser's codec support covers (MKV titles
      // are flagged elsewhere as possibly unplayable).
      video!.src = src;
      video!.play().catch(() => {});
    }
    attach();

    return () => {
      cancelled = true;
      mpegtsRef.current?.destroy();
      mpegtsRef.current = null;
    };
  }, [started, src, isLive, hls]);

  // AirPlay availability / state. Safari's webkit events first; the standard
  // Remote Playback API only where the webkit one is missing.
  useEffect(() => {
    const video = videoRef.current as AirPlayVideo | null;
    if (!video) return;
    if ('WebKitPlaybackTargetAvailabilityEvent' in window) {
      const onAvail = (e: Event) => setAirplayAvailable((e as Event & { availability?: string }).availability === 'available');
      const onWireless = () => setOnTv(!!video.webkitCurrentPlaybackTargetIsWireless);
      video.addEventListener('webkitplaybacktargetavailabilitychanged', onAvail);
      video.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', onWireless);
      return () => {
        video.removeEventListener('webkitplaybacktargetavailabilitychanged', onAvail);
        video.removeEventListener('webkitcurrentplaybacktargetiswirelesschanged', onWireless);
      };
    }
    const remote = video.remote;
    if (remote?.watchAvailability) {
      let id: number | undefined;
      const onState = () => setOnTv(remote.state === 'connected');
      remote
        .watchAvailability((available) => {
          setUseRemote(true);
          setAirplayAvailable(available);
        })
        .then((i) => {
          id = i;
        })
        .catch(() => {});
      remote.addEventListener('connect', onState);
      remote.addEventListener('disconnect', onState);
      return () => {
        remote.removeEventListener('connect', onState);
        remote.removeEventListener('disconnect', onState);
        if (id !== undefined) void remote.cancelWatchAvailability(id).catch(() => {});
      };
    }
  }, []);

  function showAirPlayPicker() {
    const video = videoRef.current as AirPlayVideo | null;
    if (!video) return;
    if (video.webkitShowPlaybackTargetPicker && !useRemote) video.webkitShowPlaybackTargetPicker();
    else void video.remote?.prompt().catch(() => {});
  }

  function togglePlay() {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  }

  function toggleMute() {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setMuted(video.muted);
  }

  function enterFullscreen() {
    const video = videoRef.current;
    if (!video) return;
    const iosVideo = video as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
    if (isIos() && iosVideo.webkitEnterFullscreen) {
      iosVideo.webkitEnterFullscreen();
      return;
    }
    // Fullscreen the wrapper (not the <video>) so our controls stay visible.
    (wrapRef.current ?? video).requestFullscreen?.().then(() => {
      // Best-effort landscape lock on devices that support it (not iOS Safari).
      const orientation = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
      orientation.lock?.('landscape').catch(() => {});
    }).catch(() => {});
  }

  // Rotating a phone to landscape while playing goes fullscreen where the API
  // allows it. Skipped on iOS (no element fullscreen; webkitEnterFullscreen
  // needs a user gesture) and swallowed if the browser wants a gesture.
  useEffect(() => {
    if (!started || isIos()) return;
    const mql = window.matchMedia('(orientation: landscape) and (pointer: coarse) and (max-height: 600px)');
    const onChange = () => {
      const el = wrapRef.current;
      if (!el) return;
      if (mql.matches && !document.fullscreenElement) el.requestFullscreen?.().catch(() => {});
      else if (!mql.matches && document.fullscreenElement === el) document.exitFullscreen?.().catch(() => {});
    };
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [started]);

  function enterPip() {
    const video = videoRef.current;
    if (!video || !document.pictureInPictureEnabled) return;
    video.requestPictureInPicture?.().catch(() => {});
  }

  return (
    <div
      ref={wrapRef}
      className="video-wrap"
      onClick={() => started && showControls()}
      onTouchStart={() => started && showControls()}
    >
      <video
        ref={videoRef}
        playsInline
        // Let Safari hand the stream to an Apple TV / AirPlay 2 TV. (Never set disableRemotePlayback.)
        x-webkit-airplay="allow"
        controls={false}
        onError={() => {
          // <video> errors carry no HTTP status; probe the first byte to tell
          // a provider-limit 429 from a genuine playback failure.
          fetch(src, { headers: { Range: 'bytes=0-0' } })
            .then((r) => {
              void r.body?.cancel();
              errRef.current?.(r.status);
            })
            .catch(() => errRef.current?.());
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => {
          setPlaying(false);
          setStalled(false);
        }}
        onPlaying={() => {
          setAwaitingFirstFrame(false);
          setStalled(false);
        }}
        onWaiting={() => setStalled(true)}
      />
      {started && !onTv && (awaitingFirstFrame || stalled) && (
        <StreamLoading
          label={awaitingFirstFrame ? (isLive ? 'Tuning in' : 'Loading') : 'Buffering'}
          logo={awaitingFirstFrame ? logo : undefined}
          delayed={!awaitingFirstFrame}
          aboveControls={controlsVisible}
        />
      )}
      {onTv && (
        <div className="airplay-badge" role="status">
          <AirPlayIcon width={28} height={28} />
          <span>Playing on TV</span>
        </div>
      )}
      {!started && (
        <button className="play-overlay" aria-label="Play" onClick={() => setStarted(true)}>
          <span className="play-overlay-btn">
            <PlayIcon width={32} height={32} />
          </span>
        </button>
      )}
      {started && (
        <div
          className="player-controls"
          style={{
            position: 'absolute',
            bottom: 8,
            left: 8,
            right: 8,
            background: 'rgba(0,0,0,0.5)',
            borderRadius: 10,
            padding: 6,
            opacity: controlsVisible ? 1 : 0,
            transform: controlsVisible ? 'translateY(0)' : 'translateY(6px)',
            pointerEvents: controlsVisible ? 'auto' : 'none',
          }}
        >
          <button className="ctl" aria-pressed={playing} onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'}>
            {playing ? <PauseIcon /> : <PlayIcon />}
          </button>
          <button className="ctl" aria-pressed={muted} onClick={toggleMute} aria-label="Mute">
            <VolumeIcon />
          </button>
          {isLive && <span className="pill">LIVE</span>}
          <span className="source-badge">
            {providerName ? `${providerName} · ` : ''}
            {via === 'homelab' ? 'Homelab' : 'Cloud'}
          </span>
          {airplayAvailable && (
            <button
              className="ctl airplay-btn"
              aria-pressed={onTv}
              onClick={showAirPlayPicker}
              aria-label={useRemote ? 'Play on TV' : 'AirPlay'}
              style={{ marginLeft: 'auto' }}
            >
              <AirPlayIcon />
            </button>
          )}
          <button className="ctl" onClick={enterPip} aria-label="Picture in picture" style={airplayAvailable ? undefined : { marginLeft: 'auto' }}>
            <PipIcon />
          </button>
          <button className="ctl" onClick={enterFullscreen} aria-label="Fullscreen">
            <FullscreenIcon />
          </button>
        </div>
      )}
    </div>
  );
}
