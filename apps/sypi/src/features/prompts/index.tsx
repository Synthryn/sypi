import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { ReactElement } from "react";
import { CommandPalette } from "sytui";
import type { ActionResult } from "../../actions/registry.ts";
import type { PromptsConfig } from "../../config/domains/prompts.ts";
import { useStore } from "../../state/store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { Feature, FeatureContext } from "../feature.ts";
import { fill } from "../session-commands/model.ts";
import {
  expandTemplate,
  findTemplate,
  hasPlaceholders,
  loadTemplates,
  splitArguments,
  TEMPLATE_NAME,
  type PromptTemplate,
} from "./templates.ts";

export const PROMPTS_OPEN = "prompts.open";
const OWNER = "plugin:prompts";

/** Opens a file with the configured program, else the system opener; never waits for it. */
function systemOpen(path: string, command: string): void {
  const program = command !== "" ? command : process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(program, [path], { detached: true, stdio: "ignore" });
  child.on("error", () => undefined);
  child.unref();
}

function Picker({
  open,
  templates,
  choose,
}: {
  readonly open: Store<boolean>;
  readonly templates: Store<readonly PromptTemplate[]>;
  readonly choose: (template: PromptTemplate) => void;
}): ReactElement | null {
  const { config } = useEnvironment();
  const isOpen = useStore(open, (value) => value);
  const list = useStore(templates, (value) => value);
  if (!isOpen) return null;
  const ui = config.prompts;
  const items = list.map((template) => ({
    id: template.path,
    label: template.name,
    description: `${template.description}  (${template.source === "project" ? ui.projectSource : ui.globalSource})`,
    keywords: template.body.slice(0, 200),
  }));
  return (
    <CommandPalette
      isOpen
      onOpenChange={(next) => open.set(next)}
      title={ui.title}
      placeholder={list.length === 0 ? ui.empty : ui.placeholder}
      sources={[{ id: "prompts", title: ui.title, items }]}
      onAction={(item) => {
        const template = list.find((t) => t.path === item.id);
        if (template !== undefined) choose(template);
      }}
    />
  );
}

/**
 * The prompt templates plugin: `/prompts` lists the templates of your prompts folder and the
 * project's, `/prompts <name> <args>` puts one in the composer with the arguments filled in, and
 * `/prompts new|edit <name>` opens a template's file. Turned off, it is absent.
 */
export function createPromptsFeature(
  deps: { readonly open?: (path: string, config: PromptsConfig) => void } = {},
): Feature {
  const openFile = deps.open ?? ((path, config) => systemOpen(path, config.openCommand));
  return {
    id: "prompts",
    install(context: FeatureContext) {
      const { actions, app, client, config, slots } = context;
      const open = createStore(false);
      const templates = createStore<readonly PromptTemplate[]>([]);
      const folders = () => {
        const ui = config.get().prompts;
        const workspace = app.get().runtime?.workspace ?? process.cwd();
        return [
          { path: ui.directory, source: "global" as const },
          ...(ui.projectDirectory === ""
            ? []
            : [
                {
                  path: isAbsolute(ui.projectDirectory)
                    ? ui.projectDirectory
                    : join(workspace, ui.projectDirectory),
                  source: "project" as const,
                },
              ]),
        ];
      };
      const insert = (text: string): void =>
        client.setDraft(client.get().activeSessionId ?? "", text);
      const choose = (template: PromptTemplate): void => {
        open.set(false);
        const prefix = config.get().composer.slashPrefix;
        // A template with placeholders waits in the composer for its arguments.
        insert(
          hasPlaceholders(template.body)
            ? `${prefix}${actions.get(PROMPTS_OPEN)?.slash?.[0] ?? "prompts"} ${template.name} `
            : expandTemplate(template.body, []),
        );
      };

      async function run(argument?: string): Promise<ActionResult> {
        const ui = config.get().prompts;
        const list = await loadTemplates(folders());
        templates.set(list);
        const [name, ...args] = splitArguments(argument ?? "");
        if (name === undefined) {
          open.set(true);
          return { ok: true };
        }
        if (name === ui.newCommand || name === ui.editCommand) {
          const target = args[0] ?? "";
          if (!TEMPLATE_NAME.test(target))
            return { ok: false, reason: fill(ui.notFound, { name: target }) };
          const existing = findTemplate(list, target);
          if (existing === undefined && name === ui.editCommand) {
            return { ok: false, reason: fill(ui.notFound, { name: target }) };
          }
          const path = existing?.path ?? join(ui.directory, `${target}.md`);
          if (existing === undefined) {
            await mkdir(ui.directory, { recursive: true });
            await writeFile(path, ui.starter, { flag: "wx" });
          }
          openFile(path, ui);
          return { ok: true };
        }
        const template = findTemplate(list, name);
        if (template === undefined) return { ok: false, reason: fill(ui.notFound, { name }) };
        insert(expandTemplate(template.body, args));
        return { ok: true };
      }

      let undo: (() => void) | undefined;
      const sync = (): void => {
        const enabled = config.get().prompts.enabled;
        if (enabled && undo === undefined) {
          const action = actions.register({
            id: PROMPTS_OPEN,
            title: "Prompt templates",
            slash: ["prompts"],
            owner: OWNER,
            run,
          });
          const picker = slots.register({
            slot: "palette",
            owner: OWNER,
            op: { kind: "add" },
            render: () => <Picker open={open} templates={templates} choose={choose} />,
          });
          undo = () => {
            action();
            if (picker.ok) picker.registration.dispose();
            open.set(false);
          };
        } else if (!enabled && undo !== undefined) {
          undo();
          undo = undefined;
        }
      };
      const stop = config.subscribe(sync);
      sync();
      return () => {
        stop();
        undo?.();
        undo = undefined;
      };
    },
  };
}

export const promptsFeature: Feature = createPromptsFeature();
