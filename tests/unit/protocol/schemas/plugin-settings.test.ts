import { expect, it } from "vitest";
import {
  coercePluginSetting,
  type PluginSettingField,
} from "../../../../packages/protocol/src/schemas/plugin-settings.ts";

const integer: PluginSettingField = {
  id: "limit",
  kind: "integer",
  label: "Rows",
  min: 1,
  max: 20,
};
const url: PluginSettingField = { id: "baseUrl", kind: "url", label: "Address" };
const choice: PluginSettingField = { id: "f", kind: "choice", label: "F", choices: ["a", "b"] };
const text: PluginSettingField = { id: "p", kind: "text", label: "P", maxLength: 5 };

it("takes what the field allows and says what it accepts otherwise", () => {
  expect(coercePluginSetting(integer, " 7 ")).toEqual({ ok: true, value: 7 });
  expect(coercePluginSetting(url, "https://x.org/api/")).toEqual({
    ok: true,
    value: "https://x.org/api",
  });
  expect(coercePluginSetting(choice, "b")).toEqual({ ok: true, value: "b" });
  expect(coercePluginSetting(text, "hello")).toEqual({ ok: true, value: "hello" });
  expect(coercePluginSetting({ id: "n", kind: "boolean", label: "N" }, false)).toEqual({
    ok: true,
    value: false,
  });
  for (const [field, input] of [
    [integer, "0"],
    [integer, "21"],
    [integer, "2.5"],
    [integer, "1e1"],
    [url, "ftp://x"],
    [url, "https://u:p@x.org"],
    [url, "https://x.org/?q=1"],
    [choice, "c"],
    [text, "toolong"],
    [text, "a\u0007b"],
  ] as const)
    expect(coercePluginSetting(field, input).ok, `${field.kind} ${input}`).toBe(false);
});

it("treats blank text as removing the key, so the package default applies", () => {
  for (const field of [integer, url, choice, text])
    expect(coercePluginSetting(field, "  ")).toEqual({ ok: true, value: undefined });
});
