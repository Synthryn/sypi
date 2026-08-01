import type { ExtensionCommandContext } from "@synthryn/sypi-coding-agent";
import { getSelectListTheme } from "@synthryn/sypi-coding-agent";
import type { SelectItem } from "@synthryn/sypi-tui";
import {
  blockDescription,
  type FormStep,
  getProfileField,
  type Profile,
  type ProfileField,
  profileFieldCatalog,
  readProfile,
  type ResolvedProfileField,
  runForm,
  setProfileField,
} from "./deps.ts";
import {
  editableProfileFields,
  fieldValueLabel,
  profileFieldResolver,
  profileValueDescription,
  updateProfile,
} from "./editor-model.ts";
import { listBoard } from "./profile-board.ts";

// ── all settings (driven by the field registry) ──────────────────────

export const FIELD_BOARD_LEGEND = "↑↓ move · click/enter set · q/esc back";

/** Rows for one block's fields: leaf name against its current value. */
export function fieldRows(
  profile: Profile,
  fields: readonly ProfileField[],
  valueOf: (path: string, defaultValue?: unknown) => ResolvedProfileField = (path) => ({
    value: getProfileField(profile, path),
    source: getProfileField(profile, path) === undefined ? "default" : "profile",
  }),
): SelectItem[] {
  return fields.map((field) => ({
    value: field.path,
    label: field.leaf,
    description: profileValueDescription(valueOf(field.path)),
  }));
}

/** Rows for the block list: one per registry block, with source counts. */
export function blockRows(
  profile: Profile,
  fields: readonly ProfileField[],
  valueOf: (path: string, defaultValue?: unknown) => ResolvedProfileField = (path) => ({
    value: getProfileField(profile, path),
    source: getProfileField(profile, path) === undefined ? "default" : "profile",
  }),
): SelectItem[] {
  const blocks = [...new Set(fields.map((field) => field.block))];
  return blocks.map((block) => {
    const own = fields.filter((field) => field.block === block);
    const sources = own.map((field) => valueOf(field.path).source);
    const profileCount = sources.filter((source) => source === "profile").length;
    const projectCount = sources.filter((source) => source === "project").length;
    const inherited = sources.length - profileCount - projectCount;
    const parts: string[] = [];
    if (profileCount > 0) parts.push(`${profileCount} profile`);
    if (projectCount > 0) parts.push(`${projectCount} project`);
    if (inherited > 0) parts.push(`${inherited} inherited`);
    return {
      value: block,
      label: block,
      description: `${parts.join(" · ")} — ${blockDescription(block)}`,
    };
  });
}

/** Parse a typed field value from free text; undefined clears the field. */
function parseFieldValue(field: ProfileField, raw: string): unknown {
  const text = raw.trim();
  if (text === "") return undefined;
  if (field.kind === "number") return Number(text);
  if (field.kind === "stringList") {
    return text
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry !== "");
  }
  return text;
}

/** Edit one boolean field through a three-way pick (the default is a real choice). */
async function editBooleanField(
  name: string,
  field: ProfileField,
  ctx: ExtensionCommandContext,
  current: unknown,
): Promise<boolean> {
  const items: SelectItem[] = [
    { value: "", label: "(default)", description: "leave it unset" },
    { value: "true", label: "on", description: field.description },
    { value: "false", label: "off", description: field.description },
  ];
  const index = current === true ? 1 : current === false ? 2 : 0;
  const chosen = await listBoard(ctx, field.path, items, index, FIELD_BOARD_LEGEND);
  if (chosen === undefined) return false;
  updateProfile(name, (profile) =>
    setProfileField(profile, field.path, chosen === "" ? undefined : chosen === "true"),
  );
  return true;
}

/** Edit one text/number/list field through a centered input; empty clears it. */
async function editTextField(
  name: string,
  field: ProfileField,
  ctx: ExtensionCommandContext,
  current: unknown,
): Promise<boolean> {
  const step: FormStep = {
    kind: "input",
    key: "value",
    title: field.path,
    placeholder:
      current === undefined ? field.description : `${fieldValueLabel(current)} — empty clears it`,
    validate: (value) =>
      field.kind === "number" && value.trim() !== "" && !Number.isFinite(Number(value.trim()))
        ? "a number, or empty to clear it"
        : undefined,
  };
  const result = await runForm(ctx, [step], getSelectListTheme(), "centered");
  if (result.aborted) return false;
  updateProfile(name, (profile) =>
    setProfileField(profile, field.path, parseFieldValue(field, result.values["value"] ?? "")),
  );
  return true;
}

/** One block's field board, reopening until Esc. Returns whether anything was written. */
async function blockBoard(
  name: string,
  block: string,
  ctx: ExtensionCommandContext,
  valueOf: (path: string, defaultValue?: unknown) => ResolvedProfileField,
): Promise<boolean> {
  const fields = profileFieldCatalog().filter((field) => field.block === block);
  let dirty = false;
  let index = 0;
  for (;;) {
    const profile = readProfile(name);
    if (profile === undefined) return dirty;
    const rows = fieldRows(profile, fields, valueOf);
    const chosen = await listBoard(ctx, `${name} · ${block}`, rows, index, FIELD_BOARD_LEGEND);
    if (chosen === undefined) return dirty;
    index = Math.max(
      0,
      rows.findIndex((row) => row.value === chosen),
    );
    const field = fields.find((entry) => entry.path === chosen);
    if (field === undefined) continue;
    if (field.kind === "opaque") {
      ctx.ui.notify(
        `profile: "${field.path}" has no simple value — edit sypi/profiles/${name}.json`,
        "info",
      );
      continue;
    }
    const current = getProfileField(profile, field.path);
    dirty =
      (field.kind === "boolean"
        ? await editBooleanField(name, field, ctx, current)
        : await editTextField(name, field, ctx, current)) || dirty;
  }
}

/** The "all settings" drill-down: every registry block, then its fields. */
export async function settingsBoard(name: string, ctx: ExtensionCommandContext): Promise<boolean> {
  const fields = editableProfileFields();
  const valueOf = profileFieldResolver(name, ctx);
  let dirty = false;
  let index = 0;
  for (;;) {
    const profile = readProfile(name);
    if (profile === undefined) return dirty;
    const rows = blockRows(profile, fields, valueOf);
    const chosen = await listBoard(ctx, `settings: ${name}`, rows, index);
    if (chosen === undefined) return dirty;
    index = Math.max(
      0,
      rows.findIndex((row) => row.value === chosen),
    );
    dirty = (await blockBoard(name, chosen, ctx, valueOf)) || dirty;
  }
}
