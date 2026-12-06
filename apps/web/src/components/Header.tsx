import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { lazy, Suspense, useState } from 'react';
import { SearchIcon } from './icons';
import { useCurrentUser } from '../lib/AuthContext';
// Lazy: pulls in vaul (~20KB gz) only when someone actually opens the account sheet.
const AccountSheet = lazy(() => import('./AccountSheet'));

const TABS = [
  { to: '/', label: 'Sports' },
  { to: '/tv', label: 'Live TV' },
  { to: '/stream', label: 'Stream' },
];

export default function Header() {
  const navigate = useNavigate();
  const location = useLocation();
  const user = useCurrentUser();
  const [q, setQ] = useState('');
  const [accountOpen, setAccountOpen] = useState(false);
  const [accountMounted, setAccountMounted] = useState(false);

  function submitSearch(e: React.FormEvent) {
    e.preventDefault();
    if (q.trim()) navigate(`/search?q=${encodeURIComponent(q.trim())}`);
  }

  // On phones the player owns the top edge (edge-to-edge video), so the app
  // bar steps aside there; desktop keeps it.
  const onPlayer = location.pathname.startsWith('/player/');

  return (
    <>
      <header className={`app-header${onPlayer ? ' app-header--player' : ''}`}>
        <NavLink to="/" className="brand" viewTransition>
          SyvStrm
        </NavLink>
        <nav className="tabs" aria-label="Sections">
          {TABS.map((t) => (
            <NavLink key={t.to} to={t.to} end className="tab" viewTransition>
              {t.label}
            </NavLink>
          ))}
        </nav>
        <form className="search header-search" onSubmit={submitSearch} role="search">
          <SearchIcon aria-hidden="true" />
          <input
            type="search"
            placeholder="Search channels, shows, games"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search"
          />
        </form>
        <button className="icon-btn header-search-btn" aria-label="Search" onClick={() => navigate('/search')}>
          <SearchIcon />
        </button>
        <button className="icon-btn avatar-btn" aria-label="Account" aria-haspopup="dialog" onClick={() => {
            setAccountMounted(true);
            setAccountOpen(true);
          }}>
          <span className="avatar" aria-hidden="true">
            {user.username.slice(0, 1).toUpperCase()}
          </span>
        </button>
      </header>
      {accountMounted && (
        <Suspense fallback={null}>
          <AccountSheet open={accountOpen} onOpenChange={setAccountOpen} />
        </Suspense>
      )}
    </>
  );
}
