import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { LazyMotion, domAnimation, MotionConfig } from 'motion/react';
import { getSports, getStreamToken, HlsUnavailableError, ProviderBusyError, recordWatch, type SportsEntry } from '../lib/api';
import { useProviders } from '../lib/ProviderContext';
import { toast } from 'sonner';
import StreamLoading from '../components/StreamLoading';
import VideoPlayer, { canPlayNativeHls } from '../components/VideoPlayer';
import { BackIcon } from '../components/icons';
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle, DrawerTrigger } from '../components/ui/drawer';
import { Button } from '../components/ui/button';
import { ScoreFlip } from '../components/ScoreFlip';

function OtherGamesList({ others, onPick }: { others: SportsEntry[]; onPick: (streamId: number) => void }) {
  return (
    <>
      {others.map((g) => (
        <a
          key={g.streamId}
          href="#"
          className="game"
          onClick={(e) => {
            e.preventDefault();
            onPick(g.streamId);
          }}
        >
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="game-title">{g.homeTeam && g.awayTeam ? `${g.awayTeam} at ${g.homeTeam}` : g.name}</div>
            {g.homeScore !== undefined && (
              <div className="game-meta">
                <ScoreFlip value={g.awayScore!} /> <span className="score-sep" /> <ScoreFlip value={g.homeScore!} /> {g.clock}
              </div>
            )}
          </div>
          <span className="pill">LIVE</span>
        </a>
      ))}
    </>
  );
}

export default function Player() {
  const { type, id } = useParams<{ type: 'live' | 'series'; id: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const streamId = Number(id);
  const ext = searchParams.get('ext') ?? undefined;
  const name = searchParams.get('name') ?? undefined;
  const logo = searchParams.get('logo') ?? undefined;
  const seriesId = searchParams.get('seriesId');

  const { providers, hlsAvailable, selected, selectedName, switchTo } = useProviders();
  const [token, setToken] = useState<{ url: string; via: 'cloud' | 'homelab'; hls: boolean } | null>(null);
  // Set when the server can't produce HLS (no ffmpeg / ffmpeg failed): fall back to mpegts.js.
  const [noHls, setNoHls] = useState(false);
  // iOS/macOS Safari plays HLS natively AND can AirPlay it; mpegts.js (MSE) can't be AirPlayed.
  // `hlsAvailable` may still be loading here, so a 503 hls_unavailable from the token call is the fallback.
  const wantHls = type === 'live' && !noHls && !(providers !== null && !hlsAvailable) && canPlayNativeHls();
  const [error, setError] = useState(false);
  // Provider at its stream limit (token 429, or the proxy 429ing mid-start).
  const [busy, setBusy] = useState<{ providerId: string; alternatives: string[] } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [switching, setSwitching] = useState(false);
  const [sports, setSports] = useState<Record<string, SportsEntry[]> | null>(null);

  useEffect(() => {
    if (!streamId || !type) return;
    setBusy(null);
    setError(false);
    setToken(null);
    getStreamToken(streamId, type, ext, wantHls ? 'hls' : undefined)
      .then((res) => setToken({ url: res.url, via: res.via, hls: wantHls }))
      .catch((err) => {
        if (err instanceof HlsUnavailableError) setNoHls(true);
        else if (err instanceof ProviderBusyError) setBusy({ providerId: err.providerId || selected, alternatives: err.alternatives });
        else setError(true);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamId, type, ext, attempt, noHls]);

  function onPlaybackError(status?: number) {
    // The HLS routes answer 503 when ffmpeg is missing or died: retry with mpegts.js.
    if (status === 503 && token?.hls) {
      setNoHls(true);
      return;
    }
    setToken(null);
    if (status === 429) {
      setBusy({
        providerId: selected,
        alternatives: (providers ?? []).filter((p) => p.id !== selected && p.available).map((p) => p.id),
      });
    } else {
      setError(true);
    }
  }

  const nameOf = (id: string) => providers?.find((p) => p.id === id)?.name ?? id;
  const firstAlt = busy?.alternatives[0];

  async function switchAndRetry(id: string) {
    setSwitching(true);
    try {
      // The switch remounts the routed outlet, so this page re-requests its
      // token against the new provider on its own.
      await switchTo(id);
    } catch {
      toast.error("Couldn't switch provider.");
      setSwitching(false);
    }
  }

  // Record a watch-history entry once playback is set up for an on-demand
  // title. The identity key is the series_id for an episode (so repeat
  // episodes of the same show consolidate into one "Continue Watching"
  // entry) but playback always resumes via this specific stream/episode.
  useEffect(() => {
    if (!token || !name || !ext || type !== 'series') return;
    recordWatch({
      streamId: seriesId ? Number(seriesId) : streamId,
      type,
      name,
      logo: logo ?? '',
      playStreamId: streamId,
      ext,
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => {
    if (type === 'live') getSports().then((res) => setSports(res.leagues)).catch(() => {});
  }, [type]);

  const { league, others, current } = useMemo(() => {
    if (!sports) return { league: null as string | null, others: [] as SportsEntry[], current: null as SportsEntry | null };
    for (const [leagueName, entries] of Object.entries(sports)) {
      const found = entries.find((e) => e.streamId === streamId);
      if (found) return { league: leagueName, others: entries.filter((e) => e.streamId !== streamId), current: found };
    }
    return { league: null, others: [], current: null };
  }, [sports, streamId]);

  if (error)
    return (
      <div className="error-state flex flex-col items-center gap-3">
        Couldn't start playback.
        <Button variant="ghost" onClick={() => setAttempt((a) => a + 1)}>
          Try again
        </Button>
      </div>
    );

  const title = current ? (current.homeTeam && current.awayTeam ? `${current.awayTeam} at ${current.homeTeam}` : current.name) : name ?? '';
  const hasOthers = type === 'live' && !!league && others.length > 0;

  function goToGame(id: number) {
    navigate(`/player/live/${id}`);
  }

  return (
    <LazyMotion features={domAnimation}>
      <MotionConfig reducedMotion="user">
        <div>
          <div className="player-back">
            <button onClick={() => navigate(-1)} aria-label="Back" className="ctl">
              <BackIcon />
            </button>
            <span style={{ color: 'var(--muted)' }}>Back to {type === 'live' ? 'Sports' : 'Stream'}</span>
          </div>
          <div className="player-layout">
            <section className="player-main">
              <div className="player-stage">
                <button onClick={() => navigate(-1)} aria-label="Back" className="ctl player-stage-back">
                  <BackIcon />
                </button>
                {busy ? (
                  <div className="video-wrap">
                    <div className="busy-panel" role="alert">
                      <p className="busy-title">{nameOf(busy.providerId) || 'This provider'} is at its stream limit</p>
                      <p className="busy-sub">All of its connections are in use right now.</p>
                      <div className="busy-actions">
                        {firstAlt && (
                          <button className="btn" disabled={switching} onClick={() => void switchAndRetry(firstAlt)}>
                            Switch to {nameOf(firstAlt)} and retry
                          </button>
                        )}
                        <button className="sheet-action" disabled={switching} onClick={() => setAttempt((a) => a + 1)}>
                          Try again
                        </button>
                      </div>
                    </div>
                  </div>
                ) : token ? (
                  <VideoPlayer src={token.url} isLive={type === 'live'} hls={token.hls} via={token.via} providerName={selectedName} logo={logo} onPlaybackError={onPlaybackError} />
                ) : (
                  <div className="video-wrap">
                    <StreamLoading label="Connecting" logo={logo} />
                  </div>
                )}
              </div>
              <div className="player-info">
                <div className="player-status" aria-live="polite">
                  {type === 'live' && token && <span className="pill">LIVE</span>}
                  <span>
                    {busy
                      ? 'Provider busy'
                      : token
                        ? `${selectedName ? `${selectedName} · ` : ''}via ${token.via === 'homelab' ? 'Homelab' : 'Cloud'}`
                        : 'Connecting…'}
                  </span>
                </div>
              {title && <h1 className="page-title">{title}</h1>}

              {/* Mobile: bottom-sheet trigger instead of a stacked sidebar. */}
              {hasOthers && (
                <Drawer>
                  <DrawerTrigger asChild>
                    <Button variant="ghost" className="md:hidden">
                      Other live {league!.replace('Live ', '')} ({others.length})
                    </Button>
                  </DrawerTrigger>
                  <DrawerContent>
                    <DrawerHeader>
                      <DrawerTitle>Other live {league!.replace('Live ', '')}</DrawerTitle>
                    </DrawerHeader>
                    <div className="flex flex-col gap-2 overflow-y-auto px-5 pb-6">
                      <OtherGamesList others={others} onPick={goToGame} />
                    </div>
                  </DrawerContent>
                </Drawer>
              )}
              </div>
            </section>

            {/* Desktop: sidebar (hidden on mobile via CSS, see index.css .player-aside). */}
            {hasOthers && (
              <aside className="player-aside">
                <h2 className="league-heading">Other live {league!.replace('Live ', '')}</h2>
                <OtherGamesList others={others} onPick={goToGame} />
              </aside>
            )}
          </div>
        </div>
      </MotionConfig>
    </LazyMotion>
  );
}
