import { sessionCost } from "@synthryn/sypi-coding-agent/extension-api";

export const DEFAULT_LOOPGUARD_CONFIG = Object.freeze({ window: 12, repeatLimit: 3 });
const READ_FAMILY = new Set(["read", "grep", "glob", "list"]);

export function hashString(input) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function canonicalize(value) {
  if (typeof value === "string") return value.replace(/\s+/g, " ").trim().toLowerCase();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (typeof value === "object") {
    return `{${Object.keys(value)
      .toSorted()
      .map((key) => `${key}:${canonicalize(value[key])}`)
      .join(",")}}`;
  }
  return "";
}

export function toolCallSignature(toolName, input) {
  return hashString(`${toolName}\u0000${canonicalize(input)}`);
}

export function createLoopDetector(window, repeatLimit) {
  const recent = [];
  return {
    check(signature) {
      let prior = 0;
      for (const seen of recent) if (seen === signature) prior += 1;
      recent.push(signature);
      if (recent.length > window) recent.shift();
      return prior + 1 >= repeatLimit;
    },
  };
}

function positiveInteger(value) {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function positiveNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function readLoopguardConfig(ctx) {
  const raw = ctx.readScopedSettings("loopguard");
  const settings = typeof raw === "object" && raw !== null ? raw : {};
  const window = positiveInteger(settings.window) ?? DEFAULT_LOOPGUARD_CONFIG.window;
  const requestedLimit =
    positiveInteger(settings.repeatLimit) ?? DEFAULT_LOOPGUARD_CONFIG.repeatLimit;
  return {
    window,
    repeatLimit: Math.min(requestedLimit, window + 1),
    ...(positiveNumber(settings.budgetUsd) === undefined ? {} : { budgetUsd: settings.budgetUsd }),
  };
}

function registrationConfig(api) {
  return readLoopguardConfig({
    readScopedSettings: (name) => api.readRegistrationScopedSettings(name),
  });
}

function choicesWithCurrent(choices, current) {
  return choices.includes(current) ? choices : [...choices, current];
}

function registerSettings(api) {
  if (typeof api.registerSettingsRow !== "function") return;
  api.registerSettingsRow({
    id: "extension-loopguard-window",
    tab: "tools",
    group: "loop guard",
    label: "signature window",
    description: "number of recent tool calls used to detect repeated work",
    currentValue: () => String(registrationConfig(api).window),
    values: choicesWithCurrent(["6", "12", "20", "40"], String(registrationConfig(api).window)),
    change: (value, ctx) => {
      const window = Number(value);
      if (Number.isInteger(window) && window > 0) {
        ctx.updateScopedSettings("loopguard", (current) => ({ ...current, window }));
      }
    },
  });
  api.registerSettingsRow({
    id: "extension-loopguard-repeat-limit",
    tab: "tools",
    group: "loop guard",
    label: "repeat limit",
    description: "repeated non-read tool calls before SyPi pauses the loop",
    currentValue: () => String(registrationConfig(api).repeatLimit),
    values: choicesWithCurrent(["2", "3", "4", "5"], String(registrationConfig(api).repeatLimit)),
    change: (value, ctx) => {
      const repeatLimit = Number(value);
      if (Number.isInteger(repeatLimit) && repeatLimit > 0) {
        ctx.updateScopedSettings("loopguard", (current) => ({ ...current, repeatLimit }));
      }
    },
  });
  api.registerSettingsRow({
    id: "extension-loopguard-budget",
    tab: "tools",
    group: "loop guard",
    label: "spend cap",
    description: "optional session spend cap; tool calls pause when the cap is reached",
    currentValue: () => {
      const budgetUsd = registrationConfig(api).budgetUsd;
      return budgetUsd === undefined ? "off" : String(budgetUsd);
    },
    values: choicesWithCurrent(
      ["off", "1", "5", "10", "25", "50"],
      (() => {
        const budgetUsd = registrationConfig(api).budgetUsd;
        return budgetUsd === undefined ? "off" : String(budgetUsd);
      })(),
    ),
    change: (value, ctx) => {
      if (value === "off") {
        ctx.updateScopedSettings("loopguard", (current) => {
          const next = { ...current };
          delete next.budgetUsd;
          return next;
        });
        return;
      }
      const budgetUsd = Number(value);
      if (Number.isFinite(budgetUsd) && budgetUsd > 0) {
        ctx.updateScopedSettings("loopguard", (current) => ({ ...current, budgetUsd }));
      }
    },
  });
}

export function loopBlockReason(toolName, repeatLimit = DEFAULT_LOOPGUARD_CONFIG.repeatLimit) {
  return (
    `loopguard: this \`${toolName}\` call repeats one you already made ` +
    `${repeatLimit - 1}+ times this session — its result is already in your transcript, so ` +
    "running it again yields nothing new. Do NOT retry the same call: reuse the earlier result, or " +
    "change approach (different arguments, a different tool, or ask the user)."
  );
}

export function budgetBlockReason(spentUsd, capUsd) {
  return (
    `budget guard: this session has spent about $${spentUsd.toFixed(2)}, at or over the ` +
    `$${capUsd.toFixed(2)} cap in loopguard settings. Tool calls are paused to stop runaway ` +
    "spend. Tell the user the cap was reached — they can raise or clear it in settings."
  );
}

function makeIsOAuth(ctx) {
  const registry = ctx.modelRegistry;
  if (
    typeof registry !== "object" ||
    registry === null ||
    typeof registry.find !== "function" ||
    typeof registry.isUsingOAuth !== "function"
  ) {
    return () => false;
  }
  return (provider, modelId) => {
    const model = registry.find(provider, modelId);
    return model !== undefined && model !== null && registry.isUsingOAuth(model);
  };
}

export function createSpendMeter() {
  let cursor = 0;
  let accumulated = 0;
  return {
    spend(entries, isOAuth) {
      if (entries.length < cursor) {
        cursor = 0;
        accumulated = 0;
      }
      if (entries.length > cursor) {
        accumulated += sessionCost(entries.slice(cursor), isOAuth) ?? 0;
        cursor = entries.length;
      }
      return accumulated;
    },
  };
}

function sessionSpend(ctx, meter) {
  const entries =
    typeof ctx.sessionManager?.getEntries === "function" ? ctx.sessionManager.getEntries() : [];
  return meter.spend(entries, makeIsOAuth(ctx));
}

export default function loopguard(api) {
  registerSettings(api);
  let detector;
  let repeatLimit = DEFAULT_LOOPGUARD_CONFIG.repeatLimit;
  const meter = createSpendMeter();
  // A new session must not inherit the prior session's signature window —
  // otherwise its first calls could be judged a loop against calls the model
  // never made this session. Cleared here; `tool_call` lazily rebuilds it
  // (with fresh config) on the first call of the new session.
  api.on("session_start", () => {
    detector = undefined;
  });
  api.on("tool_call", async (event, ctx) => {
    const config = readLoopguardConfig(ctx);
    if (config.budgetUsd !== undefined) {
      const spent = sessionSpend(ctx, meter);
      if (spent >= config.budgetUsd)
        return { block: true, reason: budgetBlockReason(spent, config.budgetUsd) };
    }
    if (detector === undefined) {
      repeatLimit = config.repeatLimit;
      detector = createLoopDetector(config.window, config.repeatLimit);
    }
    if (
      !READ_FAMILY.has(event.toolName) &&
      detector.check(toolCallSignature(event.toolName, event.input))
    ) {
      return { block: true, reason: loopBlockReason(event.toolName, repeatLimit) };
    }
    return undefined;
  });
}
