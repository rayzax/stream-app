import { NavLink } from 'react-router-dom';
import { GlobeIcon, TvIcon, FilmIcon, SearchIcon } from './icons';

const TABS = [
  { to: '/', label: 'Sports', Icon: GlobeIcon },
  { to: '/tv', label: 'Live TV', Icon: TvIcon },
  { to: '/stream', label: 'Stream', Icon: FilmIcon },
  { to: '/search', label: 'Search', Icon: SearchIcon },
];

/** Mobile bottom navigation (hidden at 768px and up, where the header carries the tabs). */
export default function TabBar() {
  return (
    <nav className="tabbar" aria-label="Primary">
      {TABS.map(({ to, label, Icon }) => (
        <NavLink key={to} to={to} end viewTransition>
          <Icon width={22} height={22} aria-hidden="true" />
          <span>{label}</span>
        </NavLink>
      ))}
    </nav>
  );
}
