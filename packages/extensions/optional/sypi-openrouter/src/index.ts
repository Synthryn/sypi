/**
 * sypi-openrouter: per-model OpenRouter provider pinning.
 *
 * OpenRouter chooses an upstream provider per request by default. This extension
 * Pins a specific upstream for a model, such as routing
 * `deepseek/deepseek-v3` to `deepinfra` and `deepseek/deepseek-v4` to `deepseek`.
 * A pin is keyed by model id and affects only that model; with no pins the
 * extension is a pure no-op and OpenRouter routes as usual.
 *
 * How: a `before_provider_request` hook injects OpenRouter's
 * `provider: { only: [<slug>], allow_fallbacks: false }` into the request payload
 * when `payload.model` matches a pinned model id. Matching on `payload.model`
 * (an OpenRouter slug like "vendor/model") is the safety gate. Anthropic and xAI
 * model IDs do not collide with a pinned OpenRouter slug, so non-OpenRouter
 * requests are not changed. Injecting `provider` there could break the request.
 *
 * `/provider` manages the pins: pick a model, then a provider (the live list is
 * fetched from OpenRouter's public providers endpoint, cached locally). No
 * tool, one command.
 *
 * Storage: pins use one config surface, `profile.openrouter.pins`, in
 * the active profile. The read is profile-only via `readExtConfig`. There is no
 * env override for pins (a model→provider map has no natural single-var form);
 * the only env-sourced value is `OPENROUTER_API_KEY`, a secret read from the
 * environment and NEVER from the profile.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  extensionStateDir,
  getSelectListTheme,
  type ExtensionAPI,
  type ExtensionCommandContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  type Component,
  type RenderContext,
  type SelectItem,
  type SelectListLayoutOptions,
  type SelectListTheme,
  decodeKittyPrintable,
  getKeybindings,
  SelectList,
} from "@synthryn/sypi-tui";

import { Type } from "typebox";
import { Check } from "typebox/value";

// ── pins store (model id → OpenRouter provider slug) ────────────────────────
//
// The active profile's `openrouter.pins` block is the only source of truth.
// A present key wins even when empty, so clearing the last pin stays cleared.

export interface OpenRouterConfig {
  /** model id → OpenRouter provider slug. */
  pins: Record<string, string>;
}

/** Fired once per session when a present-but-malformed value is rejected. */
export type BadKeyWarner = (message: string, key: string) => void;

/** A `{ model: providerSlug }` map — every value a provider-slug string. */
const PinsSchema = Type.Record(Type.String(), Type.String());

const warnedBadPins = new Set<string>();

/** Decode the host-projected `openrouter.pins` block without reading profile files. */
export function loadPins(
  block: Readonly<Record<string, unknown>> | undefined,
  onBadKey?: BadKeyWarner,
): Record<string, string> {
  const raw = block?.["pins"];
  if (raw === undefined) return {};
  if (Check(PinsSchema, raw)) return { ...raw };
  if (!warnedBadPins.has("pins")) {
    warnedBadPins.add("pins");
    onBadKey?.("openrouter: invalid openrouter.pins; using no pins", "pins");
  }
  return {};
}

/** Reset process-scoped malformed-value warnings for deterministic tests. */
export function resetPinWarnings(): void {
  warnedBadPins.clear();
}

/** Set (or, with a blank slug, clear) one pin through the host-owned profile updater. */
export function setPin(
  ctx: Pick<ExtensionCommandContext, "readScopedSettings" | "updateScopedSettings">,
  modelId: string,
  providerSlug: string | undefined,
  onBadKey?: BadKeyWarner,
): void {
  const pins = { ...loadPins(ctx.readScopedSettings("openrouter"), onBadKey) };
  if (providerSlug === undefined || providerSlug === "") {
    Reflect.deleteProperty(pins, modelId);
  } else {
    pins[modelId] = providerSlug;
  }
  ctx.updateScopedSettings("openrouter", (current) => ({ ...current, pins }));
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

/** Cached providers file under product state. */
function providersCachePath(): string {
  return join(extensionStateDir("openrouter"), "providers.json");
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

export function loadCachedProviders(): string[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(providersCachePath(), "utf8"));
    if (Check(ProvidersCacheSchema, parsed)) return parsed.providers;
  } catch {
    // no cache yet
  }
  return [];
}

export interface ProviderRefreshResult {
  readonly providers: readonly string[];
  readonly error?: string;
}

/** Refresh only on an explicit route action, retaining cached choices on failure. */
export async function refreshProviders(signal?: AbortSignal): Promise<ProviderRefreshResult> {
  const cached = loadCachedProviders();
  try {
    const key = process.env["OPENROUTER_API_KEY"];
    const init =
      key !== undefined && key !== "" ? { headers: { Authorization: `Bearer ${key}` } } : {};
    const res = await fetch(PROVIDERS_URL, {
      ...init,
      ...(signal === undefined ? {} : { signal }),
    });
    if (!res.ok) return { providers: cached, error: `provider catalog returned ${res.status}` };
    const slugs = parseProviders(await res.json());
    if (slugs.length > 0) {
      writeFileSync(providersCachePath(), `${JSON.stringify({ providers: slugs }, null, 2)}\n`);
      return { providers: slugs };
    }
    return { providers: cached, error: "provider catalog returned no choices" };
  } catch (error) {
    if (signal?.aborted) return { providers: cached, error: "provider refresh cancelled" };
    return { providers: cached, error: error instanceof Error ? error.message : String(error) };
  }
}

// ── /provider picker ────────────────────────────────────────────────────────

const PICKER_MAX_VISIBLE = 12;
const PICKER_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 16,
  maxPrimaryColumnWidth: 40,
};

/** Structural view of the model registry. */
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
 * A printable-character test matching the native input behavior: reject C0/C1 control
 * bytes and DEL; everything else is filter text. Keeps arrow/enter/escape
 * sequences (all control-prefixed) out of the filter string.
 */
function isPrintable(text: string): boolean {
  if (text === "") return false;
  return !Array.from(text).some((ch) => {
    const code = ch.charCodeAt(0);
    return code < 32 || code === 0x7f || (code >= 0x80 && code <= 0x9f);
  });
}

/**
 * Type-to-filter wrapper around a `SelectList`, mirroring native `/model`.
 * Esc clears a non-empty filter before a second Esc closes the board.
 */
export class FilterableList implements Component {
  readonly pointerPolicy = "full" as const;
  private filter = "";
  private readonly list: SelectList;
  private readonly requestRender: () => void;
  private readonly styleFilter: (text: string) => string;

  constructor(list: SelectList, requestRender: () => void, styleFilter: (text: string) => string) {
    this.list = list;
    this.requestRender = requestRender;
    this.styleFilter = styleFilter;
  }

  /** Current filter text — a test seam (SelectList keeps its filtered set private). */
  getFilter(): string {
    return this.filter;
  }

  render(width: number, context?: RenderContext): string[] {
    const lines = this.list.render(width, this.filter === "" ? context : context?.offset(1));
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

const CLEAR_PIN = "\u0000clear"; // sentinel value for the "automatic" row
const REFRESH_PROVIDERS = "\u0000refresh";
const EMPTY_MODELS = "\u0000empty";

/** Key legend for both picker steps — the frame draws it on its bottom rule. */
const PICKER_HINT = "type filter · ↑↓/wheel move · enter/click pick · esc close";

async function pick(
  ctx: ExtensionCommandContext,
  items: SelectItem[],
  activeIndex: number,
  title: string,
): Promise<string | undefined> {
  const dialog = async (): Promise<string | undefined> => {
    const label = await ctx.ui.select(
      title,
      items.map((item) => item.label),
    );
    return items.find((item) => item.label === label)?.value;
  };
  if (typeof ctx.ui.runBoard !== "function") return dialog();
  const result = await ctx.ui.runBoard<string | undefined>({
    factory: (tui, _theme, _keybindings, done) =>
      createPicker(
        items,
        activeIndex,
        getSelectListTheme(),
        () => tui.requestRender(),
        (text) => ctx.ui.theme.fg("dim", text),
        done,
      ),
    frame: {
      title,
      legend: () => [PICKER_HINT],
      cancelValue: (): undefined => undefined,
    },
    dialog,
    headless: (): undefined => undefined,
  });
  return result.value;
}

async function runPicker(ctx: ExtensionCommandContext): Promise<void> {
  const warn: BadKeyWarner = (message) => {
    ctx.ui.notify(message, "warning");
  };
  const models = openrouterModels(ctx.modelRegistry);
  const pins = loadPins(ctx.readScopedSettings("openrouter"), warn);
  const modelItems: SelectItem[] =
    models.length === 0
      ? [
          {
            value: EMPTY_MODELS,
            label: "no OpenRouter models available",
            description: "configure OpenRouter auth, then refresh models",
          },
        ]
      : models.map((id) => {
          const pinned = pins[id];
          return {
            value: id,
            label: id,
            description: pinned !== undefined && pinned !== "" ? `→ ${pinned}` : "automatic",
          };
        });
  const modelId = await pick(ctx, modelItems, 0, "settings: provider routing");
  if (modelId === undefined || modelId === "" || modelId === EMPTY_MODELS) return;

  let providers = loadCachedProviders();
  let refreshError: string | undefined;
  while (true) {
    const current = pins[modelId];
    const providerItems: SelectItem[] = [
      { value: CLEAR_PIN, label: "automatic", description: "clear this model pin" },
      {
        value: REFRESH_PROVIDERS,
        label: "refresh providers",
        description: "check the upstream catalog",
      },
      ...providers.map((slug) => ({
        value: slug,
        label: slug,
        description: slug === current ? "current pin" : "cached choice",
      })),
    ];
    const activeIndex = current === undefined ? 0 : Math.max(0, providers.indexOf(current) + 2);
    const title =
      refreshError === undefined
        ? `provider routing: ${modelId}`
        : `provider routing: ${modelId} (${refreshError})`;
    const chosen = await pick(ctx, providerItems, activeIndex, title);
    if (chosen === undefined) return;
    if (chosen === REFRESH_PROVIDERS) {
      const refreshed = await refreshProviders(ctx.signal);
      providers = [...refreshed.providers];
      refreshError = refreshed.error;
      continue;
    }
    const slug = chosen === CLEAR_PIN ? undefined : chosen;
    setPin(ctx, modelId, slug, warn);
    ctx.ui.notify(
      slug !== undefined
        ? `openrouter: ${modelId} → ${slug}`
        : `openrouter: ${modelId} → automatic`,
      "info",
    );
    return;
  }
}

export default function (api: ExtensionAPI): void {
  api.on("before_provider_request", (event, ctx) => {
    const pins = loadPins(ctx.readScopedSettings("openrouter"), (message) => {
      ctx.ui.notify(message, "warning");
    });
    if (Object.keys(pins).length === 0) return undefined;
    const next = applyRouting(event.payload, pins);
    return next === event.payload ? undefined : next;
  });

  const currentValue = (): string => {
    const count = Object.keys(loadPins(api.readRegistrationScopedSettings("openrouter"))).length;
    return count === 0 ? "automatic · profile" : `${count} pinned · profile`;
  };
  if (typeof api.registerSettingsRow === "function") {
    api.registerSettingsRow({
      id: "extension-provider-routing",
      tab: "models",
      group: "provider routing",
      label: "provider routing",
      description: "optional upstream pins for OpenRouter models",
      currentValue,
      open: runPicker,
    });
  } else {
    api.registerSettingsRoute({
      id: "extension-provider-routing",
      category: "models",
      label: "provider routing",
      description: "optional upstream pins for OpenRouter models",
      currentValue,
      open: runPicker,
    });
  }

  api.registerCommand("provider", {
    description: "Compatibility fast path for OpenRouter provider pins",
    handler: async (args, ctx): Promise<void> => {
      const parts = args
        .trim()
        .split(/\s+/)
        .filter((part) => part !== "");
      if (parts.length === 0) {
        ctx.ui.notify("provider routing moved to /settings models", "info");
        return;
      }
      const modelId = parts[0];
      if (modelId === undefined) return;
      const slug = parts[1];
      setPin(ctx, modelId, slug, (message) => {
        ctx.ui.notify(message, "warning");
      });
      ctx.ui.notify(
        slug !== undefined
          ? `openrouter: ${modelId} → ${slug}`
          : `openrouter: ${modelId} → automatic`,
        "info",
      );
    },
  });
}
