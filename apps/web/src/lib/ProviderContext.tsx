import { createContext, useContext } from 'react';
import type { ProviderInfo } from './api';

export interface ProviderState {
  /** null until the first /api/providers response (or if it failed). */
  providers: ProviderInfo[] | null;
  /** Server can remux live TS to HLS (ffmpeg present) — needed for AirPlay of live channels. */
  hlsAvailable: boolean;
  selected: string;
  /** Display name of the selected provider ('' while unknown). */
  selectedName: string;
  refresh: () => Promise<void>;
  /** PUT the new provider, then remount the routed outlet so all catalog data refetches. */
  switchTo: (providerId: string) => Promise<void>;
}

export const ProviderContext = createContext<ProviderState | null>(null);

export function useProviders(): ProviderState {
  const v = useContext(ProviderContext);
  if (!v) throw new Error('useProviders must be used within AuthGate');
  return v;
}
