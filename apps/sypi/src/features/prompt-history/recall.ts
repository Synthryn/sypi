import type { ActionRegistry, ActionResult } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { RecordedControl, RuntimeControl } from "../../runtime/control.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import type { Prompt } from "./model.ts";

/** An open prompt search: which prompts it covers and the session whose composer receives the choice. */
export interface SearchState {
  readonly scope: "session" | "all";
  readonly sessionId: string;
  /** What the composer held when the search was asked for; keys that reached it before the field had the focus are moved from it into the field. */
  readonly draft: string;
}

/** What the search view needs from the feature. */
export interface Recall {
  readonly client: ClientStore;
  /** Saved messages of every session; `undefined` when the runtime keeps none. */
  recorded(): RecordedControl | undefined;
  setScope(scope: SearchState["scope"]): void;
  close(): void;
  /** Puts `prompt` in the composer of the session the search was opened in, and closes the search. */
  insert(prompt: Prompt): Promise<void>;
}

export function createRecall(deps: {
  readonly client: ClientStore;
  readonly config: Store<SypiConfig>;
  readonly actions: ActionRegistry;
  readonly control: RuntimeControl;
  readonly state: Store<SearchState | undefined>;
}): Recall & { toggle(): ActionResult } {
  const { client, config, actions, control, state } = deps;
  const close = (): void => {
    state.set(undefined);
    void actions.run("composer.focus");
  };
  /** A saved prompt arrives as an excerpt; the full text is read back when it is chosen. */
  async function fullText(prompt: Prompt): Promise<string> {
    const recorded = control.library?.recorded;
    if (!prompt.saved || recorded === undefined || prompt.submissionId === undefined) {
      return prompt.text;
    }
    try {
      const stored = await recorded.messages(prompt.sessionId, prompt.submissionId);
      const full = stored.ok
        ? stored.messages.find((m) => m.sequence === prompt.sequence && m.role === "user")
        : undefined;
      return full?.text ?? prompt.text;
    } catch {
      return prompt.text;
    }
  }
  return {
    client,
    recorded: () => control.library?.recorded,
    setScope: (scope) => state.set((now) => (now === undefined ? now : { ...now, scope })),
    close,
    async insert(prompt) {
      const target = state.get()?.sessionId;
      const text = await fullText(prompt);
      if (target === undefined) return;
      const draft = client.get().ui[target]?.draft ?? "";
      const append = config.get().promptHistory.insert === "append" && draft !== "";
      client.setDraft(target, append ? `${draft} ${text}` : text);
      close();
    },
    /** Opens the search; asked again while it is open it switches the scope, as the key does inside it. */
    toggle() {
      const now = state.get();
      if (now === undefined) {
        const sessionId = client.get().activeSessionId ?? "";
        state.set({
          scope: config.get().promptHistory.scope,
          sessionId,
          draft: client.get().ui[sessionId]?.draft ?? "",
        });
      } else {
        state.set({
          ...now,
          scope: now.scope === "session" ? "all" : "session",
        });
      }
      return { ok: true };
    },
  };
}
