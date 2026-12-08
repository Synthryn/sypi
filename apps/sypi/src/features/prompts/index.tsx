import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { PromptsConfig } from "../../config/domains/prompts.ts";
import type { ActionResult } from "../../actions/registry.ts";
import type { Feature, FeatureContext } from "../feature.ts";
import { createLibrary } from "./library.ts";
import {
  argumentHint,
  expandTemplate,
  findTemplate,
  hasPlaceholders,
  splitArguments,
  TEMPLATE_NAME,
  type PromptTemplate,
} from "./templates.ts";
import { PromptsSheet } from "./view.tsx";
import { fill } from "../../text/template.ts";

export const PROMPTS_OPEN = "prompts.open";
const OWNER = "plugin:prompts";
/** Owner of the one command per saved prompt, so reloading them leaves the manager's own action alone. */
const OWNER_COMMANDS = "plugin:prompts.commands";

/** Opens a file with the configured program, else the system opener; never waits for it. */
function systemOpen(path: string, command: string): void {
  const program = command !== "" ? command : process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(program, [path], { detached: true, stdio: "ignore" });
  child.on("error", () => undefined);
  child.unref();
}

/**
 * Saved prompts: every `<name>.md` of your prompts folder and the project's is a `/name` command
 * (arguments fill `$1`, `$ARGUMENTS`...) that puts the text in the composer for you to read and
 * send; `/prompts` manages them (search, preview, new, edit, duplicate, delete). Prompt files are
 * text only: they run nothing and change no setting. Turned off, it is absent.
 */
export function createPromptsFeature(
  deps: {
    readonly open?: (path: string, config: PromptsConfig) => void;
    /** Prompt folders of enabled plugin bundles. */
    readonly bundleDirs?: () => readonly string[];
  } = {},
): Feature {
  const openFile = deps.open ?? ((path, config) => systemOpen(path, config.openCommand));
  return {
    id: "prompts",
    install(context: FeatureContext) {
      const { actions, app, client, config, slots } = context;
      const prefix = (): string => config.get().composer.slashPrefix;
      const library = createLibrary({
        config: () => config.get().prompts,
        projectDir: () => {
          const dir = config.get().prompts.projectDirectory;
          if (dir === "") return undefined;
          return isAbsolute(dir) ? dir : join(app.get().runtime?.workspace ?? process.cwd(), dir);
        },
        ...(deps.bundleDirs === undefined ? {} : { bundleDirs: deps.bundleDirs }),
        foreignRoots: () => ({ workspace: app.get().runtime?.workspace, home: homedir() }),
        changed: (list) => commands(list),
      });
      const insert = (text: string): void =>
        client.setDraft(client.get().activeSessionId ?? "", text);
      /** The names that have a command of their own (a name a built-in command uses has none). */
      const direct = new Set<string>();

      function commands(list: readonly PromptTemplate[]): void {
        actions.unregisterOwner(OWNER_COMMANDS);
        direct.clear();
        if (!config.get().prompts.enabled) return;
        const taken = new Set(
          actions
            .list()
            .flatMap((a) => a.slash ?? [])
            .map((name) => name.toLowerCase()),
        );
        for (const template of list) {
          const id = `prompts.use.${template.name}`;
          const winner = findTemplate(list, template.name);
          if (winner !== template || taken.has(template.name.toLowerCase())) continue;
          const hint = argumentHint(template);
          actions.register({
            id,
            title: hint === "" ? template.description : `${template.description} · ${hint}`,
            subtitle: `${prefix()}${template.name} · ${
              template.source === "project"
                ? config.get().prompts.projectSource
                : config.get().prompts.globalSource
            }`,
            icon: "note",
            slash: [template.name],
            owner: OWNER_COMMANDS,
            run: (argument) => {
              insert(expandTemplate(template.body, splitArguments(argument ?? "")));
            },
          });
          direct.add(template.name);
        }
      }

      /** Into the composer: a prompt that takes arguments waits there for them. */
      const use = (template: PromptTemplate): void => {
        library.close();
        if (!hasPlaceholders(template.body)) return insert(expandTemplate(template.body, []));
        const command = direct.has(template.name)
          ? template.name
          : `${actions.get(PROMPTS_OPEN)?.slash?.[0] ?? "prompts"} ${template.name}`;
        insert(`${prefix()}${command} `);
      };

      async function run(argument?: string): Promise<ActionResult> {
        const ui = config.get().prompts;
        await library.reload();
        const list = library.state.get().list;
        const [name, ...args] = splitArguments(argument ?? "");
        if (name === undefined) {
          library.open();
          return { ok: true };
        }
        if (name === ui.newCommand || name === ui.editCommand) {
          const target = args[0] ?? "";
          if (!TEMPLATE_NAME.test(target))
            return { ok: false, reason: fill(ui.notFound, { name: target }) };
          library.open();
          const existing = findTemplate(list, target);
          if (existing !== undefined) library.startEdit(existing);
          else if (name === ui.editCommand) {
            library.close();
            return { ok: false, reason: fill(ui.notFound, { name: target }) };
          } else library.startNew(target);
          return { ok: true };
        }
        const template = findTemplate(list, name);
        if (template === undefined) return { ok: false, reason: fill(ui.notFound, { name }) };
        insert(expandTemplate(template.body, args));
        return { ok: true };
      }

      let undo: (() => void) | undefined;
      let scheduled: ReturnType<typeof setImmediate> | undefined;
      const sync = (): void => {
        const enabled = config.get().prompts.enabled;
        if (enabled && undo === undefined) {
          const action = actions.register({
            id: PROMPTS_OPEN,
            title: "Saved prompts",
            slash: ["prompts"],
            owner: OWNER,
            run,
          });
          const sheet = slots.register({
            slot: "palette",
            owner: OWNER,
            op: { kind: "add" },
            render: () => (
              <PromptsSheet
                library={library}
                use={use}
                openFile={(t) => openFile(t.path, config.get().prompts)}
              />
            ),
          });
          // After the first frame: reading the folders must not delay the start.
          scheduled = setImmediate(() => void library.reload());
          undo = () => {
            action();
            if (sheet.ok) sheet.registration.dispose();
            library.close();
            actions.unregisterOwner(OWNER_COMMANDS);
            direct.clear();
          };
        } else if (!enabled && undo !== undefined) {
          undo();
          undo = undefined;
        } else if (enabled) void library.reload();
      };
      const stop = config.subscribe(sync);
      sync();
      return () => {
        stop();
        clearImmediate(scheduled);
        undo?.();
        undo = undefined;
        library.dispose();
      };
    },
  };
}

export const promptsFeature: Feature = createPromptsFeature();
