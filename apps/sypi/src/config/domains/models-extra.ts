import { boolSetting, sensitive, textSetting, type SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const EXTRA_TEXT = textTable(
  "models",
  { tab: "Interface", group: "Models" },
  {
    groupRoles: ["Roles", "Roles group", "Group of the jobs a model can be bound to."],
    roleBadge: [
      "for {roles}",
      "Role badge",
      "Marks a model bound to a role; {roles} lists the roles' names.",
    ],
    roleEntry: [
      "{role}: {model}",
      "Role entry",
      "Entry that chooses a role's model; {role} and {model} (or the unbound text).",
    ],
    moreHint: [
      "{count} more models: type to search",
      "More-models hint",
      "Shown under a list the picker cut; {count} is how many are left out.",
    ],
    cycleNotice: ["Model: {model}", "Cycle notice", "Said after cycling to a model; {model}."],
    cycleNone: [
      "No other model to switch to.",
      "Cycle refusal",
      "Said when cycling finds no other model.",
    ],
    confirmTitle: [
      "Send your prompts to {origin}?",
      "Host confirmation title",
      "Heading of the card that asks before a remote host is used; {origin}.",
    ],
    confirmBody: [
      "Your prompts and the code in them will be sent to this host. Allow it only if you trust it.",
      "Host confirmation warning",
      "Warning on the card that asks before a remote host is used.",
    ],
    confirmAllow: ["Allow", "Allow button", "Confirms the remote host."],
  },
);

const modelsCycleFavourites = boolSetting({
  id: "models.cycleFavourites",
  default: true,
  description:
    "Cycling models by key goes through the favourites when some are set; off cycles through every model.",
  ui: { tab: "Behaviour", group: "Models", label: "Cycle favourites only" },
});
/** The models chosen lately, latest first, kept between runs; not meant to be edited by hand. */
export const modelsRecent = sensitive(
  textSetting({
    id: "models.recent",
    default: "",
    empty: true,
    description:
      "Keys of the models chosen lately, latest first, separated by commas. Kept by the picker.",
    ui: { tab: "Behaviour", group: "Models", label: "Recent model keys" },
  }),
);

export const MODELS_EXTRA_SETTINGS: readonly SettingDefinition[] = [
  ...Object.values(EXTRA_TEXT),
  modelsCycleFavourites,
  modelsRecent,
] as readonly SettingDefinition[];

export type ModelsExtraConfig = TextValues<typeof EXTRA_TEXT> & {
  readonly cycleFavourites: boolean;
  readonly recentKeys: readonly string[];
};

export const modelsExtraConfig = (
  get: <T>(definition: SettingDefinition<T>) => T,
): ModelsExtraConfig => ({
  ...textValues(EXTRA_TEXT, get),
  cycleFavourites: get(modelsCycleFavourites),
  recentKeys: get(modelsRecent)
    .split(",")
    .filter((key) => key !== ""),
});
