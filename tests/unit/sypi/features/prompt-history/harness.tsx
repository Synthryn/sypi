import type {
  RuntimeControl,
  SavedMessageHit,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import type { ActionResult } from "../../../../../apps/sypi/src/actions/registry.ts";
import type { ClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { mountFeature } from "../testing.tsx";
import { promptHistoryFeature } from "../../../../../apps/sypi/src/features/prompt-history/index.tsx";

/** One finished exchange per entry: the user's text then the assistant's reply. */
export function seed(
  client: ClientStore,
  sessionId: string,
  title: string,
  turns: readonly (readonly [user: string, reply: string])[],
): void {
  let seq = 1;
  client.push({ type: "session.opened", sessionId, seq: seq++, title });
  turns.forEach(([user, reply], index) => {
    const say = (role: "user" | "assistant", text: string): void => {
      const messageId = `${role}-${sessionId}${index}`;
      client.push(
        { type: "message.started", sessionId, seq: seq++, messageId, role },
        {
          type: "block.delta",
          sessionId,
          seq: seq++,
          messageId,
          blockId: `${messageId}:text`,
          kind: "text",
          text,
        },
      );
    };
    say("user", user);
    say("assistant", reply);
  });
  client.flush();
}

export interface Calls {
  readonly forks: string[];
  readonly sent: string[];
  readonly fresh: number[];
}

export async function mount(
  options: {
    readonly settings?: Record<string, Record<string, unknown>>;
    readonly hits?: readonly SavedMessageHit[];
    readonly full?: string;
    readonly forkResult?: ActionResult;
    /** The saved-session search rejects with this message. */
    readonly searchFailure?: string;
  } = {},
) {
  const calls: Calls = { forks: [], sent: [], fresh: [] };
  const searches: string[] = [];
  const control = {
    library: {
      recorded: {
        search: (query: string) => {
          searches.push(query);
          if (options.searchFailure !== undefined) {
            return Promise.reject(new Error(options.searchFailure));
          }
          return Promise.resolve({ items: options.hits ?? [], next: undefined });
        },
        messages: () =>
          Promise.resolve({
            ok: true,
            messages: [{ sequence: "7", role: "user", text: options.full ?? "" }],
          }),
      },
    },
  } as unknown as RuntimeControl;
  const m = await mountFeature(promptHistoryFeature({ control }), ["composer.banner", "palette"], {
    ...(options.settings === undefined ? {} : { settings: options.settings }),
    rows: 30,
    before: ({ actions }) => {
      actions.register({ id: "composer.focus", title: "focus", run: () => undefined });
      actions.register({
        id: "session.send",
        title: "send",
        run: (text) => void calls.sent.push(text ?? ""),
      });
      actions.register({
        id: "session.fork",
        title: "fork",
        run: (id) => {
          calls.forks.push(id ?? "");
          return options.forkResult ?? { ok: true };
        },
      });
      actions.register({
        id: "session.new",
        title: "new",
        run: () => void calls.fresh.push(1),
      });
    },
  });
  seed(m.client, "s1", "Main work", [
    ["fix the login bug", "fixed it"],
    ["add a dark mode toggle", "added it"],
  ]);
  m.client.switchSession("s1");
  await m.settle();
  const keys = async (text: string): Promise<void> => {
    await m.view.user.keyboard(text);
    await m.settle();
  };
  return { ...m, calls, searches, keys, frame: () => m.view.frame() };
}
