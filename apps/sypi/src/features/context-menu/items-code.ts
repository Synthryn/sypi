import type { ActionRegistry } from "../../actions/registry.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectDraft } from "../../state/selectors.ts";
import { fill } from "../session-commands/model.ts";
import { commandOf } from "../transcript/code-blocks.ts";
import { appendToDraft, replaceDraft } from "./draft.ts";
import type { CodeTarget } from "./items-refs.ts";
import type { MenuEntry } from "./registry.ts";

/** The action the composer provides to run a line as the user's own shell command. */
export const SHELL_ACTION = "composer.shell";

/** `{language}` and `{n}` of a code item; a block without a language leaves no double space. */
export const codeLabel = (template: string, target: CodeTarget): string =>
  fill(template, { language: target.language, n: target.index }).replace(/\s+/gu, " ").trim();

const listed = (setting: string): readonly string[] =>
  setting
    .split(",")
    .map((word) => word.trim().toLowerCase())
    .filter((word) => word !== "");

/** Run (shell blocks) and Apply (blocks that name a file): the two items that hand work to the session. */
export function codeEntries(deps: {
  readonly client: ClientStore;
  readonly actions: ActionRegistry;
}): readonly MenuEntry<CodeTarget>[] {
  const { client, actions } = deps;
  return [
    {
      id: "code.run",
      target: "code",
      icon: "terminal",
      order: 1,
      label: (target, { config }) => codeLabel(config.contextMenu.codeRun, target.payload),
      when: (target, { config }) =>
        listed(config.copy.shellLanguages).includes(target.payload.language) &&
        commandOf(target.payload.code) !== "",
      async run(target, { config }) {
        const { copy, composer } = config;
        const command = commandOf(target.payload.code);
        if (!composer.shellEnabled) throw new Error(copy.runOff);
        if (copy.runMode === "run") {
          const result = await actions.run(SHELL_ACTION, command);
          if (!result.ok) throw new Error(result.reason);
          return;
        }
        const sessionId = client.get().activeSessionId;
        if (sessionId !== undefined && selectDraft(client.get(), sessionId).trim() !== "") {
          throw new Error(copy.runBusy);
        }
        replaceDraft(client, actions, `${composer.shellPrefix}${command}`);
      },
    },
    {
      id: "code.apply",
      target: "code",
      icon: "bolt",
      order: 2,
      label: (target, { config }) => codeLabel(config.contextMenu.codeApply, target.payload),
      when: (target) => target.payload.path !== undefined,
      run(target, { config }) {
        const { path, language, code } = target.payload;
        appendToDraft(
          client,
          actions,
          fill(config.copy.applyPrompt, { path: path ?? "", language, code }),
        );
      },
    },
  ];
}
