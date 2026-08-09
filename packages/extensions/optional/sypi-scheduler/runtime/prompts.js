/** sypi-scheduler/prompts — reusable composer text beside scheduled prompts. */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { Type } from "typebox";
import { Check } from "typebox/value";
import {
  extensionStateDir,
  getSelectListTheme,
  mountBoard,
  readAtomicStateObject,
  updateAtomicStateObject,
} from "@synthryn/sypi-coding-agent/extension-api";
import { clampLines, SelectList } from "@synthryn/sypi-tui";
export const PROMPT_STATE_VERSION = 1;
export const MAX_PROMPT_NAME_CHARS = 80;
export const MAX_PROMPT_CONTENT_CHARS = 20_000;
export const BOARD_HINT = "enter use · e edit · d delete · a add · q/esc close";
const PromptSchema = Type.Object({
  id: Type.String({ minLength: 1 }),
  name: Type.String({ minLength: 1, maxLength: MAX_PROMPT_NAME_CHARS }),
  content: Type.String({ minLength: 1, maxLength: MAX_PROMPT_CONTENT_CHARS }),
  createdAt: Type.Number(),
  updatedAt: Type.Number(),
});
const PromptStateSchema = Type.Object({
  version: Type.Literal(PROMPT_STATE_VERSION),
  prompts: Type.Array(PromptSchema),
});
export function promptsPath() {
  return join(extensionStateDir("scheduler"), "prompts.json");
}
function liveIO() {
  return {
    read: () => readAtomicStateObject(promptsPath()),
    update: (mutate) => updateAtomicStateObject(promptsPath(), mutate),
  };
}
function emptyState() {
  return { version: PROMPT_STATE_VERSION, prompts: [] };
}
function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}
function decodeState(raw, notice) {
  if (raw === undefined) return emptyState();
  if (Check(PromptStateSchema, raw)) return raw;
  notice?.(`scheduler: invalid prompt state file ${promptsPath()}`);
  return emptyState();
}
function normalizeName(name) {
  return name.trim();
}
function normalizeContent(content) {
  return content.replace(/\r\n?/gu, "\n").trim();
}
function assertPromptText(name, content) {
  if (name === "") throw new Error("scheduler: prompt name cannot be empty");
  if (name.includes("\n") || name.includes("\r")) {
    throw new Error("scheduler: prompt name cannot contain line breaks");
  }
  if (name.length > MAX_PROMPT_NAME_CHARS) {
    throw new Error(`scheduler: prompt name exceeds ${MAX_PROMPT_NAME_CHARS} characters`);
  }
  if (content === "") throw new Error("scheduler: prompt content cannot be empty");
  if (content.length > MAX_PROMPT_CONTENT_CHARS) {
    throw new Error(`scheduler: prompt content exceeds ${MAX_PROMPT_CONTENT_CHARS} characters`);
  }
}
function encodeState(state) {
  return { version: state.version, prompts: state.prompts };
}
function sortPrompts(prompts) {
  return [...prompts].toSorted((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
}
/** JSON-backed prompt store with deterministic seams for tests. */
export class PromptStore {
  io;
  now;
  id;
  constructor(options = {}) {
    this.io = options.io ?? liveIO();
    this.now = options.now ?? Date.now;
    this.id = options.id ?? randomUUID;
  }
  list(notice) {
    try {
      return sortPrompts(decodeState(this.io.read(), notice).prompts);
    } catch (error) {
      notice?.(errorText(error));
      return [];
    }
  }
  find(query, notice) {
    const normalized = query.trim();
    if (normalized === "") return undefined;
    const prompts = this.list(notice);
    return (
      prompts.find((prompt) => prompt.id === normalized) ??
      prompts.find((prompt) => prompt.name.toLowerCase() === normalized.toLowerCase())
    );
  }
  upsert(nameInput, contentInput, notice) {
    const name = normalizeName(nameInput);
    const content = normalizeContent(contentInput);
    assertPromptText(name, content);
    let id;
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
      const prompt = {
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
  updateContent(id, contentInput, notice) {
    const content = normalizeContent(contentInput);
    if (content === "") throw new Error("scheduler: prompt content cannot be empty");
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
  remove(id, notice) {
    let removed = false;
    this.mutate((state) => {
      const prompts = state.prompts.filter((prompt) => prompt.id !== id);
      removed = prompts.length !== state.prompts.length;
      return { version: PROMPT_STATE_VERSION, prompts };
    }, notice);
    return removed;
  }
  mutate(transform, notice) {
    try {
      const raw = this.io.update((current) => encodeState(transform(decodeState(current, notice))));
      return decodeState(raw, notice);
    } catch (error) {
      notice?.(errorText(error));
      throw error;
    }
  }
}
const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT = {
  minPrimaryColumnWidth: 18,
  maxPrimaryColumnWidth: 48,
};
const MAX_LABEL_CHARS = 60;
function collapse(text) {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > MAX_LABEL_CHARS ? `${flat.slice(0, MAX_LABEL_CHARS - 1)}…` : flat;
}
export function buildPromptRows(prompts) {
  return prompts.map((prompt) => ({
    value: prompt.id,
    label: collapse(prompt.name),
    description: `${prompt.content.length} chars`,
  }));
}
export function createPromptBoard(prompts, listTheme, done, framed = false) {
  const list = new SelectList(buildPromptRows(prompts), BOARD_MAX_VISIBLE, listTheme, BOARD_LAYOUT);
  list.onSelect = (item) => done({ kind: "use", id: item.value });
  list.onCancel = () => done(undefined);
  return {
    render(width) {
      if (prompts.length === 0) {
        const empty = "scheduler: no saved prompts — press a to add one";
        return clampLines(framed ? [empty] : [empty, BOARD_HINT], width);
      }
      const lines = framed ? [...list.render(width)] : [...list.render(width), BOARD_HINT];
      return clampLines(lines, width);
    },
    handleInput(data) {
      if (data === "q") {
        done(undefined);
        return;
      }
      if (data === "a") {
        done({ kind: "add" });
        return;
      }
      if (data === "e" || data === "d") {
        const selected = list.getSelectedItem();
        if (selected !== null) done({ kind: data === "e" ? "edit" : "delete", id: selected.value });
        return;
      }
      list.handleInput(data);
    },
    invalidate() {
      list.invalidate();
    },
  };
}
function storeNotice(ui) {
  let reported = false;
  return {
    report: (message) => {
      reported = true;
      ui.notify(message, "warning");
    },
    wasReported: () => reported,
  };
}
function listText(prompts) {
  if (prompts.length === 0) return "scheduler: no saved prompts — use /prompt add <name>";
  return prompts
    .map((prompt) => `scheduler: ${prompt.name} (${prompt.content.length} chars)`)
    .join("\n");
}
async function addPrompt(store, ctx, nameHint) {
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
function pastePrompt(ctx, prompt) {
  ctx.ui.pasteToEditor(prompt.content);
  ctx.ui.notify(`scheduler: pasted prompt ${prompt.name}`, "info");
}
async function editPrompt(store, ctx, prompt) {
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
async function deletePrompt(store, ctx, prompt) {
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
async function openPromptBoard(store, ctx) {
  for (;;) {
    const prompts = store.list((message) => ctx.ui.notify(message, "warning"));
    const action = await mountBoard(
      ctx,
      (done) => createPromptBoard(prompts, getSelectListTheme(), done, true),
      {
        height: "centered",
        title: "prompts",
        legend: () => [BOARD_HINT],
        cancelValue: () => undefined,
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
      pastePrompt(ctx, prompt);
      return;
    }
    if (action.kind === "edit") {
      await editPrompt(store, ctx, prompt);
      continue;
    }
    await deletePrompt(store, ctx, prompt);
  }
}
function usage(ui) {
  ui.notify("scheduler: usage /prompt | /prompt add [name] | /prompt use <name>", "warning");
}
export function registerPrompt(api, store = new PromptStore()) {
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
    handler: async (args, ctx) => {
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
          pastePrompt(ctx, prompt);
          return;
        }
        await deletePrompt(store, ctx, prompt);
        return;
      }
      usage(ctx.ui);
    },
  });
}
