import { afterEach, describe, expect, it } from "vitest";
import { Doctor, type Report } from "../src/doctor.ts";
import { configuration } from "../src/config.ts";
import { cleanup, machine, project, type Machine } from "./helpers.ts";

afterEach(cleanup);

const run = async (files: Record<string, string>, spec: Machine, config: unknown = null) => {
  const fake = machine(spec);
  const report = await new Doctor(project(files), () => fake.system).report(configuration(config));
  return { report, calls: fake.calls };
};
const row = (report: Report, tool: string, source = "") =>
  report.rows.find((item) => item.tool === tool && item.source.includes(source));

describe("node and package managers", () => {
  const files = {
    ".nvmrc": "v20.11.1\n",
    "package.json": JSON.stringify({
      engines: { node: ">=18 <23" },
      packageManager: "pnpm@9.1.0+sha256.abc",
    }),
    "pnpm-lock.yaml": "",
  };

  it("an installed version that fits every source is ok", async () => {
    const { report } = await run(files, { programs: { node: "v20.11.1", pnpm: "9.1.0" } });
    expect(report.rows.map((item) => item.status)).toEqual(["ok", "ok", "ok"]);
    expect(report.problems).toBe(0);
  });

  it("names the file that disagrees, with installed and wanted", async () => {
    const { report } = await run(files, { programs: { node: "v18.19.0", pnpm: "8.15.0" } });
    expect(row(report, "node", ".nvmrc")).toMatchObject({
      status: "mismatch",
      wanted: "v20.11.1",
      installed: "18.19.0",
    });
    expect(row(report, "node", "engines")?.status).toBe("ok");
    expect(row(report, "pnpm")).toMatchObject({
      status: "mismatch",
      wanted: "9.1.0",
      installed: "8.15.0",
    });
    expect(report.problems).toBe(2);
  });

  it("a program that is not installed is missing, with install hints for the managers present", async () => {
    const { report } = await run(files, { programs: { pnpm: "9.1.0" }, managers: ["mise", "nvm"] });
    const node = row(report, "node", ".nvmrc");
    expect(node?.status).toBe("missing");
    expect(node?.installed).toBe("-");
    expect(node?.hints.map((hint) => hint.command)).toEqual([
      "mise use node@20.11.1",
      "nvm install 20.11.1",
      "brew install node@20",
    ]);
  });

  it("a lockfile without a declared manager asks only for the program; two lockfiles conflict", async () => {
    const one = await run(
      { "package.json": "{}", "yarn.lock": "" },
      { programs: { yarn: "1.22.19" } },
    );
    expect(one.report.rows).toMatchObject([{ tool: "yarn", wanted: "any", status: "ok" }]);
    const two = await run(
      { "package.json": "{}", "yarn.lock": "", "package-lock.json": "" },
      { programs: {} },
    );
    expect(two.report.rows).toMatchObject([{ tool: "lockfile", status: "mismatch" }]);
    expect(two.report.rows[0]?.note).toMatch(/yarn\.lock, package-lock\.json/u);
    expect(two.calls).toEqual([]);
  });

  it("packageManager against another manager's lockfile is a mismatch", async () => {
    const { report } = await run(
      { "package.json": JSON.stringify({ packageManager: "pnpm@9.0.0" }), "package-lock.json": "" },
      { programs: { pnpm: "9.0.0" } },
    );
    expect(row(report, "lockfile")?.note).toMatch(/packageManager says pnpm/u);
    const off = await run(
      { "package.json": JSON.stringify({ packageManager: "pnpm@9.0.0" }), "package-lock.json": "" },
      { programs: { pnpm: "9.0.0" } },
      { checkLockfiles: false },
    );
    expect(row(off.report, "lockfile")).toBeUndefined();
  });

  it("volta and .tool-versions ask too", async () => {
    const { report } = await run(
      {
        "package.json": JSON.stringify({ volta: { node: "18.20.2", npm: "10.5.0" } }),
        ".tool-versions": "nodejs 18.20.2\n# comment\npython 3.12.1\n",
      },
      { programs: { node: "v18.20.2", npm: "10.5.0", python3: "Python 3.12.1" } },
    );
    expect(
      report.rows
        .map((item) => `${item.tool}:${item.source}`)
        .toSorted((x, y) => x.localeCompare(y)),
    ).toEqual([
      "node:.tool-versions",
      "node:package.json volta",
      "npm:package.json volta",
      "python:.tool-versions",
    ]);
    expect(report.rows).toHaveLength(4);
    expect(report.problems).toBe(0);
  });
});

describe("python, rust, go, java", () => {
  it("python: .python-version and requires-python, falling back to `python`", async () => {
    const files = {
      ".python-version": "3.12\n",
      "pyproject.toml": '[project]\nrequires-python = ">=3.10,<3.13"\n',
    };
    const { report, calls } = await run(files, { programs: { python: "Python 3.11.4" } });
    expect(calls).toEqual(["python3 --version", "python --version"]);
    expect(row(report, "python", ".python-version")?.status).toBe("mismatch");
    expect(row(report, "python", "requires-python")?.status).toBe("ok");
  });

  it("rust: a toolchain channel of a version is compared, `stable` only needs rustc", async () => {
    const pinned = await run(
      { "rust-toolchain.toml": '[toolchain]\nchannel = "1.75.0"\n' },
      { programs: { rustc: "rustc 1.74.1 (a28077b28 2024-02-28)" } },
    );
    expect(pinned.report.rows[0]).toMatchObject({
      tool: "rustc",
      status: "mismatch",
      installed: "1.74.1",
    });
    const symbolic = await run(
      { "rust-toolchain": "stable\n", "Cargo.toml": '[package]\nrust-version = "1.70"\n' },
      { programs: { rustc: "rustc 1.75.0" } },
    );
    expect(symbolic.report.rows.map((item) => item.status)).toEqual(["ok", "ok"]);
    expect(symbolic.report.rows[0]?.note).toMatch(/Cannot compare/u);
  });

  it("go: go.mod's go line is a minimum, toolchain is exact", async () => {
    const files = { "go.mod": "module x\n\ngo 1.21\ntoolchain go1.21.5\n" };
    const { report } = await run(files, { programs: { go: "go version go1.22.1 darwin/arm64" } });
    expect(row(report, "go", "go.mod go")?.status).toBe("ok");
    expect(row(report, "go", "toolchain")?.status).toBe("mismatch");
  });

  it("java: reads java -version, 1.8 is 8, build files are minimums", async () => {
    const files = {
      ".java-version": "17\n",
      "pom.xml":
        "<project><properties><maven.compiler.release>11</maven.compiler.release></properties></project>",
    };
    const { report } = await run(files, {
      programs: { java: 'openjdk version "17.0.9" 2023-10-17' },
    });
    expect(report.rows.map((item) => item.status)).toEqual(["ok", "ok"]);
    const old = await run(
      { ".java-version": "1.8\n" },
      { programs: { java: 'java version "1.8.0_292"' } },
    );
    expect(old.report.rows[0]).toMatchObject({ wanted: "8", installed: "8.0", status: "ok" });
  });
});

describe("docker and listed tools", () => {
  const files = { Dockerfile: "FROM node\n" };

  it("docker with no daemon is a mismatch with a start command for the platform", async () => {
    const down = await run(files, {
      programs: { docker: "Docker version 24.0.7" },
      daemon: { code: 1, output: "Cannot connect to the Docker daemon" },
    });
    expect(down.report.rows[0]).toMatchObject({ status: "mismatch" });
    expect(down.report.rows[0]?.hints).toEqual([{ manager: "open", command: "open -a Docker" }]);
    const linux = await run(files, {
      programs: { docker: "Docker version 24.0.7" },
      platform: "linux",
    });
    expect(linux.report.rows[0]?.hints[0]?.command).toBe("sudo systemctl start docker");
  });

  it("dockerDaemon off never asks the daemon", async () => {
    const { report, calls } = await run(
      files,
      { programs: { docker: "Docker version 24.0.7" } },
      { dockerDaemon: false },
    );
    expect(report.rows[0]?.status).toBe("ok");
    expect(calls).toEqual(["docker --version"]);
  });

  it("settings list more tools, with their own version flags", async () => {
    const { report, calls } = await run(
      {},
      {
        programs: {
          jq: "jq-1.7.1",
          kubectl: "Client Version: v1.28.3",
          terraform: "Terraform v1.5.7",
        },
      },
      {
        tools: ["jq >=1.6", "kubectl >=1.29", "terraform ~1.5", "missing-cli"],
        versionFlags: ["kubectl=version"],
      },
    );
    expect(calls).toContain("kubectl version");
    expect(report.rows.map((item) => `${item.tool}:${item.status}`)).toEqual([
      "jq:ok",
      "kubectl:mismatch",
      "terraform:ok",
      "missing-cli:missing",
    ]);
    expect(row(report, "missing-cli")?.hints.map((hint) => hint.command)).toContain(
      "brew install missing-cli",
    );
  });

  it("skip silences a group or a program", async () => {
    const { report } = await run(
      { ".nvmrc": "20", Dockerfile: "" },
      { programs: {} },
      { skip: ["node", "docker"] },
    );
    expect(report.rows).toEqual([]);
  });

  it("rejects a tools entry it cannot read", () => {
    expect(() => configuration({ tools: ["jq >=lots"] })).toThrow(/cannot read the version/u);
    expect(() => configuration({ tools: ["bad;name"] })).toThrow(/program name/u);
  });
});
