import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { NOT_DECLARED, SHOULD_WORK, UNKNOWN, WILL_NOT_WORK } from "../../../windows/plugins.ts";

const declaresWindows = (id: string): boolean =>
  (
    JSON.parse(readFileSync(`plugins/${id}/sypi-plugin.json`, "utf8")) as { platforms: string[] }
  ).platforms.includes("win32-x64");

it("offers on Windows exactly the plugins that are expected to work and were checked there", () => {
  const listed = [...SHOULD_WORK, ...Object.keys(WILL_NOT_WORK), ...Object.keys(UNKNOWN)];
  expect(listed.filter(declaresWindows).toSorted()).toEqual(
    SHOULD_WORK.filter((id) => !Object.hasOwn(NOT_DECLARED, id)).toSorted(),
  );
});
