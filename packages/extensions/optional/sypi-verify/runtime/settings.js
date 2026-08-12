import { readVerifyConfig } from "./config.js";
function numericSettingChoices(current, defaults) {
  return [...new Set([...defaults, current].map((value) => String(value)))];
}
/** Register the verification policy and timing controls in Settings. */
export function registerVerifySettings(api, deps) {
  if (typeof api.registerSettingsRow !== "function") return;
  const registrationConfig = () =>
    deps.readConfig === undefined
      ? readVerifyConfig({
          readScopedSettings: (name) => api.readRegistrationScopedSettings(name),
        })
      : deps.readConfig("", false);
  const booleanValues = ["false", "true"];
  const registerBoolean = (id, group, label, description, key) => {
    api.registerSettingsRow({
      id,
      tab: "diagnostics",
      group,
      label,
      description,
      currentValue: () => String(registrationConfig()[key]),
      values: booleanValues,
      change: (value, ctx) => {
        ctx.updateScopedSettings("verify", (current) => ({
          ...current,
          [key]: value === "true",
        }));
      },
    });
  };
  registerBoolean(
    "extension-verify-green-lie",
    "verification policy",
    "block false success claims",
    "warn when a done-claim follows a failed gate that was not rerun",
    "greenLie",
  );
  registerBoolean(
    "extension-verify-done-gate",
    "verification policy",
    "run gate before done",
    "rerun the discovered project gate before a done-claim after edits",
    "doneGate",
  );
  registerBoolean(
    "extension-verify-receipt",
    "verification policy",
    "show verification receipts",
    "append a compact proof receipt after a completed turn with changes",
    "receipt",
  );
  registerBoolean(
    "extension-verify-test-on-nonzero",
    "verification policy",
    "test during dirty work",
    "run the discovered gate during edit-heavy turns, subject to timing controls",
    "testOnNonzero",
  );
  registerBoolean(
    "extension-verify-diagnostics-on-edit",
    "verification policy",
    "diagnose changed files",
    "run the discovered typecheck and report newly introduced diagnostics after edits",
    "diagnosticsOnEdit",
  );
  registerBoolean(
    "extension-verify-citations",
    "verification policy",
    "check file citations",
    "soft-check file and line citations in completion messages",
    "citations",
  );
  api.registerSettingsRow({
    id: "extension-verify-test-mode",
    tab: "diagnostics",
    group: "verification timing",
    label: "mid-work verification",
    description: "choose whether dirty-turn gates run throughout work or only on done-claims",
    currentValue: () => registrationConfig().testOnNonzeroMode,
    values: ["every-dirty-turn", "done-claim"],
    change: (value, ctx) => {
      if (value !== "every-dirty-turn" && value !== "done-claim") return;
      ctx.updateScopedSettings("verify", (current) => ({ ...current, testOnNonzeroMode: value }));
    },
  });
  api.registerSettingsRow({
    id: "extension-verify-gate-timeout",
    tab: "diagnostics",
    group: "verification timing",
    label: "gate timeout",
    description: "maximum time allowed for one discovered verification command",
    currentValue: () => String(registrationConfig().gateTimeoutMs),
    values: numericSettingChoices(
      registrationConfig().gateTimeoutMs,
      [30000, 60000, 120000, 300000],
    ),
    change: (value, ctx) => {
      const gateTimeoutMs = Number(value);
      if (!Number.isInteger(gateTimeoutMs) || gateTimeoutMs <= 0) return;
      ctx.updateScopedSettings("verify", (current) => ({ ...current, gateTimeoutMs }));
    },
  });
  api.registerSettingsRow({
    id: "extension-verify-rate-limit",
    tab: "diagnostics",
    group: "verification timing",
    label: "verification rate limit",
    description: "minimum gap between repeated verification notices of the same kind",
    currentValue: () => String(registrationConfig().rateLimitMs),
    values: numericSettingChoices(registrationConfig().rateLimitMs, [0, 30000, 60000, 120000]),
    change: (value, ctx) => {
      const rateLimitMs = Number(value);
      if (!Number.isInteger(rateLimitMs) || rateLimitMs < 0) return;
      ctx.updateScopedSettings("verify", (current) => ({ ...current, rateLimitMs }));
    },
  });
  api.registerSettingsRow({
    id: "extension-verify-debounce",
    tab: "diagnostics",
    group: "verification timing",
    label: "edit quiet window",
    description: "wait this long after an edit burst before running mid-work verification",
    currentValue: () => String(registrationConfig().debounceMs),
    values: numericSettingChoices(registrationConfig().debounceMs, [0, 2000, 5000, 8000, 15000]),
    change: (value, ctx) => {
      const debounceMs = Number(value);
      if (!Number.isInteger(debounceMs) || debounceMs < 0) return;
      ctx.updateScopedSettings("verify", (current) => ({ ...current, debounceMs }));
    },
  });
}
