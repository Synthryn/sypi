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
  expect(at("/opt/agent/lib/node_modules/@synthryn/sypi")).toBe(
    "npm i -g --prefix /opt/agent @synthryn/sypi@latest",
  );
  expect(at("/home/u/.nvm/versions/node/v24.0.0/lib/node_modules/@synthryn/sypi")).toBe(
    "npm i -g --prefix ~/.nvm/versions/node/v24.0.0 @synthryn/sypi@latest",
  );
  expect(at("/home/u/Library/pnpm/global/5/node_modules/@synthryn/sypi")).toBe(
    "pnpm add -g @synthryn/sypi@latest",
  );
  expect(at("/home/u/.bun/install/global/node_modules/@synthryn/sypi")).toBe(
    "bun add -g @synthryn/sypi@latest",
  );
  expect(at("/home/u/.config/yarn/global/node_modules/@synthryn/sypi")).toBe(
    "yarn global add @synthryn/sypi@latest",
  );
  // Unsure: no command at all, not a wrong one.
  expect(at("/home/u/.npm/_npx/ab/node_modules/@synthryn/sypi")).toBeUndefined();
  expect(at("/home/u/app/node_modules/@synthryn/sypi")).toBeUndefined();
  expect(at("/tmp/a b;x/lib/node_modules/@synthryn/sypi")).toBeUndefined();
  expect(at("/home/u/code/sypi")).toMatch(/^git pull /u);
});
