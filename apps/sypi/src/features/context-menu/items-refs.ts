import type { ActionRegistry } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectToolCall } from "../../state/selectors.ts";
import { codeBlocks } from "../transcript/code-blocks.ts";
import { PANES_NVIM } from "../panes/model.ts";
import { appendInline, mention } from "./draft.ts";
import { codeEntries, codeLabel } from "./items-code.ts";
import { openLink, scratchFile } from "./open.ts";
import type { MessageTarget } from "./items-message.ts";
import { toolFacts, type ToolTarget } from "./items-tool.ts";
import type { MenuEntry, TargetRef } from "./registry.ts";
import { extensionFor, linksIn, messageMarkdown, pathsIn, proseOf } from "./text.ts";
import { fill } from "../../text/template.ts";

/** A fenced code block of a message. */
export interface CodeTarget {
  readonly code: string;
  readonly language: string;
  readonly index: number;
  /** The workspace file the block names (fence info or the line above it). */
  readonly path?: string | undefined;
}
/** A file of the workspace a message or card names. */
export interface PathTarget {
  /** Relative to the workspace, as written. */
  readonly path: string;
  readonly line?: number | undefined;
}
export interface LinkTarget {
  readonly url: string;
}

export interface RefDeps {
  readonly client: ClientStore;
  readonly app: AppStore;
  readonly actions: ActionRegistry;
  readonly config: () => SypiConfig;
  /** Opens the save-to-file sheet for a code block. */
  readonly save: (target: CodeTarget) => void;
}

/** What every target of one kind brings along: a card its message and file, a message its code, links and files. */
export function deriveRefs(deps: RefDeps): readonly {
  readonly kind: string;
  readonly derive: (target: TargetRef<never>) => readonly TargetRef[];
}[] {
  const { client, app, config } = deps;
  const workspace = (): string => app.get().runtime?.workspace ?? process.cwd();
  return [
    {
      kind: "tool",
      derive: (target: TargetRef<ToolTarget>) => {
        const call = selectToolCall(client.get(), target.payload.toolCallId);
        const facts = toolFacts(client, target);
        return [
          ...(call === undefined
            ? []
            : [
                {
                  kind: "message",
                  payload: { ids: [call.messageId] },
                } satisfies TargetRef<MessageTarget>,
              ]),
          ...(facts === undefined || facts.file === ""
            ? []
            : [{ kind: "path", payload: { path: facts.file } } satisfies TargetRef<PathTarget>]),
        ];
      },
    },
    {
      kind: "message",
      derive: (target: TargetRef<MessageTarget>) => {
        const ui = config().contextMenu;
        const markdown = messageMarkdown(client.get(), target.payload.ids);
        const prose = proseOf(markdown);
        const code = codeBlocks(markdown)
          .slice(0, ui.maxCodeBlocks)
          .map(
            (block, at) =>
              ({
                kind: "code",
                payload: {
                  language: block.language,
                  code: block.code,
                  path: block.path,
                  index: at + 1,
                },
              }) satisfies TargetRef<CodeTarget>,
          );
        const links = linksIn(prose, ui.maxLinks).map(
          (url) => ({ kind: "link", payload: { url } }) satisfies TargetRef<LinkTarget>,
        );
        const paths = pathsIn(prose, workspace(), ui.maxPaths).map(
          (found) =>
            ({
              kind: "path",
              payload: { path: found.path, line: found.line },
            }) satisfies TargetRef<PathTarget>,
        );
        return [...code, ...links, ...paths];
      },
    },
  ];
}

export function refEntries(deps: RefDeps): readonly MenuEntry[] {
  const { client, actions } = deps;
  const code: MenuEntry<CodeTarget>[] = [
    ...codeEntries({ client, actions }),
    {
      id: "code.copy",
      target: "code",
      icon: "copy",
      order: 0,
      label: (target, { config }) => codeLabel(config.contextMenu.codeCopy, target.payload),
      run: (target, { copy }) => copy(target.payload.code),
    },
    {
      id: "code.save",
      target: "code",
      icon: "save",
      order: 3,
      label: (target, { config }) => codeLabel(config.contextMenu.codeSave, target.payload),
      run: (target) => deps.save(target.payload),
    },
    {
      id: "code.open",
      target: "code",
      icon: "open",
      order: 4,
      label: (target, { config }) => codeLabel(config.contextMenu.codeOpen, target.payload),
      async run(target) {
        // The editor pane belongs to the panes package, which may be off.
        if (actions.get(PANES_NVIM) === undefined)
          throw new Error(deps.config().contextMenu.noEditor);
        const file = await scratchFile(target.payload.code, extensionFor(target.payload.language));
        const result = await actions.run(PANES_NVIM, file);
        if (!result.ok) throw new Error(result.reason);
      },
    },
  ];
  const path: MenuEntry<PathTarget>[] = [
    {
      id: "path.open",
      target: "path",
      icon: "open",
      order: 0,
      label: (target, { config }) =>
        fill(config.contextMenu.pathOpen, { path: target.payload.path }),
      async run(target) {
        const { path: file, line } = target.payload;
        if (actions.get(PANES_NVIM) === undefined)
          throw new Error(deps.config().contextMenu.noEditor);
        const result = await actions.run(PANES_NVIM, line === undefined ? file : `${file}:${line}`);
        if (!result.ok) throw new Error(result.reason);
      },
    },
    {
      id: "path.copy",
      target: "path",
      icon: "copy",
      order: 1,
      label: (target, { config }) =>
        fill(config.contextMenu.pathCopy, { path: target.payload.path }),
      run: (target, { copy }) => copy(target.payload.path),
    },
    {
      id: "path.attach",
      target: "path",
      icon: "attach",
      order: 2,
      label: (target, { config }) =>
        fill(config.contextMenu.pathAttach, { path: target.payload.path }),
      when: (_, { config }) => config.composer.fileEnabled,
      run: (target, { config }) =>
        appendInline(client, actions, mention(config.composer.filePrefix, target.payload.path)),
    },
  ];
  const link: MenuEntry<LinkTarget>[] = [
    {
      id: "link.open",
      target: "link",
      icon: "globe",
      order: 0,
      label: (target, { config }) =>
        fill(config.contextMenu.linkOpen, { link: target.payload.url }),
      run: (target) => openLink(target.payload.url),
    },
    {
      id: "link.copy",
      target: "link",
      icon: "link",
      order: 1,
      label: (target, { config }) =>
        fill(config.contextMenu.linkCopy, { link: target.payload.url }),
      run: (target, { copy }) => copy(target.payload.url),
    },
  ];
  return [...code, ...path, ...link];
}
