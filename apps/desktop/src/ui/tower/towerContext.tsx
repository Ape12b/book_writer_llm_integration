// What the built-in Tower views share: the remembered view state (tab, filters, sorting, open evidence list) and whether the user just came back from
// a passage. The Tower workspace owns one `useTowerState` and offers it here, so the views do not keep competing copies. A future module may use
// it or ignore it.
import { createContext, useContext } from 'react';
import type { EvidenceBack } from '@nocturne/domain';
import type { TowerStateApi } from './towerState';

export interface TowerContextValue extends TowerStateApi {
  /** The Tower count the user is coming back to from a passage (Back in the Writing Hall), until the view has restored it. */
  returning: EvidenceBack | null;
  markReturned(): void;
}

export const TowerStateContext = createContext<TowerContextValue | null>(null);

export function useTowerView(): TowerContextValue {
  const v = useContext(TowerStateContext);
  if (!v) throw new Error('TowerStateContext missing');
  return v;
}
