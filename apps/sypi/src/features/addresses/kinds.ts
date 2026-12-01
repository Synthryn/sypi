import { META_KIND_NAMES } from "../../../../../packages/protocol/src/meta-address.ts";
import type { ExtensionsSource } from "../../runtime/extensions.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import { createStore } from "../../state/create-store.ts";
import { useStore } from "../../state/store.ts";
import type { Feature } from "../feature.ts";

/** The kinds an address in a reply may name: the core's until the runtime says what is enabled. */
const kinds = createStore<readonly string[]>(META_KIND_NAMES);

/** The address kinds links are made for; follows the runtime's enabled packages. */
/** The kinds links are made for right now. */
export const currentAddressKinds = (): readonly string[] => kinds.get();

export const useAddressKinds = (): readonly string[] => useStore(kinds, (value) => value);

/**
 * Asks the runtime for the enabled kinds when the session changes and when its packages change,
 * never per render. A runtime that cannot say leaves the core kinds.
 */
export function addressKindsFeature(deps: {
  readonly control: Pick<RuntimeControl, "addressKinds">;
  readonly extensions?: ExtensionsSource;
}): Feature {
  return {
    id: "address-kinds",
    install({ client }) {
      let asked = 0;
      let session = client.get().activeSessionId;
      // The kinds reply is a few names, far cheaper than re-reading the package list, so every
      // package change asks again; an unchanged answer leaves the store (and its readers) alone.
      const refresh = async (): Promise<void> => {
        const mine = (asked += 1);
        const found = await deps.control.addressKinds?.();
        if (mine !== asked || found === undefined) return;
        const current = kinds.get();
        if (found.length !== current.length || found.some((kind, at) => kind !== current[at])) {
          kinds.set(found);
        }
      };
      void refresh();
      const stops = [
        client.subscribe(() => {
          const next = client.get().activeSessionId;
          if (next === session) return;
          session = next;
          void refresh();
        }),
        ...[deps.extensions?.onChanged?.(() => void refresh())].flatMap((stop) =>
          stop ? [stop] : [],
        ),
      ];
      return () => {
        asked += 1;
        for (const stop of stops) stop();
        kinds.set(META_KIND_NAMES);
      };
    },
  };
}
