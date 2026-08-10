/** sypi-scheduler/prompts — reusable composer text beside scheduled prompts. */
import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { type Static, Type } from "typebox";
import { Check } from "typebox/value";
import {
  extensionStateDir,
  getSelectListTheme,
  mountBoard,
  readAtomicStateObject,
  updateAtomicStateObject,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type JsonObject,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  clampLines,
  type Component,
  type RenderContext,
  type SelectItem,
  type SelectListLayoutOptions,
  type SelectListTheme,
  SelectList,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";

export const PROMPT_STATE_VERSION = 1;
export const MAX_PROMPT_NAME_CHARS = 80;
export const MAX_PROMPT_CONTENT_CHARS = 20_000;
export const MAX_PROMPTS = 200;
export const MAX_PROMPT_STATE_BYTES = 2_000_000;
export const BOARD_HINT = "up/down move · enter use · a add · e edit · d delete · q/esc close";

const PromptSchema = Type.Object({
  id: Type.String({ minLength: 1 }),
  name: Type.String({ minLength: 1, maxLength: MAX_PROMPT_NAME_CHARS }),
  content: Type.String({ minLength: 1, maxLength: MAX_PROMPT_CONTENT_CHARS }),
  createdAt: Type.Number(),
  updatedAt: Type.Number(),
});

const PromptStateSchema = Type.Object({
  version: Type.Literal(PROMPT_STATE_VERSION),
  prompts: Type.Array(PromptSchema, { maxItems: MAX_PROMPTS }),
});

export type SavedPrompt = Static<typeof PromptSchema>;

interface PromptState extends JsonObject {
  readonly version: typeof PROMPT_STATE_VERSION;
  readonly prompts: SavedPrompt[];
}

interface PromptStoreIO {
  readonly read: () => JsonObject | undefined;
  readonly update: (mutate: (current: JsonObject | undefined) => JsonObject) => JsonObject;
}

export interface PromptStoreOptions {
  readonly io?: PromptStoreIO;
  readonly now?: () => number;
  readonly id?: () => string;
  readonly maxPrompts?: number;
  readonly maxSerializedBytes?: number;
}

type PromptNotice = (message: string) => void;

export interface UpsertPromptResult {
  readonly prompt: SavedPrompt;
  readonly replaced: boolean;
}

export function promptsPath(): string {
  return join(extensionStateDir("scheduler"), "prompts.json");
}

function liveIO(): PromptStoreIO {
  return {
    read: () => readAtomicStateObject(promptsPath()),
    update: (mutate) => updateAtomicStateObject(promptsPath(), mutate),
  };
}

function emptyState(): PromptState {
  return { version: PROMPT_STATE_VERSION, prompts: [] };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function serializedBytes(state: PromptState): number {
  return Buffer.byteLength(JSON.stringify(encodeState(state)), "utf8");
}

function promptNameIsSafe(name: string): boolean {
  for (const character of name) {
    const code = character.codePointAt(0);
    if (code === undefined) continue;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return false;
    if (
      code === 0x034f ||
      code === 0x061c ||
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2060 && code <= 0x206f) ||
      code === 0xfeff
    ) {
      return false;
    }
  }
  return true;
}

function stateIsValid(
  raw: JsonObject,
  maxPrompts: number,
  maxSerializedBytes: number,
): raw is PromptState {
  if (!Check(PromptStateSchema, raw)) return false;
  const state = raw as PromptState;
  if (state.prompts.length > maxPrompts || serializedBytes(state) > maxSerializedBytes)
    return false;
  return state.prompts.every((prompt) => {
    try {
      assertPromptText(prompt.name, prompt.content);
      return true;
    } catch {
      return false;
    }
  });
}

function decodeState(
  raw: JsonObject | undefined,
  maxPrompts: number,
  maxSerializedBytes: number,
  notice?: PromptNotice,
): PromptState {
  if (raw === undefined) return emptyState();
  if (stateIsValid(raw, maxPrompts, maxSerializedBytes)) return raw;
  notice?.(`scheduler: invalid prompt state file ${promptsPath()}`);
  return emptyState();
}

function normalizeName(name: string): string {
  return name.trim();
}

function normalizeContent(content: string): string {
  return content.replace(/\r\n?/gu, "\n");
}

function assertPromptText(name: string, content: string): void {
  if (name.trim() === "") throw new Error("scheduler: prompt name cannot be empty");
  if (name.includes("\n") || name.includes("\r")) {
    throw new Error("scheduler: prompt name cannot contain line breaks");
  }
  if (!promptNameIsSafe(name)) {
    throw new Error("scheduler: prompt name cannot contain terminal control characters");
  }
  if (name.length > MAX_PROMPT_NAME_CHARS) {
    throw new Error(`scheduler: prompt name exceeds ${MAX_PROMPT_NAME_CHARS} characters`);
  }
  if (content.trim() === "") throw new Error("scheduler: prompt content cannot be empty");
  if (content.length > MAX_PROMPT_CONTENT_CHARS) {
    throw new Error(`scheduler: prompt content exceeds ${MAX_PROMPT_CONTENT_CHARS} characters`);
  }
}

function encodeState(state: PromptState): JsonObject {
  return { version: state.version, prompts: state.prompts };
}

function sortPrompts(prompts: readonly SavedPrompt[]): SavedPrompt[] {
  return [...prompts].toSorted((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
}

/** JSON-backed prompt store with deterministic seams for tests. */
export class PromptStore {
  private readonly io: PromptStoreIO;
  private readonly now: () => number;
  private readonly id: () => string;
  private readonly maxPrompts: number;
  private readonly maxSerializedBytes: number;

  constructor(options: PromptStoreOptions = {}) {
    this.io = options.io ?? liveIO();
    this.now = options.now ?? Date.now;
    this.id = options.id ?? randomUUID;
    this.maxPrompts = resolveLimit(options.maxPrompts, MAX_PROMPTS, "prompt count");
    this.maxSerializedBytes = resolveLimit(
      options.maxSerializedBytes,
      MAX_PROMPT_STATE_BYTES,
      "prompt state size",
    );
  }

  list(notice?: PromptNotice): SavedPrompt[] {
    try {
      return sortPrompts(
        decodeState(this.io.read(), this.maxPrompts, this.maxSerializedBytes, notice).prompts,
      );
    } catch (error) {
      notice?.(errorText(error));
      return [];
    }
  }

  find(query: string, notice?: PromptNotice): SavedPrompt | undefined {
    const normalized = query.trim();
    if (normalized === "") return undefined;
    const prompts = this.list(notice);
    return (
      prompts.find((prompt) => prompt.id === normalized) ??
      prompts.find((prompt) => prompt.name.toLowerCase() === normalized.toLowerCase())
    );
  }

  upsert(nameInput: string, contentInput: string, notice?: PromptNotice): UpsertPromptResult {
    const name = normalizeName(nameInput);
    const content = normalizeContent(contentInput);
    assertPromptText(name, content);
    let id: string | undefined;
    let replaced = false;
    const next = this.mutate((state) => {
      const existing = state.prompts.find(
        (prompt) => prompt.name.toLowerCase() === name.toLowerCase(),
      );
      const now = this.now();
      if (existing !== undefined) {
        id = existing.id;
        replaced = true;
        return {
          version: PROMPT_STATE_VERSION,
          prompts: state.prompts.map((prompt) =>
            prompt.id === existing.id ? { ...prompt, content, updatedAt: now } : prompt,
          ),
        };
      }
      id = this.id();
      if (id.trim() === "") throw new Error("scheduler: generated prompt id is empty");
      const prompt: SavedPrompt = {
        id,
        name,
        content,
        createdAt: now,
        updatedAt: now,
      };
      return { version: PROMPT_STATE_VERSION, prompts: [prompt, ...state.prompts] };
    }, notice);
    const prompt = next.prompts.find((candidate) => candidate.id === id);
    if (prompt === undefined) throw new Error("scheduler: saved prompt disappeared during update");
    return { prompt, replaced };
  }

  updateContent(id: string, contentInput: string, notice?: PromptNotice): SavedPrompt | undefined {
    const content = normalizeContent(contentInput);
    if (content.trim() === "") throw new Error("scheduler: prompt content cannot be empty");
    if (content.length > MAX_PROMPT_CONTENT_CHARS) {
      throw new Error(`scheduler: prompt content exceeds ${MAX_PROMPT_CONTENT_CHARS} characters`);
    }
    const next = this.mutate(
      (state) => ({
        version: PROMPT_STATE_VERSION,
        prompts: state.prompts.map((prompt) =>
          prompt.id === id ? { ...prompt, content, updatedAt: this.now() } : prompt,
        ),
      }),
      notice,
    );
    return next.prompts.find((prompt) => prompt.id === id);
  }

  remove(id: string, notice?: PromptNotice): boolean {
    let removed = false;
    this.mutate((state) => {
      const prompts = state.prompts.filter((prompt) => prompt.id !== id);
      removed = prompts.length !== state.prompts.length;
      return { version: PROMPT_STATE_VERSION, prompts };
    }, notice);
    return removed;
  }

  private mutate(
    transform: (state: PromptState) => PromptState,
    notice?: PromptNotice,
  ): PromptState {
    try {
      const raw = this.io.update((current) => {
        const next = transform(
          decodeState(current, this.maxPrompts, this.maxSerializedBytes, notice),
        );
        this.assertStateLimits(next);
        return encodeState(next);
      });
      return decodeState(raw, this.maxPrompts, this.maxSerializedBytes, notice);
    } catch (error) {
      notice?.(errorText(error));
      throw error;
    }
  }

  private assertStateLimits(state: PromptState): void {
    if (state.prompts.length > this.maxPrompts) {
      throw new Error(`scheduler: saved prompt count exceeds ${this.maxPrompts}`);
    }
    if (serializedBytes(state) > this.maxSerializedBytes) {
      throw new Error(`scheduler: saved prompt state exceeds ${this.maxSerializedBytes} bytes`);
    }
  }
}

function resolveLimit(value: number | undefined, maximum: number, label: string): number {
  const resolved = value ?? maximum;
  if (!Number.isSafeInteger(resolved) || resolved < 1 || resolved > maximum) {
    throw new Error(`scheduler: ${label} limit must be between 1 and ${maximum}`);
  }
  return resolved;
}

const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 18,
  maxPrimaryColumnWidth: 48,
};
const MAX_LABEL_CHARS = 60;

export type PromptBoardAction =
  | { readonly kind: "use"; readonly id: string }
  | { readonly kind: "edit"; readonly id: string }
  | { readonly kind: "delete"; readonly id: string }
  | { readonly kind: "add" };

const ACTION_ADD = "\u0000add";
const ACTION_EDIT = "\u0000edit";
const ACTION_DELETE = "\u0000delete";
const ACTION_CLOSE = "\u0000close";

function collapse(text: string): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > MAX_LABEL_CHARS ? `${flat.slice(0, MAX_LABEL_CHARS - 1)}…` : flat;
}

export function buildPromptRows(prompts: readonly SavedPrompt[]): SelectItem[] {
  return prompts.map((prompt) => ({
    value: prompt.id,
    label: collapse(prompt.name),
    description: `${prompt.content.length} chars`,
  }));
}

function prefixedPointerContext(context: RenderContext, prefix: string): RenderContext {
  return {
    publish: (region): void => context.publish({ ...region, id: `${prefix}-${region.id}` }),
    offset: (rows, columns = 0): RenderContext =>
      prefixedPointerContext(context.offset(rows, columns), prefix),
  };
}

function pointerContext(
  context: RenderContext | undefined,
  prefix: string,
): RenderContext | undefined {
  if (context === undefined) return undefined;
  return prefixedPointerContext(context, prefix);
}

export function createPromptBoard(
  prompts: readonly SavedPrompt[],
  listTheme: SelectListTheme,
  done: (action: PromptBoardAction | undefined) => void,
  framed = false,
): Component {
  let selectedPromptId = prompts[0]?.id;
  const list = new SelectList(buildPromptRows(prompts), BOARD_MAX_VISIBLE, listTheme, BOARD_LAYOUT);
  const actions = new SelectList(
    [
      { value: ACTION_ADD, label: "add prompt", description: "a" },
      {
        value: ACTION_EDIT,
        label: "edit selected",
        description: "e",
        disabled: selectedPromptId === undefined,
      },
      {
        value: ACTION_DELETE,
        label: "delete selected",
        description: "d",
        disabled: selectedPromptId === undefined,
      },
      { value: ACTION_CLOSE, label: "close board", description: "q/esc" },
    ],
    4,
    listTheme,
    BOARD_LAYOUT,
  );
  list.onSelectionChange = (item): void => {
    selectedPromptId = item.value;
  };
  list.onSelect = (item): void => done({ kind: "use", id: item.value });
  list.onCancel = (): void => done(undefined);
  actions.onSelect = (item): void => {
    if (item.value === ACTION_ADD) {
      done({ kind: "add" });
      return;
    }
    if (item.value === ACTION_CLOSE) {
      done(undefined);
      return;
    }
    if (selectedPromptId === undefined) return;
    done({
      kind: item.value === ACTION_EDIT ? "edit" : "delete",
      id: selectedPromptId,
    });
  };
  actions.onCancel = (): void => done(undefined);
  const handleInput = (data: string): void => {
    if (data === "q") {
      done(undefined);
      return;
    }
    if (data === "a") {
      done({ kind: "add" });
      return;
    }
    if ((data === "e" || data === "d") && selectedPromptId !== undefined) {
      done({ kind: data === "e" ? "edit" : "delete", id: selectedPromptId });
      return;
    }
    list.handleInput(data);
  };
  const inputLayer: TuiInputLayer = {
    pointerPolicy: list.inputLayer.pointerPolicy,
    handleInput: (event): void => {
      if (event.type === "key") handleInput(event.data);
      else list.inputLayer.handleInput(event);
    },
  };
  return {
    cancelClaim: list.cancelClaim,
    inputLayer,
    render(width: number, context?: RenderContext): string[] {
      const promptLines =
        prompts.length === 0
          ? [width <= 20 ? "scheduler: empty" : "scheduler: no saved prompts - press a to add one"]
          : list.render(width, pointerContext(context, "prompt"));
      const actionContext = pointerContext(context?.offset(promptLines.length), "action");
      const lines = [...promptLines, ...actions.render(width, actionContext)];
      if (!framed) lines.push(BOARD_HINT);
      return clampLines(lines, width);
    },
    handleInput,
    invalidate(): void {
      list.invalidate();
      actions.invalidate();
    },
  };
}

type PromptUi = ExtensionCommandContext["ui"];

function storeNotice(ui: PromptUi): { readonly report: PromptNotice; wasReported: () => boolean } {
  let reported = false;
  return {
    report: (message) => {
      reported = true;
      ui.notify(message, "warning");
    },
    wasReported: () => reported,
  };
}

function listText(prompts: readonly SavedPrompt[]): string {
  if (prompts.length === 0) return "scheduler: no saved prompts - use /prompt add <name>";
  return prompts
    .map((prompt) => `scheduler: ${prompt.name} (${prompt.content.length} chars)`)
    .join("\n");
}

async function addPrompt(
  store: PromptStore,
  ctx: ExtensionCommandContext,
  nameHint?: string,
): Promise<void> {
  let name = nameHint?.trim();
  if (name === undefined || name === "") {
    const entered = await ctx.ui.input("scheduler: prompt name", "name");
    name = entered?.trim();
    if (name === undefined || name === "") {
      ctx.ui.notify("scheduler: prompt add cancelled", "info");
      return;
    }
  }
  const content = await ctx.ui.editor(`scheduler: edit ${name}`, "");
  if (content === undefined) {
    ctx.ui.notify("scheduler: prompt add cancelled", "info");
    return;
  }
  const existing = store.find(name);
  if (existing !== undefined) {
    const overwrite = await ctx.ui.confirm(
      "scheduler: overwrite prompt",
      `scheduler: replace the saved content for ${existing.name}`,
    );
    if (!overwrite) {
      ctx.ui.notify("scheduler: prompt add cancelled", "info");
      return;
    }
  }
  const notices = storeNotice(ctx.ui);
  try {
    const result = store.upsert(name, content, notices.report);
    ctx.ui.notify(
      result.replaced
        ? `scheduler: prompt updated ${result.prompt.name}`
        : `scheduler: prompt saved ${result.prompt.name}`,
      "info",
    );
  } catch (error) {
    if (!notices.wasReported())
      ctx.ui.notify(error instanceof Error ? error.message : String(error), "warning");
  }
}

function usePrompt(ctx: ExtensionCommandContext, prompt: SavedPrompt): void {
  if (!ctx.hasUI) {
    ctx.ui.notify(`scheduler: prompt ${prompt.name}\n${prompt.content}`, "info");
    return;
  }
  ctx.ui.pasteToEditor(prompt.content);
  ctx.ui.notify(`scheduler: pasted prompt ${prompt.name}`, "info");
}

async function editPrompt(
  store: PromptStore,
  ctx: ExtensionCommandContext,
  prompt: SavedPrompt,
): Promise<void> {
  const content = await ctx.ui.editor(`scheduler: edit ${prompt.name}`, prompt.content);
  if (content === undefined) return;
  const notices = storeNotice(ctx.ui);
  try {
    const updated = store.updateContent(prompt.id, content, notices.report);
    if (updated === undefined) {
      ctx.ui.notify(`scheduler: no prompt named ${prompt.name}`, "warning");
      return;
    }
    ctx.ui.notify(`scheduler: prompt updated ${updated.name}`, "info");
  } catch (error) {
    if (!notices.wasReported())
      ctx.ui.notify(error instanceof Error ? error.message : String(error), "warning");
  }
}

async function deletePrompt(
  store: PromptStore,
  ctx: ExtensionCommandContext,
  prompt: SavedPrompt,
): Promise<void> {
  const confirmed = await ctx.ui.confirm(
    "scheduler: delete prompt",
    `scheduler: delete ${prompt.name}`,
  );
  if (!confirmed) return;
  const notices = storeNotice(ctx.ui);
  try {
    const removed = store.remove(prompt.id, notices.report);
    ctx.ui.notify(
      removed
        ? `scheduler: prompt deleted ${prompt.name}`
        : `scheduler: no prompt named ${prompt.name}`,
      removed ? "info" : "warning",
    );
  } catch (error) {
    if (!notices.wasReported())
      ctx.ui.notify(error instanceof Error ? error.message : String(error), "warning");
  }
}

async function openPromptBoard(store: PromptStore, ctx: ExtensionCommandContext): Promise<void> {
  for (;;) {
    const prompts = store.list((message) => ctx.ui.notify(message, "warning"));
    const action = await mountBoard<PromptBoardAction | undefined>(
      ctx,
      (done) => createPromptBoard(prompts, getSelectListTheme(), done, true),
      {
        height: "centered",
        title: "prompts",
        legend: () => [BOARD_HINT],
        cancelValue: (): undefined => undefined,
      },
    );
    if (action === undefined) return;
    if (action.kind === "add") {
      await addPrompt(store, ctx);
      continue;
    }
    const prompt = store.find(action.id, (message) => ctx.ui.notify(message, "warning"));
    if (prompt === undefined) {
      ctx.ui.notify("scheduler: selected prompt is no longer available", "warning");
      continue;
    }
    if (action.kind === "use") {
      usePrompt(ctx, prompt);
      return;
    }
    if (action.kind === "edit") {
      await editPrompt(store, ctx, prompt);
      continue;
    }
    await deletePrompt(store, ctx, prompt);
  }
}

function usage(ui: PromptUi): void {
  ui.notify("scheduler: usage /prompt | /prompt add [name] | /prompt use <name>", "warning");
}

export function registerPrompt(api: ExtensionAPI, store: PromptStore = new PromptStore()): void {
  api.registerCommand("prompt", {
    description: "Manage reusable prompts: /prompt opens the board",
    getArgumentCompletions: (prefix) => {
      const options = [
        { value: "add", label: "add a reusable prompt" },
        { value: "use", label: "paste a saved prompt" },
        { value: "delete", label: "delete a saved prompt" },
      ];
      const filtered = options.filter((option) => option.value.startsWith(prefix));
      return filtered.length > 0 ? filtered : null;
    },
    handler: async (args, ctx): Promise<void> => {
      const parts = args.trim().split(/\s+/u).filter(Boolean);
      const verb = parts[0]?.toLowerCase() ?? "";
      if (verb === "") {
        if (ctx.mode === "tui" && ctx.hasUI) {
          await openPromptBoard(store, ctx);
          return;
        }
        ctx.ui.notify(listText(store.list((message) => ctx.ui.notify(message, "warning"))), "info");
        return;
      }
      if (verb === "add") {
        if (ctx.mode !== "tui" || !ctx.hasUI) {
          ctx.ui.notify("scheduler: interactive input required for prompt add", "warning");
          return;
        }
        await addPrompt(store, ctx, parts.slice(1).join(" ") || undefined);
        return;
      }
      if (verb === "use" || verb === "delete") {
        const query = parts.slice(1).join(" ").trim();
        if (query === "") {
          usage(ctx.ui);
          return;
        }
        const prompt = store.find(query, (message) => ctx.ui.notify(message, "warning"));
        if (prompt === undefined) {
          ctx.ui.notify(`scheduler: no prompt named ${query}`, "warning");
          return;
        }
        if (verb === "use") {
          usePrompt(ctx, prompt);
          return;
        }
        await deletePrompt(store, ctx, prompt);
        return;
      }
      usage(ctx.ui);
    },
  });
}
