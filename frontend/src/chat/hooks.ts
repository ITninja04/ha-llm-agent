// How components read the store. A component names the part it draws from and is drawn
// again only when that part is a different value, which matters because Home Assistant
// hands the panel a new hass on every state change in the house, many times a minute.
import { useAuiState } from "@assistant-ui/react";
import { createContext, useContext, useSyncExternalStore } from "react";
import type { Group } from "./runtime";
import type { PanelStore } from "./store";

export const StoreContext = createContext<PanelStore | null>(null);

/** The store, for calling it. Reading a field off this does not follow the field. */
export function usePanel(): PanelStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error("used outside the panel");
  return store;
}

/** One part of the store. `pick` must answer the same value until the part changes: a
 * field, or something cheap worked out from fields, never a new array or object. */
export function useStore<T>(pick: (s: PanelStore) => T): T {
  const store = usePanel();
  return useSyncExternalStore(store.subscribe, () => pick(store));
}

/** The items behind the runtime message being drawn. Undefined for the empty reply the
 * runtime puts in by itself while it waits for one. */
export function useGroup(): Group | undefined {
  return useAuiState((s) => s.message.metadata.custom["group"] as Group | undefined);
}
