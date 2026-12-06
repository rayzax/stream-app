import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getTv, getTvGuide, type ChannelView, type TvCategory } from '../lib/api';
import { Skeleton } from '../components/ui/skeleton';
import { SearchIcon } from '../components/icons';

function progressPct(now?: { start: string; stop: string }): number {
  if (!now) return 0;
  const start = new Date(now.start).getTime();
  const stop = new Date(now.stop).getTime();
  const current = Date.now();
  if (!(stop > start)) return 0;
  return Math.min(100, Math.max(0, ((current - start) / (stop - start)) * 100));
}

function GuideRow({ channel }: { channel: ChannelView }) {
  const navigate = useNavigate();
  return (
    <button className="guide-row" onClick={() => navigate(`/player/live/${channel.streamId}`)}>
      <span className="guide-num">{channel.num}</span>
      <span className="guide-info">
        <span className="guide-network">{channel.name}</span>
        {channel.now ? (
          <>
            <span className="guide-now">
              <span>Now</span>
              <span>{channel.now.title}</span>
            </span>
            <div className="guide-track">
              <span style={{ width: `${progressPct(channel.now)}%` }} />
            </div>
          </>
        ) : (
          <span className="guide-now">
            <span>No guide data</span>
          </span>
        )}
        {channel.next && (
          <span className="guide-next">
            <span>Next</span>
            <span>{channel.next.title}</span>
          </span>
        )}
      </span>
    </button>
  );
}

function Guide() {
  const [channels, setChannels] = useState<ChannelView[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    getTvGuide()
      .then((res) => setChannels(res.channels))
      .catch(() => setError(true));
  }, []);

  if (error) return <div className="error-state">Couldn't load the guide.</div>;
  if (!channels) {
    return (
      <div className="flex w-full flex-col gap-2 p-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <Skeleton key={i} className="h-16 w-full" />
        ))}
      </div>
    );
  }

  return (
    <div className="p-4">
      <div className="guide-list">
        {channels.map((ch) => (
          <GuideRow key={ch.streamId} channel={ch} />
        ))}
      </div>
    </div>
  );
}

/** Compact channel list item: logo, name + number, now-playing title, thin progress bar. */
function ChannelRow({ channel }: { channel: ChannelView }) {
  const navigate = useNavigate();
  const [logoOk, setLogoOk] = useState(true);
  return (
    <button className="chan-row" onClick={() => navigate(`/player/live/${channel.streamId}`)}>
      <span className="chan-logo" aria-hidden="true">
        {channel.logo && logoOk ? (
          <img src={channel.logo} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setLogoOk(false)} />
        ) : (
          <span>{channel.num}</span>
        )}
      </span>
      <span className="chan-text">
        <span className="chan-name">
          {channel.name}
          <span className="chan-num">{channel.num}</span>
        </span>
        <span className="chan-now">{channel.now ? channel.now.title : 'No guide data'}</span>
        {channel.now && (
          <span className="chan-track" aria-hidden="true">
            <span style={{ width: `${progressPct(channel.now)}%` }} />
          </span>
        )}
      </span>
    </button>
  );
}

const categoryLabel = (c: TvCategory) => c.categoryName.replace(/^US\|\s*/i, '');

function AllTv() {
  const [categories, setCategories] = useState<TvCategory[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState(false);

  useEffect(() => {
    getTv()
      .then((res) => {
        setCategories(res.categories);
        setSelected(res.categories[0]?.categoryId ?? null);
      })
      .catch(() => setError(true));
  }, []);

  const activeCategory = useMemo(() => categories?.find((c) => c.categoryId === selected), [categories, selected]);
  const filteredChannels = useMemo(() => {
    if (!activeCategory) return [];
    const q = filter.trim().toLowerCase();
    if (!q) return activeCategory.channels;
    return activeCategory.channels.filter((c) => c.name.toLowerCase().includes(q));
  }, [activeCategory, filter]);

  if (error) return <div className="error-state">Couldn't load the channel guide.</div>;
  if (!categories) {
    return (
      <div className="flex w-full flex-col gap-2 p-4">
        <Skeleton className="h-11 w-full" />
        {Array.from({ length: 8 }).map((_, i) => (
          <Skeleton key={i} className="h-16 w-full" />
        ))}
      </div>
    );
  }

  return (
    <div className="tv-layout">
      {/* Phones: one sticky block under the app bar — category chips + filter. */}
      <div className="tv-toolbar">
        <div className="tv-chip-row" role="group" aria-label="Categories">
          {categories.map((c) => (
            <button key={c.categoryId} className="chip" aria-pressed={c.categoryId === selected} onClick={() => setSelected(c.categoryId)}>
              {categoryLabel(c)}
            </button>
          ))}
        </div>
        <label className="search tv-filter-mobile">
          <SearchIcon aria-hidden="true" />
          <input type="search" placeholder="Filter channels" aria-label="Filter channels" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </label>
      </div>
      <aside className="tv-sidebar" aria-label="Categories">
        <div className="tv-sidebar-label">Categories</div>
        {categories.map((c) => (
          <button
            key={c.categoryId}
            className="cat"
            aria-current={c.categoryId === selected ? 'true' : undefined}
            onClick={() => setSelected(c.categoryId)}
          >
            {categoryLabel(c)}
          </button>
        ))}
      </aside>
      <section className="tv-main">
        <div className="page-head tv-head">
          <h1 className="page-title">{activeCategory ? categoryLabel(activeCategory) : ''}</h1>
          <input
            className="field tv-filter-desktop"
            type="search"
            placeholder="Filter channels"
            aria-label="Filter channels"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
        <div className="chan-list">
          {filteredChannels.map((ch) => (
            <ChannelRow key={ch.streamId} channel={ch} />
          ))}
          {filteredChannels.length === 0 && <div className="empty-state px-4">No channels match.</div>}
        </div>
      </section>
    </div>
  );
}

type TvView = 'all' | 'guide';

export default function TV() {
  const [view, setView] = useState<TvView>('all');

  return (
    <div className="flex w-full flex-col">
      <div className="flex gap-6 border-b border-border px-4 md:px-8" role="group" aria-label="TV view">
        {([
          ['all', 'All TV'],
          ['guide', 'Guide'],
        ] as const).map(([key, label]) => (
          <button key={key} className="tab" aria-current={view === key ? 'page' : undefined} onClick={() => setView(key)}>
            {label}
          </button>
        ))}
      </div>
      {view === 'all' ? <AllTv /> : <Guide />}
    </div>
  );
}
