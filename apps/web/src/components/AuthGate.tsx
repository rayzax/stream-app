import { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { checkSession, getProviders, setProvider, type CurrentUser, type ProviderInfo } from '../lib/api';
import { AuthContext } from '../lib/AuthContext';
import { ProviderContext, type ProviderState } from '../lib/ProviderContext';
import Header from './Header';
import TabBar from './TabBar';

export default function AuthGate() {
  const [user, setUser] = useState<CurrentUser | null | 'checking'>('checking');
  const [providers, setProviders] = useState<ProviderInfo[] | null>(null);
  const [hlsAvailable, setHlsAvailable] = useState(false);
  const [selected, setSelected] = useState('');
  // Bumped on every provider switch; used as the Outlet key so every routed
  // page remounts and refetches (sports/tv/series/search/history all change
  // with the provider). Simple and robust beats a per-query invalidation map.
  const [providerKey, setProviderKey] = useState(0);

  useEffect(() => {
    checkSession()
      .then((res) => {
        setUser(res.user);
        if (res.user.providerId) setSelected(res.user.providerId);
      })
      .catch(() => setUser(null));
  }, []);

  const refresh = useCallback(async () => {
    try {
      const res = await getProviders();
      setProviders(res.providers);
      setHlsAvailable(res.hlsAvailable);
      if (res.selected) setSelected(res.selected);
    } catch {
      /* keep the previous list; the account sheet shows its own error state */
    }
  }, []);

  useEffect(() => {
    if (user && user !== 'checking') void refresh();
  }, [user, refresh]);

  const switchTo = useCallback(
    async (providerId: string) => {
      const res = await setProvider(providerId);
      setSelected(res.selected);
      setProviderKey((k) => k + 1);
      await refresh();
    },
    [refresh],
  );

  const providerState = useMemo<ProviderState>(
    () => ({
      providers,
      hlsAvailable,
      selected,
      selectedName: providers?.find((p) => p.id === selected)?.name ?? '',
      refresh,
      switchTo,
    }),
    [providers, hlsAvailable, selected, refresh, switchTo],
  );

  if (user === 'checking') return <div className="loading">Loading…</div>;
  if (user === null) return <Navigate to="/login" replace />;

  return (
    <AuthContext.Provider value={user}>
      <ProviderContext.Provider value={providerState}>
        <Header />
        <main className="app-main">
          <Outlet key={providerKey} />
        </main>
        <TabBar />
      </ProviderContext.Provider>
    </AuthContext.Provider>
  );
}
