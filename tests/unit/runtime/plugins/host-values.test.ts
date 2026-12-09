import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { hostValueEnvironment } from "../../../../packages/runtime/src/plugins/host-values.ts";
import { USER_THEMES_FILE } from "../../../../packages/runtime/src/plugins/user-themes.ts";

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

it("hands a declaring package the runtime's own home and no other package anything", () => {
  const given = { ...context(), processEnv: { HOME: "/isolated/home" } };
  expect(hostValueEnvironment(["homeDirectory"], given)).toEqual({
    SYPI_PLUGIN_HOME: "/isolated/home",
  });
  expect(hostValueEnvironment(["sshAgentSocket"], given)).toEqual({});
  for (const HOME of [undefined, "", "relative/home", "/bad\0home"])
    expect(hostValueEnvironment(["homeDirectory"], { ...given, processEnv: { HOME } })).toEqual({});
});

it("passes only the runtime variables the package's settings name or prefix", () => {
  const given = {
    ...context(),
    processEnv: { DATABASE_URL: "pg://x", AWS_PROFILE: "dev", AWS_REGION: "eu", SECRET: "s" },
    configuration: {
      envPassthroughNames: " DATABASE_URL , MISSING, bad-name",
      envPassthroughPrefixes: "AWS_,",
    },
  };
  expect(
    JSON.parse(
      hostValueEnvironment(["environmentPassthrough"], given)["SYPI_PLUGIN_ENVIRONMENT"] ?? "",
    ),
  ).toEqual({ DATABASE_URL: "pg://x", AWS_PROFILE: "dev", AWS_REGION: "eu" });
  for (const configuration of [undefined, null, [], { envPassthroughPrefixes: "" }])
    expect(hostValueEnvironment(["environmentPassthrough"], { ...given, configuration })).toEqual({
      SYPI_PLUGIN_ENVIRONMENT: "{}",
    });
  expect(hostValueEnvironment(["homeDirectory"], given)).toEqual({});
});

it("reads settings by the package's own id and defaults to the workspace alone", () => {
  const settings = hostValueEnvironment(["packageSettings"], context("other"));
  expect(JSON.parse(settings["SYPI_PLUGIN_SETTINGS"] ?? "null")).toEqual({ workspace: "ws" });
});

it.each([
  ["array", "[1]"],
  ["null", "null"],
  ["number", "3"],
  ["truncated", "{"],
])("sets aside a settings file holding %s, uses defaults and says so", (_name, content) => {
  const given = context("broken");
  const file = join(given.stateDirectory, "broken.json");
  writeFileSync(file, content);
  const notices: string[] = [];
  const settings = hostValueEnvironment(["packageSettings"], {
    ...given,
    notify: (message) => notices.push(message),
  });
  expect(JSON.parse(settings["SYPI_PLUGIN_SETTINGS"] ?? "null")).toEqual({ workspace: "ws" });
  expect(existsSync(file)).toBe(false);
  const aside = readdirSync(given.stateDirectory).find((name) =>
    name.startsWith("broken.json.bad-"),
  );
  expect(aside).toBeDefined();
  expect(readFileSync(join(given.stateDirectory, aside ?? ""), "utf8")).toBe(content);
  expect(notices).toEqual([expect.stringContaining(`${file} did not hold a JSON object`)]);
  expect(notices[0]).toContain("defaults are used");
});
