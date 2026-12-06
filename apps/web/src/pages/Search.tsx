import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { search, type SearchResult } from '../lib/api';
import { SearchIcon } from '../components/icons';

export default function Search() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [results, setResults] = useState<{ live: SearchResult[]; series: SearchResult[] } | null>(null);

  useEffect(() => {
    const query = q.trim();
    if (!query) {
      setResults(null);
      return;
    }
    const handle = setTimeout(() => {
      search(query)
        .then(setResults)
        .catch(() => setResults({ live: [], series: [] }));
    }, 250);
    return () => clearTimeout(handle);
  }, [q]);

  const groups: Array<{ title: string; items: SearchResult[] }> = results
    ? [
        { title: 'Live TV', items: results.live },
        { title: 'TV Series', items: results.series },
      ].filter((g) => g.items.length > 0)
    : [];

  return (
    <div className="page" style={{ maxWidth: 960, margin: '0 auto', width: '100%' }}>
      <form className="search" role="search" aria-label="Search" onSubmit={(e) => e.preventDefault()}>
        <SearchIcon />
        <input
          autoFocus
          type="search"
          enterKeyHint="search"
          aria-label="Search channels, shows, games"
          placeholder="Search channels, shows, games"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </form>
      {q.trim() && <div className="empty-state">Results for "{q.trim()}"</div>}
      {q.trim() && results && groups.length === 0 && <div className="empty-state">No matches.</div>}
      {groups.map((group) => (
        <div key={group.title} className="results-group">
          <h2 className="results-heading">
            {group.title} <span className="league-count">{group.items.length}</span>
          </h2>
          {group.items.map((item) => (
            <button
              key={`${item.type}-${item.streamId}`}
              className="row row--full"
              onClick={() => {
                if (item.type === 'series') navigate(`/series/${item.streamId}`);
                else navigate(`/player/live/${item.streamId}?name=${encodeURIComponent(item.name)}`);
              }}
            >
              <span className="row-body">
                <span className="row-name">{item.name}</span>
                <span className="row-meta">{item.categoryName.replace(/^US\|\s*/i, '')}</span>
              </span>
              <span className={item.type === 'live' ? 'tag-live' : 'tag'}>{item.type === 'live' ? 'LIVE' : 'TV SERIES'}</span>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}
