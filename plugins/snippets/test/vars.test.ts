import { expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { builtins, promptedOf, render, variablesOf } from "../src/vars.ts";

const NOW = new Date(2026, 10, 28, 9, 5, 7).getTime();
const known = (format: Record<string, unknown> = {}) =>
  builtins(configuration(format), NOW, "/Users/me/projects/sypi");

it("lists each name once, keeps the first fallback and leaves the built-ins out of the form", () => {
  const body = "Hi {{ who }} on {{date}}: {{who}} {{ticket|none}} {{ticket}} {{clipboard}}";
  expect(variablesOf(body)).toEqual([
    { name: "who", fallback: undefined },
    { name: "date", fallback: undefined },
    { name: "ticket", fallback: "none" },
    { name: "clipboard", fallback: undefined },
  ]);
  expect(promptedOf(body).map((variable) => variable.name)).toEqual(["who", "ticket", "clipboard"]);
});

it("fills values first, then built-ins, then fallbacks, and reports what is still missing", () => {
  const body = "{{greeting|Hello}} {{name}} / {{date}} {{time}} / {{workspace}} / {{later}}";
  const done = render(body, { name: "Ada", date: "ignored by an empty rule" }, known());
  expect(done.text).toBe("Hello Ada / ignored by an empty rule 09:05 / sypi / {{later}}");
  expect(done.missing).toEqual(["later"]);
});

it("an empty value counts as not given, so the fallback shows", () => {
  expect(render("{{a|x}}", { a: "" }, known()).text).toBe("x");
});

it("the date and time formats are settings", () => {
  const out = known({ dateFormat: "DD/MM/YY", timeFormat: "HH.mm.ss" });
  expect(render("{{date}} {{time}} {{datetime}}", {}, out).text).toBe(
    "28/11/26 09.05.07 28/11/26 09.05.07",
  );
  expect(known().timestamp).toBe(new Date(NOW).toISOString());
});
