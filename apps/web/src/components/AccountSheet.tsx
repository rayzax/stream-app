import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { logout } from '../lib/api';
import { useCurrentUser } from '../lib/AuthContext';
import { useProviders } from '../lib/ProviderContext';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { Drawer, DrawerClose, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from './ui/drawer';
import { ShieldIcon } from './icons';

/**
 * Account sheet: username, streaming-provider picker (a real radiogroup),
 * Admin Portal (admins) and Log out. Bottom sheet on phones, right-hand panel
 * on desktop — same content either way.
 */
export default function AccountSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const user = useCurrentUser();
  const { providers, selected, refresh, switchTo } = useProviders();
  const navigate = useNavigate();
  const location = useLocation();
  const desktop = useMediaQuery('(min-width: 768px)');
  const [pending, setPending] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  // Usage counts go stale quickly — refresh whenever the sheet opens.
  useEffect(() => {
    if (!open) return;
    setLoadFailed(false);
    void refresh();
  }, [open, refresh]);

  useEffect(() => {
    if (open && providers === null) {
      const t = setTimeout(() => setLoadFailed(true), 4000);
      return () => clearTimeout(t);
    }
  }, [open, providers]);

  async function pick(id: string) {
    if (id === selected || pending) return;
    setPending(id);
    try {
      await switchTo(id);
      const name = providers?.find((p) => p.id === id)?.name ?? id;
      toast.success(`Switched to ${name}`);
      // Ids in /player/* and /series/* belong to the previous provider.
      if (/^\/(player|series)\//.test(location.pathname)) navigate('/', { replace: true });
      onOpenChange(false);
    } catch (err) {
      const unknown = (err as { message?: string }).message === 'unknown_provider';
      toast.error(unknown ? 'That provider is no longer available.' : "Couldn't switch provider.");
      void refresh();
    } finally {
      setPending(null);
    }
  }

  async function handleLogout() {
    try {
      await logout();
    } finally {
      onOpenChange(false);
      navigate('/login');
    }
  }

  return (
    <Drawer open={open} onOpenChange={onOpenChange} direction={desktop ? 'right' : 'bottom'}>
      <DrawerContent side={desktop ? 'right' : 'bottom'} aria-label="Account">
        <DrawerHeader className="flex items-center gap-3">
          <span className="avatar" aria-hidden="true">
            {user.username.slice(0, 1).toUpperCase()}
          </span>
          <div className="min-w-0">
            <DrawerTitle className="truncate">{user.username}</DrawerTitle>
            <DrawerDescription>{user.role === 'admin' ? 'Administrator' : 'Member'}</DrawerDescription>
          </div>
        </DrawerHeader>

        <div className="flex flex-col gap-5 overflow-y-auto overscroll-contain px-5 pt-2 pb-5">
          <fieldset className="provider-group">
            <legend className="sheet-label">Streaming provider</legend>
            {providers === null ? (
              loadFailed ? (
                <div className="empty-state">
                  Couldn't load providers.{' '}
                  <button className="link-btn" onClick={() => void refresh()}>
                    Retry
                  </button>
                </div>
              ) : (
                <div className="empty-state">Loading providers…</div>
              )
            ) : (
              providers.map((p) => {
                const isSelected = p.id === selected;
                const full = !p.available && !isSelected;
                return (
                  <label key={p.id} className="provider-opt" data-disabled={full || undefined}>
                    <input
                      type="radio"
                      name="provider"
                      value={p.id}
                      checked={isSelected}
                      disabled={full || pending !== null}
                      onChange={() => void pick(p.id)}
                    />
                    <span className="provider-dot" aria-hidden="true" />
                    <span className="provider-text">
                      <span className="provider-name">{p.name}</span>
                      <span className="provider-meta">
                        {p.activeConnections} of {p.maxConnections} streams in use
                      </span>
                    </span>
                    {!p.available && <span className="tag">Full</span>}
                    {pending === p.id && <span className="provider-meta">Switching…</span>}
                  </label>
                );
              })
            )}
          </fieldset>

          <div className="flex flex-col gap-2">
            {user.role === 'admin' && (
              <DrawerClose asChild>
                <Link to="/admin" className="sheet-action">
                  <ShieldIcon aria-hidden="true" /> Admin Portal
                </Link>
              </DrawerClose>
            )}
            <button className="sheet-action sheet-action--danger" onClick={() => void handleLogout()}>
              Log out
            </button>
          </div>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
