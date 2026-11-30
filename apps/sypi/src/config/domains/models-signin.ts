import { textSetting } from "../registry.ts";

export const modelsSignInModels = textSetting({
  id: "models.signInModels",
  default: "anthropic=claude-sonnet-4-6",
  empty: true,
  description:
    "Model the sign-in form starts with per provider, as provider=model pairs separated by commas.",
  ui: { tab: "Behaviour", group: "Models", label: "Sign-in starting models" },
});
export const modelsDefaultAccount = textSetting({
  id: "models.defaultAccount",
  default: "default",
  description: "Account name the sign-in form starts with.",
  ui: { tab: "Behaviour", group: "Models", label: "Starting account name" },
});
export const modelsKeyMask = textSetting({
  id: "models.keyMask",
  default: "*",
  pattern: /^[\x21-\x7e]$/u,
  expect: "one printable ASCII character",
  description:
    "Character drawn in place of each character of a typed key; pick one that keys never contain.",
  ui: { tab: "Appearance", group: "Models", label: "Key mask character" },
});
