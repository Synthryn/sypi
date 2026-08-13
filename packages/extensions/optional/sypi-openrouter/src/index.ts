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
  legendLine,
  mountBoard,
  SearchablePicker,
  type ExtensionAPI,
  type ExtensionCommandContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  type CancelClaim,
  type Component,
  type PointerPolicy,
  type RenderContext,
  type SelectItem,
  type SelectListLayoutOptions,
  type SelectListTheme,
  type TuiInputLayer,
  getKeybindings,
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
  regionIdPrefix: "select-item",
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
 * Searchable picker adapter mirroring native `/model` cancellation.
 * Esc clears a non-empty filter before a second Esc closes the board.
 */
export class FilterableList implements Component {
  readonly inputLayer: TuiInputLayer;

  private readonly picker: SearchablePicker<string>;
  private readonly requestRender: () => void;

  constructor(
    items: readonly SelectItem[],
    activeIndex: number,
    listTheme: SelectListTheme,
    requestRender: () => void,
    done: (value: string | undefined) => void,
  ) {
    this.requestRender = requestRender;
    this.picker = new SearchablePicker<string>({
      items: items.map((item) => ({
        value: item.value,
        label: item.label,
        ...(item.description === undefined ? {} : { description: item.description }),
        ...(item.disabled === undefined ? {} : { disabled: item.disabled }),
      })),
      selectedIndex: activeIndex,
      theme: listTheme,
      layout: PICKER_LAYOUT,
      maxVisibleRows: PICKER_MAX_VISIBLE,
      legend: false,
      noMatches: "no matching options",
      onSelect: ({ value }): void => done(value),
      onCancel: (): void => done(undefined),
    });
    this.inputLayer = {
      pointerPolicy: this.picker.inputLayer.pointerPolicy,
      handleInput: (event): void => {
        if (event.type === "pointer") {
          this.picker.inputLayer.handleInput(event);
          return;
        }
        this.handleInput(event.data);
      },
    };
  }

  get cancelClaim(): CancelClaim {
    return this.picker.cancelClaim;
  }

  get pointerPolicy(): PointerPolicy {
    return this.picker.pointerPolicy;
  }

  /** Current filter text retained as a direct regression seam. */
  getFilter(): string {
    return this.picker.getQuery();
  }

  getSelectedValue(): string | undefined {
    return this.picker.getSelection()?.value;
  }

  render(width: number, context?: RenderContext): string[] {
    return this.picker.render(width, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.picker.renderViewport(width, rows, context);
  }

  invalidate(): void {
    this.picker.invalidate();
  }

  dispose(): void {
    this.picker.dispose();
  }

  handleInput(data: string): void {
    const kb = getKeybindings();
    if (kb.matches(data, "tui.select.cancel")) {
      if (this.getFilter() !== "") {
        this.picker.setQuery("");
        this.requestRender();
        return;
      }
      this.picker.handleInput(data);
      return;
    }
    const previous = this.getFilter();
    this.picker.handleInput(data);
    if (this.getFilter() !== previous) this.requestRender();
  }
}

/** A one-shot shared searchable picker; `done(undefined)` on Esc after clearing any filter. */
function createPicker(
  items: SelectItem[],
  activeIndex: number,
  listTheme: SelectListTheme,
  requestRender: () => void,
  done: (value: string | undefined) => void,
): FilterableList {
  return new FilterableList(items, activeIndex, listTheme, requestRender, done);
}

const CLEAR_PIN = "\u0000clear"; // sentinel value for the "automatic" row
const REFRESH_PROVIDERS = "\u0000refresh";
const EMPTY_MODELS = "\u0000empty";

/** Bindings for both picker steps; the frame derives a responsive legend from them. */
const PICKER_BINDINGS = [
  {
    kind: "text",
    capability: "type",
    keys: [],
    keyHint: "type",
    pointers: [],
    pointerHint: "",
    action: "filter",
  },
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
    action: "pick",
  },
  {
    kind: "cancel",
    capability: "dismiss",
    keys: [["\x1b", 0]],
    keyHint: "esc",
    pointers: [],
    pointerHint: "",
    action: "close",
  },
] as const satisfies Parameters<typeof legendLine>[0];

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
  return mountBoard<string | undefined>(
    ctx,
    (done, host) =>
      createPicker(items, activeIndex, getSelectListTheme(), host.requestRender, done),
    {
      height: "centered",
      title,
      legend: (width) => [legendLine(PICKER_BINDINGS, width)],
      cancelValue: (): undefined => undefined,
      dialog,
      headless: (): undefined => undefined,
    },
  );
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
