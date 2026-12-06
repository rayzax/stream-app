import { useNavigate } from 'react-router-dom';
import { LazyMotion, domAnimation, MotionConfig } from 'motion/react';
import { getSports, type SportsEntry } from '../lib/api';
import { usePolling } from '../hooks/usePolling';
import { PlayIcon } from '../components/icons';
import { ScoreFlip } from '../components/ScoreFlip';
import EmblaRow from '../components/EmblaRow';
import { Skeleton } from '../components/ui/skeleton';

const LEAGUE_ORDER = ['Live NFL', 'Live CFB', 'Live NBA', 'Live CBB', 'Live MLB', 'Live NHL', 'Live Soccer', 'Live UFC/Boxing'];
const short = (l: string) => l.replace('Live ', '');

function GameCard({ entry }: { entry: SportsEntry }) {
  const navigate = useNavigate();
  const matchup = entry.homeTeam && entry.awayTeam ? `${entry.awayTeam} at ${entry.homeTeam}` : entry.name;
  const hasScore = entry.homeScore !== undefined && entry.awayScore !== undefined;

  return (
    <div className="card card--live game-card">
      <span className="pill">LIVE</span>
      <div className="matchup">{matchup}</div>
      {hasScore && (
        <div className="score-row">
          <span className="score">
            <ScoreFlip value={entry.awayScore!} /> <span className="score-sep" /> <ScoreFlip value={entry.homeScore!} />
          </span>
          {entry.clock && <span className="clock">{entry.clock}</span>}
        </div>
      )}
      <button className="play" onClick={() => navigate(`/player/live/${entry.streamId}`)}>
        <PlayIcon /> Watch
      </button>
    </div>
  );
}

function LeagueSkeleton() {
  return (
    <div className="flex gap-3">
      {[0, 1, 2].map((i) => (
        <div key={i} className="card game-card">
          <Skeleton className="h-5 w-14" />
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-7 w-24" />
          <Skeleton className="h-11 w-full" />
        </div>
      ))}
    </div>
  );
}

export default function Main() {
  const { data, loading, error } = usePolling(getSports, 60_000);

  if (error && !data) return <div className="error-state">Couldn't load sports right now.</div>;

  const leagues = data?.leagues ?? {};
  const allLeagues = [...LEAGUE_ORDER, ...Object.keys(leagues).filter((l) => !LEAGUE_ORDER.includes(l))];
  // Live leagues first; everything with nothing on collapses into one line
  // instead of a wall of empty sections.
  const liveLeagues = allLeagues.filter((l) => (leagues[l]?.length ?? 0) > 0);
  const quietLeagues = allLeagues.filter((l) => (leagues[l]?.length ?? 0) === 0);

  return (
    <LazyMotion features={domAnimation}>
      <MotionConfig reducedMotion="user">
        <div className="page">
          <div className="page-head">
            <h1 className="page-title">Sports — Live now</h1>
          </div>
          {loading && !data ? (
            <section className="league-section">
              <LeagueSkeleton />
            </section>
          ) : (
            <>
              {liveLeagues.map((league) => (
                <section key={league} className="league-section" aria-label={short(league)}>
                  <h2 className="league-heading">
                    {short(league)}
                    <span className="league-count">{leagues[league].length} live</span>
                  </h2>
                  <EmblaRow>
                    {leagues[league].map((g) => (
                      <GameCard key={g.streamId} entry={g} />
                    ))}
                  </EmblaRow>
                </section>
              ))}
              {liveLeagues.length === 0 && <div className="empty-state">Nothing live right now.</div>}
              {quietLeagues.length > 0 && liveLeagues.length > 0 && (
                <p className="quiet-line">
                  <span>Nothing live:</span> {quietLeagues.map(short).join(' · ')}
                </p>
              )}
            </>
          )}
        </div>
      </MotionConfig>
    </LazyMotion>
  );
}
