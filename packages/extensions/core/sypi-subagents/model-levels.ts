import * as ExtensionApi from "@synthryn/sypi-coding-agent/extension-api";
import type { Fg as Foreground } from "@synthryn/sypi-coding-agent/extension-ui";
import {
  wrapTextWithAnsi,
  type CancelClaim,
  type Component,
  type RenderContext,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";

type ExtensionContext = ExtensionApi.ExtensionContext;

const { getSelectListTheme, legend, loadAllSubagentDefinitions, mountBoard } = ExtensionApi;

type OrchestratorModelLevel = "scout" | "builder" | "strong";

export interface OrchestratorModelSelection {
  readonly scout?: string;
  readonly builder?: string;
  readonly strong?: string;
}

interface AvailableModel {
  readonly provider: string;
  readonly id: string;
}

const KEEP_CURRENT_MODEL = "keep current model";
const MODEL_LEVELS: readonly {
  readonly key: OrchestratorModelLevel;
  readonly label: string;
  readonly guidance: string;
  readonly job: string;
  readonly examples: string;
  readonly frequency: string;
}[] = [
  {
    key: "scout",
    label: "scout · fast and efficient",
    guidance: "sonnet/luna-style · kimi/deepseek/glm fast variants",
    job: "maps the code; can make tiny safe edits; cheap",
    examples: "find files · trace a symbol · fix a typo or tiny guard",
    frequency: "often 0-1 per task; safe to call again for a missing fact",
  },
  {
    key: "builder",
    label: "builder · strong coding",
    guidance: "opus/terra-style · choose a capable coding model",
    job: "makes one focused change and proves it",
    examples: "fix one bug · add one test · wire one small feature",
    frequency: "usually one focused lane per change",
  },
  {
    key: "strong",
    label: "specialist + generalist + orchestrator · strongest",
    guidance: "fable/sol or opus/terra level · strongest kimi/deepseek/glm variant",
    job: "specialist solves hard work; generalist owns normal work; orchestrator plans and delegates",
    examples: "debug a race · implement across files · split and verify parallel work",
    frequency: "use when the task earns it; commonly 0-2 calls, orchestrator usually once",
  },
];

const MODEL_LEVEL_ROLES: Readonly<Record<OrchestratorModelLevel, readonly string[]>> = {
  scout: ["scout"],
  builder: ["builder"],
  strong: ["specialist", "generalist", "orchestrator"],
};

async function availableModels(ctx: ExtensionContext): Promise<string[]> {
  try {
    const models = ctx.modelRegistry.getAvailable();
    return [
      ...new Set(models.map((model: AvailableModel) => `${model.provider}/${model.id}`)),
    ].toSorted((left, right) => left.localeCompare(right));
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(`orchestrator: available model lookup failed — ${detail}`, "warning");
    return [];
  }
}

type OrchestratorModelLevelInfo = (typeof MODEL_LEVELS)[number];

interface OrchestratorModelLevelsPickerOptions {
  readonly levels: readonly OrchestratorModelLevelInfo[];
  readonly models: readonly string[];
  readonly availableNote: string;
  readonly fg: Foreground;
  readonly done: (selection: OrchestratorModelSelection | undefined) => void;
}

const ORCHESTRATOR_LEVEL_BINDINGS = [
  {
    kind: "move",
    capability: "cursor",
    keys: [
      ["\x1b[A", -1],
      ["\x1b[B", 1],
    ],
    keyHint: "↑↓",
    pointers: ["wheel", "hover"],
    pointerHint: "wheel",
    action: "move",
  },
  {
    kind: "activate",
    capability: "commit",
    keys: [["\r", 0]],
    keyHint: "enter",
    pointers: ["click"],
    pointerHint: "click",
    action: "choose",
  },
  {
    kind: "cancel",
    capability: "dismiss",
    keys: [
      ["\x1b", 0],
      ["q", 0],
    ],
    keyHint: "esc/q",
    pointers: ["outside"],
    pointerHint: "",
    action: "back",
  },
] as const;

const orchestratorLegend = legend({ bindings: ORCHESTRATOR_LEVEL_BINDINGS });

function createOrchestratorModelLevelsPicker(
  options: OrchestratorModelLevelsPickerOptions,
): Component {
  const { levels, models, availableNote, fg, done } = options;
  const choices = [KEEP_CURRENT_MODEL, ...models];
  const selected = new Map<OrchestratorModelLevel, string>();
  let levelIndex = 0;
  let picker: ExtensionApi.SearchablePicker<string>;

  const finish = (): void => {
    const selection: { scout?: string; builder?: string; strong?: string } = {};
    for (const level of levels) {
      const choice = selected.get(level.key);
      if (choice !== undefined && choice !== KEEP_CURRENT_MODEL) {
        selection[level.key] = choice;
      }
    }
    done(selection);
  };

  const back = (): void => {
    if (levelIndex === 0) {
      done(undefined);
      return;
    }
    levelIndex -= 1;
    replacePicker();
  };

  const advance = (choice: string): void => {
    const level = levels[levelIndex];
    if (level === undefined) {
      finish();
      return;
    }
    selected.set(level.key, choice);
    if (levelIndex === levels.length - 1) finish();
    else {
      levelIndex += 1;
      replacePicker();
    }
  };

  const buildPicker = (): ExtensionApi.SearchablePicker<string> => {
    const level = levels[levelIndex];
    const previousChoice = level === undefined ? undefined : selected.get(level.key);
    return new ExtensionApi.SearchablePicker<string>({
      items: choices.map((value) => ({ value, label: value })),
      theme: getSelectListTheme(),
      maxVisibleRows: Math.min(Math.max(choices.length, 1), 12),
      layout: { regionIdPrefix: "select-item" },
      legend: false,
      noMatches: "no matching configured models",
      ...(previousChoice === undefined ? { selectedIndex: 0 } : { selectedValue: previousChoice }),
      onSelect: (selection): void => advance(selection.value),
      onCancel: back,
    });
  };

  const replacePicker = (): void => {
    const previous = picker;
    picker = buildPicker();
    previous.dispose();
  };

  picker = buildPicker();

  const inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event): void => {
      if (event.type === "key" && event.data === "q") {
        back();
        return;
      }
      picker.inputLayer.handleInput(event);
    },
  };
  Object.defineProperty(inputLayer, "pointerPolicy", {
    configurable: true,
    enumerable: true,
    get: () => picker.inputLayer.pointerPolicy,
  });
  const cancelClaim: CancelClaim = {
    rung: "focused-layer",
    isActive: (): boolean => true,
    settle: (): void => back(),
  };

  const introLines = (width: number): string[] => {
    const level = levels[levelIndex];
    if (level === undefined) return [];
    const contentWidth = Math.max(1, width);
    return [
      fg("accent", `level ${levelIndex + 1}/${levels.length} · ${level.label}`),
      ...wrapTextWithAnsi(fg("muted", `recommended: ${level.guidance}`), contentWidth),
      ...wrapTextWithAnsi(fg("muted", `job: ${level.job}`), contentWidth),
      ...wrapTextWithAnsi(fg("muted", `examples: ${level.examples}`), contentWidth),
      ...wrapTextWithAnsi(fg("muted", `when: ${level.frequency}`), contentWidth),
      fg("dim", availableNote),
      "",
    ];
  };

  return {
    get pointerPolicy() {
      return picker.pointerPolicy;
    },
    inputLayer,
    cancelClaim,
    render(width: number, context?: RenderContext): string[] {
      const intro = introLines(width);
      return [...intro, ...picker.render(width, context?.offset(intro.length))];
    },
    handleInput(data: string): void {
      if (data === "q") {
        back();
        return;
      }
      picker.handleInput(data);
    },
    invalidate(): void {
      picker.invalidate();
    },
    dispose(): void {
      picker.dispose();
    },
  };
}

function configuredModelLevels(ctx: ExtensionContext): ReadonlySet<OrchestratorModelLevel> {
  const definitions = loadAllSubagentDefinitions(ctx.cwd, ctx.isProjectTrusted());
  return new Set(
    MODEL_LEVELS.filter((level) =>
      MODEL_LEVEL_ROLES[level.key].some((role) => {
        const model = definitions.get(role)?.model;
        return model !== undefined && model !== "";
      }),
    ).map((level) => level.key),
  );
}

export async function selectOrchestratorModelLevels(
  ctx: ExtensionContext,
): Promise<OrchestratorModelSelection | undefined> {
  const models = await availableModels(ctx);
  const configured = configuredModelLevels(ctx);
  const levels = MODEL_LEVELS.filter((level) => !configured.has(level.key));
  if (levels.length === 0) return {};
  const availableNote =
    models.length === 0
      ? "no configured models found · keep current uses the session model"
      : `${models.length} configured model${models.length === 1 ? "" : "s"} shown below`;
  return mountBoard<OrchestratorModelSelection | undefined>(
    ctx,
    (done, host) =>
      createOrchestratorModelLevelsPicker({
        levels,
        models,
        availableNote,
        fg: host.fg,
        done,
      }),
    {
      height: "centered",
      title: "orchestrator setup",
      legend: orchestratorLegend,
      cancelValue: () => undefined,
    },
  );
}
