import type { SubscriptionPauseView } from "../../../../../packages/protocol/src/subscription-pause.ts";
import type { SavedResetsConfig } from "../../config/domains/saved-resets.ts";
import type { ResetsSource } from "../../runtime/resets.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import { postNotice } from "../../state/notice.ts";
import { fill } from "../../text/template.ts";
import { withoutResetsPrefix } from "../usage/resets-model.ts";

/**
 * When an account newly hits its limit and saved resets are on, says how many it holds and that
 * /usage reset spends one. It only reads: nothing here can spend, and a failed read posts its
 * named error and leaves the pause and the resume exactly as they were.
 */
export function followWall(deps: {
  readonly pauses: Store<readonly SubscriptionPauseView[]>;
  readonly resets: () => ResetsSource | undefined;
  /** The runtime's credential for the provider account a pause names. */
  readonly credential: (provider: string, accountId: string) => Promise<string | undefined>;
  readonly config: () => SavedResetsConfig;
  readonly client: ClientStore;
}): () => void {
  let known = new Set<string>();
  const look = async (view: SubscriptionPauseView, source: ResetsSource): Promise<void> => {
    const ui = deps.config();
    const account = `${view.provider} ${view.accountId}`;
    let credential: string | undefined;
    try {
      credential = await deps.credential(view.provider, view.accountId);
      if (credential === undefined) throw new Error("no signed-in account matches");
      const { available } = await source.list(credential);
      if (available > 0) postNotice(deps.client, fill(ui.wall, { count: available, account }));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const reason = credential === undefined ? message : withoutResetsPrefix(credential, message);
      postNotice(deps.client, fill(ui.error, { account, error: reason }));
    }
  };
  const follow = (): void => {
    const views = deps.pauses.get();
    const fresh = views.filter((view) => !known.has(view.key));
    known = new Set(views.map((view) => view.key));
    const source = deps.resets();
    if (source === undefined || !deps.config().enabled) return;
    for (const view of fresh) void look(view, source);
  };
  known = new Set(deps.pauses.get().map((view) => view.key));
  return deps.pauses.subscribe(follow);
}
