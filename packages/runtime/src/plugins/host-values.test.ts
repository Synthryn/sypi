import { mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { hostValueEnvironment } from "./host-values.ts";
import { USER_THEMES_FILE } from "./user-themes.ts";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function context(packageId = "any-package") {
  const stateDirectory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-host-values-"));
  directories.push(stateDirectory);
  writeFileSync(join(stateDirectory, USER_THEMES_FILE), JSON.stringify({ directory: "/themes" }));
  writeFileSync(join(stateDirectory, "any-package.json"), JSON.stringify({ depth: 3 }));
  return {
    stateDirectory,
    workspaceId: "ws",
    packageId,
    processEnv: { SSH_AUTH_SOCK: "/tmp/agent.sock" },
  };
}

it("provides exactly the declared values, whatever the package", () => {
  const given = context();
  expect(hostValueEnvironment(["userThemesDirectory"], given)).toEqual({
    SYPI_PLUGIN_THEMES_DIR: "/themes",
  });
  expect(hostValueEnvironment(["sshAgentSocket"], given)).toEqual({
    SYPI_PLUGIN_SSH_AUTH_SOCK: "/tmp/agent.sock",
  });
  const data = hostValueEnvironment(["dataDirectory"], given)["SYPI_PLUGIN_DATA_DIR"] ?? "";
  expect(data).toBe(join(given.stateDirectory, "data", "any-package"));
  expect(statSync(data).isDirectory()).toBe(true);
  const settings = hostValueEnvironment(["packageSettings"], given);
  expect(JSON.parse(settings["SYPI_PLUGIN_SETTINGS"] ?? "null")).toEqual({
    depth: 3,
    workspace: "ws",
  });
});

it("gives a package that declares nothing nothing", () => {
  expect(hostValueEnvironment(undefined, context())).toEqual({});
  expect(hostValueEnvironment([], context())).toEqual({});
});

it("reads settings by the package's own id and defaults to the workspace alone", () => {
  const settings = hostValueEnvironment(["packageSettings"], context("other"));
  expect(JSON.parse(settings["SYPI_PLUGIN_SETTINGS"] ?? "null")).toEqual({ workspace: "ws" });
});

it("refuses a settings file that is not an object instead of spreading it into the settings", () => {
  const given = context("broken");
  writeFileSync(join(given.stateDirectory, "broken.json"), JSON.stringify(["a", "b"]));
  expect(() => hostValueEnvironment(["packageSettings"], given)).toThrow(/must be a JSON object/u);
});
