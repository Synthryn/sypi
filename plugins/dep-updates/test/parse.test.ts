import { afterEach, describe, expect, it } from "vitest";
import { parseCargoAudit, parseNpmAudit, parsePnpmAudit, parseYarnAudit } from "../src/audit.ts";
import { declared, latestOf, locked } from "../src/cargo.ts";
import { linkOf, repositoryPage } from "../src/links.ts";
import { objects, parseCargo, parseGo, parseNode, parsePython, parseYarn } from "../src/parse.ts";
import { jumpOf } from "../src/semver.ts";
import { cleanup, NPM_AUDIT, NPM_OUTDATED, project } from "./helpers.ts";

afterEach(cleanup);
const names = (items: readonly { name: string; jump: string }[] | undefined) =>
  items?.map((item) => `${item.name}:${item.jump}`);

describe("jumpOf", () => {
  it("names the biggest part that moved, and nothing for no step forward or a non-version", () => {
    expect(jumpOf("1.2.3", "2.0.0")).toBe("major");
    expect(jumpOf("1.2.3", "1.3.0")).toBe("minor");
    expect(jumpOf("1.2.3", "1.2.4")).toBe("patch");
    expect(jumpOf("v1.2.3", "v1.2.4")).toBe("patch");
    expect(jumpOf("1.2.3.4", "1.2.3.5")).toBe("patch");
    expect(jumpOf("2.0.0", "1.9.9")).toBe("");
    expect(jumpOf("1.0.0", "1.0.0")).toBe("");
    expect(jumpOf("git+https://x", "1.0.0")).toBe("");
    expect(jumpOf("1.0.0", "*")).toBe("");
  });
});

describe("outdated parsers", () => {
  it("npm and pnpm: wanted and latest, dev dependencies, and a package that is not installed is skipped", () => {
    const parsed = parseNode(NPM_OUTDATED);
    expect(names(parsed)).toEqual([
      "lodash:patch",
      "react:major",
      "vitest:major",
      "@scope/pkg:minor",
    ]);
    expect(parsed?.find((item) => item.name === "vitest")).toMatchObject({
      current: "2.0.0",
      wanted: "2.1.9",
      latest: "3.2.0",
      kind: "dev",
    });
    expect(parseNode(JSON.stringify({ gone: { wanted: "1.0.0", latest: "1.0.0" } }))).toEqual([]);
    expect(parseNode('{"error":{"code":"E404","summary":"not found"}}')).toBeUndefined();
    expect(parseNode("npm ERR! boom")).toBeUndefined();
    const pnpm = JSON.stringify({
      zod: {
        current: "3.0.0",
        latest: "3.1.0",
        wanted: "3.0.5",
        dependencyType: "devDependencies",
      },
    });
    expect(parseNode(pnpm)?.[0]).toMatchObject({ kind: "dev", jump: "minor", wanted: "3.0.5" });
  });

  it("yarn classic: the table line, with the package page it names", () => {
    const output = [
      '{"type":"info","data":"Color legend"}',
      JSON.stringify({
        type: "table",
        data: {
          head: ["Package", "Current", "Wanted", "Latest", "Package Type", "URL"],
          body: [
            [
              "left-pad",
              "1.0.0",
              "1.1.0",
              "2.0.0",
              "devDependencies",
              "https://example.test/left-pad",
            ],
          ],
        },
      }),
    ].join("\n");
    expect(parseYarn(output)).toMatchObject([
      { name: "left-pad", jump: "major", kind: "dev", link: "https://example.test/left-pad" },
    ]);
    expect(parseYarn('{"type":"info","data":"x"}')).toEqual([]);
    expect(parseYarn("error Command failed")).toBeUndefined();
  });

  it("pip: latest_version only, so wanted is empty", () => {
    const output = JSON.stringify([
      { name: "requests", version: "2.28.0", latest_version: "2.32.3", latest_filetype: "wheel" },
      { name: "uptodate", version: "1.0", latest_version: "1.0" },
    ]);
    expect(parsePython(output)).toMatchObject([
      { name: "requests", current: "2.28.0", latest: "2.32.3", jump: "minor" },
    ]);
    expect(parsePython("not json")).toBeUndefined();
  });

  it("go: concatenated module objects; the main module and indirect ones are left out by default", () => {
    const output = [
      '{"Path":"example.com/app","Main":true,"Version":""}',
      '{"Path":"github.com/a/b","Version":"v1.2.0","Update":{"Path":"github.com/a/b","Version":"v1.4.1"}}',
      '{"Path":"github.com/c/d","Version":"v0.1.0","Indirect":true,"Update":{"Version":"v0.2.0"}}',
      '{"Path":"github.com/e/f","Version":"v2.0.0"}',
    ].join("\n");
    expect(names(parseGo(output, true))).toEqual(["github.com/a/b:minor"]);
    expect(names(parseGo(output, false))).toEqual(["github.com/a/b:minor", "github.com/c/d:minor"]);
    expect(parseGo(output, false)?.[1]?.kind).toBe("indirect");
    expect(objects('{"a":"}{","b":{"c":1}}{"d":2}')).toEqual([{ a: "}{", b: { c: 1 } }, { d: 2 }]);
  });

  it("cargo outdated: project, compat and latest, and dev dependencies", () => {
    const output = JSON.stringify({
      crate_name: "app",
      dependencies: [
        { name: "serde", project: "1.0.100", compat: "1.0.210", latest: "1.0.210", kind: "Normal" },
        { name: "tokio", project: "0.2.0", compat: "---", latest: "1.40.0", kind: "Development" },
        { name: "removed", project: "1.0.0", compat: "---", latest: "---", kind: "Normal" },
      ],
    });
    expect(parseCargo(output)).toMatchObject([
      { name: "serde", jump: "patch" },
      { name: "tokio", jump: "major", kind: "dev", wanted: "---" },
    ]);
  });
});

describe("audit parsers", () => {
  it("npm: one advisory per via object, by package", () => {
    const found = parseNpmAudit(NPM_AUDIT);
    expect(found?.get("lodash")).toEqual([
      {
        severity: "high",
        title: "Prototype Pollution in lodash",
        url: "https://example.test/GHSA-1",
      },
    ]);
    const transitive = parseNpmAudit(
      JSON.stringify({ vulnerabilities: { app: { severity: "low", via: ["lodash"] } } }),
    );
    expect(transitive?.get("app")?.[0]).toMatchObject({ severity: "low", title: "through lodash" });
    expect(parseNpmAudit("oops")).toBeUndefined();
  });

  it("pnpm, yarn and cargo audit shapes", () => {
    const pnpm = JSON.stringify({
      advisories: {
        "1": { module_name: "ws", severity: "critical", title: "DoS", url: "https://x/1" },
      },
    });
    expect(parsePnpmAudit(pnpm)?.get("ws")?.[0]?.severity).toBe("critical");
    const yarn = JSON.stringify({
      type: "auditAdvisory",
      data: { advisory: { module_name: "ws", severity: "high", title: "DoS", url: "https://x/1" } },
    });
    expect(parseYarnAudit(`${yarn}\n{"type":"auditSummary","data":{}}`)?.get("ws")).toHaveLength(1);
    const cargo = JSON.stringify({
      vulnerabilities: {
        list: [
          {
            advisory: { id: "RUSTSEC-2024-0001", title: "Bad" },
            package: { name: "time", version: "0.1.0" },
          },
        ],
      },
    });
    expect(parseCargoAudit(cargo)?.get("time")?.[0]).toEqual({
      severity: "unknown",
      title: "RUSTSEC-2024-0001 Bad",
      url: "https://rustsec.org/advisories/RUSTSEC-2024-0001",
    });
  });
});

describe("Cargo files", () => {
  const toml = [
    "[package]",
    'name = "app"',
    "[dependencies]",
    'serde = "1.0"',
    'tokio = { version = "1.2", features = ["rt"] }',
    'local = { path = "../local" }',
    'renamed = { package = "real-name", version = "0.3" }',
    "[dev-dependencies]",
    'insta = "^1.30" # snapshots',
    "[build-dependencies.cc]",
    'version = "1.0.50"',
    "[target.'cfg(unix)'.dependencies]",
    'libc = "0.2"',
    "[[bin]]",
    'name = "x"',
    'notadep = "9.9"',
  ].join("\n");
  it("reads registry dependencies with their kind; Cargo.lock wins for the current version", () => {
    const { root } = project({
      "Cargo.toml": toml,
      "Cargo.lock": [
        '[[package]]\nname = "serde"\nversion = "1.0.150"',
        '[[package]]\nname = "serde"\nversion = "1.0.100"',
      ].join("\n\n"),
    });
    const found = declared(root);
    expect(found.map((crate) => `${crate.name}@${crate.current}/${crate.kind}`).toSorted()).toEqual(
      [
        "cc@1.0.50/build",
        "insta@1.30/dev",
        "libc@0.2/",
        "real-name@0.3/",
        "serde@1.0.150/",
        "tokio@1.2/",
      ],
    );
    expect(locked('[[package]]\nname = "a"\nversion = "2.0.0"').get("a")).toBe("2.0.0");
  });
  it("finds the newest version in a crates.io body that was cut short", () => {
    const body =
      '{"categories":[],"crate":{"id":"serde","max_version":"1.0.215","max_stable_version":"1.0.214","newest_version":"1.0.215","descr';
    expect(latestOf(body)).toBe("1.0.214");
    expect(latestOf('{"crate":{"max_version":"2.0.0-rc.1"}}')).toBe("2.0.0-rc.1");
    expect(latestOf("<html>")).toBe("");
  });
});

const behind = (ecosystem: "node" | "cargo" | "python" | "go", name: string, latest = "2.0.0") => ({
  ecosystem,
  name,
  current: "1.0.0",
  wanted: "",
  latest,
  kind: "",
  jump: "major" as const,
  link: "",
  advisories: [],
});

describe("links", () => {
  it("prefers the repository an installed package names, else the registry page of the newest version", () => {
    const { root } = project({
      "node_modules/has-repo/package.json": JSON.stringify({
        repository: { url: "git+https://github.com/o/has-repo.git" },
      }),
    });
    expect(linkOf(behind("node", "has-repo"), root)).toBe("https://github.com/o/has-repo/releases");
    expect(linkOf(behind("node", "other"), root)).toBe(
      "https://www.npmjs.com/package/other/v/2.0.0",
    );
    expect(linkOf(behind("cargo", "serde"), root)).toBe("https://crates.io/crates/serde/2.0.0");
    expect(linkOf(behind("python", "requests"), root)).toBe(
      "https://pypi.org/project/requests/2.0.0/",
    );
    expect(linkOf(behind("go", "github.com/a/b/v2", "v2.1.0"), root)).toBe(
      "https://github.com/a/b/releases/tag/v2.1.0",
    );
    expect(linkOf(behind("go", "golang.org/x/net", "v0.3.0"), root)).toBe(
      "https://pkg.go.dev/golang.org/x/net?tab=versions",
    );
    expect(repositoryPage("github:o/r")).toBe("https://github.com/o/r");
    expect(repositoryPage("o/r")).toBe("https://github.com/o/r");
    expect(repositoryPage("git@gitlab.com:o/r.git")).toBe("https://gitlab.com/o/r");
    expect(repositoryPage("https://example.test/x")).toBe("");
  });
});
