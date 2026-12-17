import { intSetting, sensitive, textSetting, type SettingDefinition } from "../registry.ts";
import { textTable, textValues } from "../text-table.ts";

const SIGN_IN_TEXT = textTable(
  "models",
  { group: "Models" },
  {
    modelAfterSignIn: [
      "You choose a model after sign-in; {provider}'s default until then.",
      "Subscription model note",
      "Shown on a subscription's sign-in form in place of a model field; {provider} is the provider's name.",
    ],
    failedItem: [
      "Could not list {provider}",
      "Could-not-list entry",
      "Entry of an account whose models could not be listed; {provider}.",
    ],
  },
);
export const MODELS_SIGN_IN_TEXT: readonly SettingDefinition[] = Object.values(SIGN_IN_TEXT);
export const modelsSignInText = (get: <T>(definition: SettingDefinition<T>) => T) =>
  textValues(SIGN_IN_TEXT, get);

/** `provider=value` pairs separated by commas, as the sign-in settings write them. */
const pairs = (value: string): Record<string, string> =>
  Object.fromEntries(
    value
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== "")
      .map((pair) => {
        const at = pair.indexOf("=");
        return at < 0 ? [pair, ""] : [pair.slice(0, at).trim(), pair.slice(at + 1).trim()];
      }),
  );

export const modelsSignInConfig = (get: <T>(definition: SettingDefinition<T>) => T) => ({
  signInModels: pairs(get(modelsSignInModels)),
  signInUrls: Object.fromEntries(
    Object.entries(pairs(get(modelsSignInUrls))).map(([id, url]) => [
      id,
      url.replaceAll("%2C", ","),
    ]),
  ),
  signInAccounts: pairs(get(modelsSignInAccounts)),
  signInRows: get(modelsSignInRows),
  loginDetailsWidth: get(modelsLoginDetailsWidth),
});

export const modelsSignInModels = textSetting({
  id: "models.signInModels",
  default: "",
  empty: true,
  description:
    "Model the sign-in form starts with per provider, as provider=model pairs separated by commas.",
  ui: { tab: "Behaviour", group: "Models", label: "Sign-in starting models" },
});
export const modelsSignInUrls = sensitive(
  textSetting({
    id: "models.signInUrls",
    default: "",
    empty: true,
    description:
      "Address the sign-in form starts with per provider that asks for one, as provider=address pairs separated by commas (a comma inside an address is written %2C). A remote address still needs your confirmation in the sign-in sheet; the key is never read from here.",
    ui: { tab: "Behaviour", group: "Models", label: "Sign-in starting addresses" },
  }),
);
export const modelsSignInAccounts = sensitive(
  textSetting({
    id: "models.signInAccounts",
    default: "",
    empty: true,
    description:
      "Account name the sign-in form starts with per provider, as provider=name pairs separated by commas; others use the starting account name.",
    ui: { tab: "Behaviour", group: "Models", label: "Sign-in starting account names" },
  }),
);
export const modelsDefaultAccount = textSetting({
  id: "models.defaultAccount",
  default: "default",
  description:
    "Account name `sypi --login` gives an account when no --account is named; the sign-in sheet names an account after its provider.",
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

export const modelsSignInRows = intSetting({
  id: "models.signInRows",
  default: 3,
  min: 1,
  max: 100,
  description:
    "Providers offered for sign-in in the model picker before anything is typed; typing a name finds the others.",
  ui: { tab: "Appearance", group: "Models", label: "Sign-in rows" },
});

export const modelsLoginDetailsWidth = intSetting({
  id: "models.loginDetailsWidth",
  default: 18,
  min: 8,
  max: 60,
  description:
    "Width of the column that names how each provider signs in (browser, API key) in the sign-in list, in cells.",
  ui: { tab: "Appearance", group: "Models", label: "Sign-in method width" },
});
