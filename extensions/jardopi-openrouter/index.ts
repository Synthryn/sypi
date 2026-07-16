/**
 * jardopi-openrouter — per-model OpenRouter provider pinning.
 *
 * OpenRouter chooses an upstream provider per request by default. This extension
 * lets you PIN a specific upstream for a given model — e.g. route
 * `deepseek/deepseek-v3` to `deepinfra` and `deepseek/deepseek-v4` to `deepseek`.
 * A pin is keyed by model id and affects only that model; with no pins the
 * extension is a pure no-op and OpenRouter routes as usual.
 *
 * How: a `before_provider_request` hook injects OpenRouter's
 * `provider: { only: [<slug>], allow_fallbacks: false }` into the request payload
 * when `payload.model` matches a pinned model id. Matching on `payload.model`
 * (an OpenRouter slug like "vendor/model") is the safety gate — Anthropic/xAI
 * model ids never collide with a pinned OpenRouter slug, so a non-OpenRouter
 * request is never touched (injecting `provider` there could break it).
 *
 * `/provider` manages the pins: pick a model, then a provider (the live list is
 * fetched from OpenRouter's public providers endpoint, cached locally). L3 —
 * state lives under `~/.pi/agent/jardopi/openrouter/`. L2 — no tool, one command.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { getSelectListTheme } from "@earendil-works/pi-coding-agent";
import type {
  Component,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@earendil-works/pi-tui";
import { decodeKittyPrintable, getKeybindings, SelectList } from "@earendil-works/pi-tui";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { agentDir, boardWithSeparator, stateDir } from "../../core/index.ts";

// ── routing store (model id → OpenRouter provider slug) ─────────────────────

const RoutingFileSchema = Type.Object({
  routing: Type.Record(Type.String(), Type.String()),
});
export type RoutingFile = Static<typeof RoutingFileSchema>;

/** Routing file path: `~/.pi/agent/jardopi/openrouter/routing.json` (L3-scoped). */
export function routingPath(): string {
  return join(stateDir("openrouter"), "routing.json");
}

let cache: Record<string, string> | undefined;

/** Test-only: drop the in-memory cache so a fresh `PI_CODING_AGENT_DIR` is read. */
export function resetRoutingCache(): void {
  cache = undefined;
}

/** Load the pins (model id → provider slug); missing/malformed → `{}`. Cached. */
export function loadRouting(): Record<string, string> {
  if (cache !== undefined) return cache;
  try {
    const parsed: unknown = JSON.parse(readFileSync(routingPath(), "utf8"));
    if (Check(RoutingFileSchema, parsed)) {
      cache = parsed.routing;
      return cache;
    }
  } catch {
    // missing or malformed file → no pins
  }
  cache = {};
  return cache;
}

/** Overwrite the pins file and refresh the cache. */
export function saveRouting(routing: Record<string, string>): void {
  writeFileSync(routingPath(), `${JSON.stringify({ routing }, null, 2)}\n`);
  cache = routing;
}

/** Set (or, with a blank slug, clear) the pin for one model id. */
export function setRoute(modelId: string, providerSlug: string | undefined): void {
  const routing = { ...loadRouting() };
  if (providerSlug === undefined || providerSlug === "") {
    delete routing[modelId];
  } else {
    routing[modelId] = providerSlug;
  }
  saveRouting(routing);
}

// ── payload injection ───────────────────────────────────────────────────────

/**
 * Return a payload with `provider.only` set to the pinned slug when the
 * payload's model is pinned; otherwise return the payload unchanged (identity,
 * so the caller can skip the write). Never mutates the input.
 */
export function applyRouting(payload: unknown, routing: Record<string, string>): unknown {
  if (typeof payload !== "object" || payload === null) return payload;
  const model = (payload as { model?: unknown }).model;
  if (typeof model !== "string") return payload;
  const pin = routing[model];
  if (pin === undefined || pin === "") return payload;
  return {
    ...(payload as Record<string, unknown>),
    provider: { only: [pin], allow_fallbacks: false },
  };
}

// ── OpenRouter providers list (for the picker) ──────────────────────────────

const PROVIDERS_URL = "https://openrouter.ai/api/v1/providers";

/** Cached providers file: `~/.pi/agent/jardopi/openrouter/providers.json` (L3-scoped). */
function providersCachePath(): string {
  return join(stateDir("openrouter"), "providers.json");
}

const ProvidersCacheSchema = Type.Object({ providers: Type.Array(Type.String()) });

/** Extract sorted, unique provider slugs from the OpenRouter providers response. */
export function parseProviders(json: unknown): string[] {
  if (typeof json !== "object" || json === null) return [];
  const data = (json as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];
  const slugs = new Set<string>();
  for (const entry of data) {
    if (typeof entry !== "object" || entry === null) continue;
    const slug = (entry as { slug?: unknown }).slug;
    const name = (entry as { name?: unknown }).name;
    const id =
      typeof slug === "string" && slug !== "" ? slug : typeof name === "string" ? name : "";
    if (id !== "") slugs.add(id);
  }
  return [...slugs].toSorted();
}

function loadCachedProviders(): string[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(providersCachePath(), "utf8"));
    if (Check(ProvidersCacheSchema, parsed)) return parsed.providers;
  } catch {
    // no cache yet
  }
  return [];
}

/** Fetch the live providers list (best effort), falling back to the local cache. */
async function fetchProviders(): Promise<string[]> {
  try {
    const key = process.env["OPENROUTER_API_KEY"];
    const init =
      key !== undefined && key !== "" ? { headers: { Authorization: `Bearer ${key}` } } : {};
    const res = await fetch(PROVIDERS_URL, init);
    if (!res.ok) return loadCachedProviders();
    const slugs = parseProviders(await res.json());
    if (slugs.length > 0) {
      writeFileSync(providersCachePath(), `${JSON.stringify({ providers: slugs }, null, 2)}\n`);
      return slugs;
    }
    return loadCachedProviders();
  } catch {
    return loadCachedProviders();
  }
}

// ── legacy state migration (T-149) ──────────────────────────────────────────

/**
 * One-time relocation of pre-T-149 state from `~/.pi/agent/` (the L3 breach)
 * into the jardopi-scoped `~/.pi/agent/jardopi/openrouter/` subtree. Runs on
 * load and is strictly best-effort: a missing legacy file, an already-populated
 * scope, or any IO error is a silent no-op, so load never crashes. The legacy
 * file is removed only once its contents are safely written to the new path.
 */
export function migrateLegacyState(): void {
  const moves: ReadonlyArray<readonly [string, string]> = [
    [join(agentDir(), "openrouter.json"), routingPath()],
    [join(agentDir(), "openrouter-providers.json"), providersCachePath()],
  ];
  for (const [legacy, current] of moves) {
    if (!existsSync(legacy) || existsSync(current)) continue;
    try {
      writeFileSync(current, readFileSync(legacy, "utf8"));
      rmSync(legacy);
    } catch {
      // best-effort: a failed or partial migration must never break load
    }
  }
}

// ── /provider picker ────────────────────────────────────────────────────────

const PICKER_MAX_VISIBLE = 12;
const PICKER_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 16,
  maxPrimaryColumnWidth: 40,
};

/** Structural view of the model registry — just what the picker needs. */
export interface AvailableModels {
  getAvailable(): ReadonlyArray<{ id: string; provider: string }>;
}

/** The OpenRouter model ids currently available (auth already configured). */
export function openrouterModels(registry: AvailableModels): string[] {
  return registry
    .getAvailable()
    .filter((model) => model.provider === "openrouter")
    .map((model) => model.id);
}

/**
 * A printable-character test mirroring pi-tui's `Input`: reject C0/C1 control
 * bytes and DEL; everything else is filter text. Keeps arrow/enter/escape
 * sequences (all control-prefixed) out of the filter string.
 */
function isPrintable(text: string): boolean {
  if (text === "") return false;
  return ![...text].some((ch) => {
    const code = ch.charCodeAt(0);
    return code < 32 || code === 0x7f || (code >= 0x80 && code <= 0x9f);
  });
}

/**
 * Type-to-filter wrapper around a `SelectList` (T-175), mirroring native
 * `/model`: printable keys extend a filter string (SelectList.setFilter is a
 * case-insensitive prefix match on each item's value), backspace trims it, and
 * Esc clears a non-empty filter before a second Esc closes the board. While a
 * filter is active a dim `filter: <text>` line is shown above the list — the
 * SelectList renders none of its own. Every other key (Up/Down/Enter/PageUp…,
 * all control sequences) falls through to the wrapped list unchanged.
 */
export class FilterableList implements Component {
  private filter = "";

  constructor(
    private readonly list: SelectList,
    private readonly requestRender: () => void,
    private readonly styleFilter: (text: string) => string,
  ) {}

  /** Current filter text — a test seam (SelectList keeps its filtered set private). */
  getFilter(): string {
    return this.filter;
  }

  render(width: number): string[] {
    const lines = this.list.render(width);
    if (this.filter === "") return lines;
    return [this.styleFilter(`  filter: ${this.filter}`), ...lines];
  }

  invalidate(): void {
    this.list.invalidate();
  }

  handleInput(data: string): void {
    const kb = getKeybindings();
    // Esc: clear a non-empty filter first; a second Esc (empty filter) closes.
    if (kb.matches(data, "tui.select.cancel")) {
      if (this.filter !== "") {
        this.apply("");
        return;
      }
      this.list.handleInput(data); // onCancel → done(undefined)
      return;
    }
    // Backspace edits the filter (a no-op once empty).
    if (kb.matches(data, "tui.editor.deleteCharBackward")) {
      if (this.filter !== "") this.apply(this.filter.slice(0, -1));
      return;
    }
    // Printable keys extend the filter (Kitty CSI-u decoded first); everything
    // else (navigation, confirm) passes straight through to the wrapped list.
    const char = decodeKittyPrintable(data) ?? data;
    if (isPrintable(char)) {
      this.apply(this.filter + char);
      return;
    }
    this.list.handleInput(data);
  }

  private apply(next: string): void {
    this.filter = next;
    this.list.setFilter(next);
    this.requestRender();
  }
}

/** A one-shot filterable `SelectList` board; `done(undefined)` on Esc (after clearing any filter). */
function createPicker(
  items: SelectItem[],
  activeIndex: number,
  listTheme: SelectListTheme,
  requestRender: () => void,
  styleFilter: (text: string) => string,
  done: (value: string | undefined) => void,
): FilterableList {
  const list = new SelectList(items, PICKER_MAX_VISIBLE, listTheme, PICKER_LAYOUT);
  if (activeIndex >= 0) list.setSelectedIndex(activeIndex);
  list.onSelect = (item): void => {
    done(item.value);
  };
  list.onCancel = (): void => {
    done(undefined);
  };
  return new FilterableList(list, requestRender, styleFilter);
}

const CLEAR_PIN = " clear"; // sentinel value for the "(auto)" row

async function pick(
  ctx: ExtensionCommandContext,
  items: SelectItem[],
  activeIndex: number,
): Promise<string | undefined> {
  // Convention-A board: mounted anchored above the prompt (`overlay: false`),
  // like native `/model`, with one trailing separator row — not a floating overlay.
  // Type-to-filter (T-175) is wired via FilterableList: `tui.requestRender`
  // repaints after each keystroke, and the pi Theme dims the `filter: …` line.
  return ctx.ui.custom<string | undefined>(
    (tui, theme, _keybindings, done) =>
      boardWithSeparator(
        createPicker(
          items,
          activeIndex,
          getSelectListTheme(),
          () => {
            tui.requestRender();
          },
          (text) => theme.fg("dim", text),
          done,
        ),
      ),
    { overlay: false },
  );
}

async function runPicker(ctx: ExtensionCommandContext): Promise<void> {
  const models = openrouterModels(ctx.modelRegistry);
  if (models.length === 0) {
    ctx.ui.notify("no OpenRouter models available — configure OpenRouter auth first", "warning");
    return;
  }
  const routing = loadRouting();
  const modelItems: SelectItem[] = models.map((id) => {
    const pinned = routing[id];
    return {
      value: id,
      label: id,
      description: pinned !== undefined && pinned !== "" ? `→ ${pinned}` : "(auto)",
    };
  });
  const modelId = await pick(ctx, modelItems, 0);
  if (modelId === undefined || modelId === "") return;

  const providers = await fetchProviders();
  if (providers.length === 0) {
    ctx.ui.notify(
      `couldn't fetch OpenRouter providers — set manually: /provider ${modelId} <slug>`,
      "warning",
    );
    return;
  }
  const current = routing[modelId];
  const providerItems: SelectItem[] = [
    { value: CLEAR_PIN, label: "(auto — let OpenRouter route)", description: "clear the pin" },
    ...providers.map((slug) => ({
      value: slug,
      label: slug,
      description: slug === current ? "current" : "",
    })),
  ];
  const activeIndex = current === undefined ? 0 : Math.max(0, providers.indexOf(current) + 1);
  const chosen = await pick(ctx, providerItems, activeIndex);
  if (chosen === undefined) return; // Esc — leave the pin untouched
  const slug = chosen === CLEAR_PIN ? undefined : chosen;
  setRoute(modelId, slug);
  ctx.ui.notify(
    slug !== undefined ? `openrouter: ${modelId} → ${slug}` : `openrouter: ${modelId} → (auto)`,
    "info",
  );
}

export default function (pi: ExtensionAPI): void {
  migrateLegacyState(); // T-149: relocate pre-scope state into ~/.pi/agent/jardopi/openrouter/

  pi.on("session_start", () => {
    cache = undefined; // pick up any external edits to the pins file
  });

  pi.on("before_provider_request", (event) => {
    const routing = loadRouting();
    if (Object.keys(routing).length === 0) return undefined;
    const next = applyRouting(event.payload, routing);
    return next === event.payload ? undefined : next;
  });

  pi.registerCommand("provider", {
    description:
      "Pin an OpenRouter model to an upstream provider: /provider opens a picker, /provider <model> [slug] is a fast-path (blank slug clears)",
    handler: async (args, ctx): Promise<void> => {
      const parts = args
        .trim()
        .split(/\s+/)
        .filter((part) => part !== "");
      if (parts.length === 0) {
        await runPicker(ctx);
        return;
      }
      const modelId = parts[0];
      if (modelId === undefined) return;
      const slug = parts[1];
      setRoute(modelId, slug);
      ctx.ui.notify(
        slug !== undefined ? `openrouter: ${modelId} → ${slug}` : `openrouter: ${modelId} → (auto)`,
        "info",
      );
    },
  });
}
