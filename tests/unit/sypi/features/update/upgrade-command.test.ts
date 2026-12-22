import { expect, it } from "vitest";
import { upgradeCommand } from "../../../../../apps/sypi/src/features/update/decide.ts";

const at = (root: string) =>
  upgradeCommand("latest", `${root}/dist/apps/sypi/src/main.js`, "/home/u").command;

it("names the upgrade for how this copy was installed", () => {
  expect(at("/opt/homebrew/Cellar/sypi/1.0.0/libexec/lib/node_modules/@synthryn/sypi")).toBe(
    "brew upgrade sypi",
  );
  expect(at("/usr/local/lib/node_modules/@synthryn/sypi")).toBe("npm i -g @synthryn/sypi@latest");
  expect(at("/home/u/.local/lib/node_modules/@synthryn/sypi")).toBe(
    "npm i -g --prefix ~/.local @synthryn/sypi@latest",
  );
  expect(at("/home/u/code/sypi")).toMatch(/^git pull /u);
});
