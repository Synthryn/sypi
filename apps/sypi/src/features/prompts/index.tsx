import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { PromptsConfig } from "../../config/domains/prompts.ts";
import type { ActionResult } from "../../actions/registry.ts";
import type { Feature, FeatureContext } from "../feature.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { ModelsSource } from "../../runtime/models.ts";
import { postNotice } from "../../state/notice.ts";
import { showToast } from "../toasts/hub.ts";
import type { EffortOnce } from "../effort/once.ts";
import { ConsentSheet, createConsent } from "./consent.tsx";
import { createLibrary } from "./library.ts";
import {
  fillCommands,
  isProjectTemplate,
  maskCommands,
  shellOutput,
  switchForPrompt,
} from "./run.ts";
import {
  argumentHint,
  expandTemplate,
  findTemplate,
  hasPlaceholders,
  TEMPLATE_NAME,
  type PromptTemplate,
} from "./templates.ts";
import { splitArguments } from "../panes/programs.ts";
import { PromptsSheet } from "./view.tsx";
import { fill } from "../../text/template.ts";

export const PROMPTS_OPEN = "prompts.open";
export const PROMPTS_RELOAD = "prompts.reload";
const OWNER = "plugin:prompts";
const OWNER_CONSENT = "plugin:prompts.consent";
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
 * text. Front matter `model:` and `effort:` put the next prompt on that model and effort; a
 * !`command` in the text is replaced by what it prints (a project's prompt asks first). Turned off, it is absent.
 */
export function createPromptsFeature(
  deps: {
    readonly open?: (path: string, config: PromptsConfig) => void;
    /** Prompt folders of enabled plugin bundles. */
    readonly bundleDirs?: () => readonly string[];
    /** What a prompt's `model:`, `effort:` and `!` commands need; without it those prompts are refused. */
    readonly runtime?: () => {
      readonly control: RuntimeControl;
      readonly models: ModelsSource;
      readonly once: EffortOnce;
    };
  } = {},
): Feature {
  const openFile = deps.open ?? ((path, config) => systemOpen(path, config.openCommand));
  return {
    id: "prompts",
    install(context: FeatureContext) {
      const { actions, app, client, config, slots } = context;
      const prefix = (): string => config.get().composer.slashPrefix;
      const reported = new Set<string>();
      const library = createLibrary({
        unreadable: (path, reason) => {
          if (reported.has(path)) return;
          reported.add(path);
          showToast(app, { tone: "warning", text: `Prompt skipped, it cannot be read: ${reason}` });
        },
        config: () => config.get().prompts,
        projectDir: () => {
          const dir = config.get().prompts.projectDirectory;
          if (dir === "") return undefined;
          return isAbsolute(dir) ? dir : join(app.get().runtime?.workspace ?? process.cwd(), dir);
        },
        ...(deps.bundleDirs === undefined ? {} : { bundleDirs: deps.bundleDirs }),
        foreignRoots: () => ({ workspace: app.get().runtime?.workspace, home: homedir() }),
        changed: (list) => commands(list),
        auto: () => config.get().reload.auto,
      });
      const insert = (text: string): void =>
        client.setDraft(client.get().activeSessionId ?? "", text);
      const consent = createConsent();

      /** The prompt's text with its commands run and its model and effort switched to, into the composer. */
      async function prepare(
        template: PromptTemplate,
        args: readonly string[],
      ): Promise<ActionResult> {
        const { masked, commands: found } = maskCommands(template.body);
        const wired = deps.runtime?.();
        const named = template.model !== "" || template.effort !== "";
        if ((named || found.length > 0) && wired === undefined)
          return {
            ok: false,
            reason: "this session cannot run that prompt's commands or switch its model",
          };
        if (
          found.length > 0 &&
          isProjectTemplate(template) &&
          !(await consent.ask(template.name, found))
        )
          return { ok: false, reason: `the commands in "${template.name}" were not allowed` };
        if (wired !== undefined && named) {
          const { models, modelRoles } = config.get();
          const reason = await switchForPrompt(template, {
            source: wired.models,
            once: wired.once,
            roles: modelRoles.roles,
            effortBudgets: models.effortBudgets,
          });
          if (reason !== undefined) return { ok: false, reason };
        }
        // Arguments go in before any output does, so what a command prints is never read as `$1`.
        const text = expandTemplate(masked, args);
        const filled =
          found.length === 0 || wired === undefined
            ? { ok: true as const, text }
            : await fillCommands(text, found, shellOutput(wired.control, client));
        if (!filled.ok) {
          await wired?.once.restore();
          return { ok: false, reason: filled.reason };
        }
        insert(filled.text);
        return { ok: true };
      }
      const prepared = async (
        template: PromptTemplate,
        args: readonly string[],
      ): Promise<ActionResult> => {
        const done = await prepare(template, args);
        if (!done.ok) postNotice(client, done.reason);
        return done;
      };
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
            ...(hint === "" ? {} : { argumentHint: hint }),
            owner: OWNER_COMMANDS,
            run: (argument) => prepare(template, splitArguments(argument ?? "")),
          });
          direct.add(template.name);
        }
      }

      /** Into the composer: a prompt that takes arguments waits there for them. */
      const use = (template: PromptTemplate): void => {
        library.close();
        if (!hasPlaceholders(template.body)) return void prepared(template, []);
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
        return prepare(template, args);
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
          const reload = actions.provide({
            id: PROMPTS_RELOAD,
            title: "Reload saved prompts",
            palette: false,
            run: () => library.reload(),
          });
          const consentSheet = slots.register({
            slot: "palette",
            owner: OWNER_CONSENT,
            op: { kind: "add" },
            render: () => <ConsentSheet consent={consent} />,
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
            reload();
            if (sheet.ok) sheet.registration.dispose();
            if (consentSheet.ok) consentSheet.registration.dispose();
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
