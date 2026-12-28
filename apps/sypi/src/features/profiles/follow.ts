import { SETTINGS, profilesActive } from "../../config/definitions.ts";
import type { Settings } from "../../config/settings.ts";
import { postNotice } from "../../state/notice.ts";
import type { FeatureContext } from "../feature.ts";
import { ProfileStore } from "./store.ts";

export interface FollowedProfiles {
  readonly store: ProfileStore;
  readonly stop: () => void;
}

/**
 * The part of the profiles feature that works without its page: what each profile inherits is
 * written out, a damaged file is reported, and `profiles.active` applies as it changes.
 */
export function followProfiles(
  { client }: FeatureContext,
  deps: { readonly settings: Settings; readonly home: string },
): FollowedProfiles {
  // A file can be found damaged before any session is open; its notice waits for one.
  const pending: string[] = [];
  const deliver = (): void => {
    if (client.get().activeSessionId === undefined) return;
    for (const message of pending.splice(0)) postNotice(client, message);
  };
  const store = new ProfileStore(deps.home, SETTINGS, (message) => {
    pending.push(message);
    deliver();
  });
  const stopDelivery = client.subscribe(deliver);
  store.sync();
  const stopActive = deps.settings.handle(profilesActive).listen((name) => {
    deps.settings.useProfile(name === "" ? undefined : name);
  });
  return {
    store,
    stop() {
      stopDelivery();
      stopActive();
    },
  };
}
