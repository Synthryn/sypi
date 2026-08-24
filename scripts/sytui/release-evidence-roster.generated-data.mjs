// @generated data release evidence mandatory roster

import { createHash } from "node:crypto";

const RAW_ROSTER = {
  version: "sytui.release-evidence:1",
  fixtureDigest: "50006dc33967a320df2380762fb9403c25bf97aa4173641067f0b3a669acb680",
  runtimes: ["node-22", "node-24"],
  cases: [
    {
      id: "terminal-darwin-arm64-pty",
      matrix: "terminal",
      kind: "physical-route",
      coverage: "terminal-route",
      platform: "darwin",
      architecture: "arm64",
      route: "posix-pty",
    },
    {
      id: "terminal-linux-x64-pty",
      matrix: "terminal",
      kind: "physical-route",
      coverage: "terminal-color",
      platform: "linux",
      architecture: "x64",
      route: "posix-pty",
    },
    {
      id: "terminal-windows-x64-conpty",
      matrix: "terminal",
      kind: "physical-route",
      coverage: "terminal-brand",
      platform: "win32",
      architecture: "x64",
      route: "conpty",
    },
    {
      id: "terminal-darwin-arm64-tmux",
      matrix: "terminal",
      kind: "physical-route",
      coverage: "terminal-route",
      platform: "darwin",
      architecture: "arm64",
      route: "tmux",
    },
    {
      id: "terminal-linux-x64-zellij",
      matrix: "terminal",
      kind: "physical-route",
      coverage: "terminal-route",
      platform: "linux",
      architecture: "x64",
      route: "zellij",
    },
    {
      id: "terminal-linux-x64-screen",
      matrix: "terminal",
      kind: "physical-route",
      coverage: "terminal-route",
      platform: "linux",
      architecture: "x64",
      route: "screen",
    },
    {
      id: "accessibility-pty-bridge-free",
      matrix: "accessibility",
      kind: "bridge-free-pty",
      coverage: "accessibility-tree",
    },
    {
      id: "accessibility-native-bridge",
      matrix: "accessibility",
      kind: "native-bridge",
      coverage: "accessibility-screenshot",
    },
    {
      id: "install-no-hooks",
      matrix: "install",
      kind: "manifest-audit",
      coverage: "install-audit",
    },
    {
      id: "install-hook-rejection",
      matrix: "install",
      kind: "manifest-negative",
      coverage: "install-refusal",
    },
    {
      id: "accessibility-profile",
      matrix: "accessibility",
      kind: "native-bridge",
      coverage: "accessibility-profile",
    },
    {
      id: "install-upgrade-recovery",
      matrix: "install",
      kind: "upgrade-recovery",
      coverage: "install-upgrade-recovery",
    },
    {
      id: "install-packed-install",
      matrix: "install",
      kind: "packed-install",
      coverage: "install-packed-install",
    },
    {
      id: "terminal-linux-x64-ssh",
      matrix: "terminal",
      kind: "physical-route",
      coverage: "terminal-route",
      platform: "linux",
      architecture: "x64",
      route: "ssh",
    },
    {
      id: "terminal-linux-x64-proxy",
      matrix: "terminal",
      kind: "physical-route",
      coverage: "terminal-route",
      platform: "linux",
      architecture: "x64",
      route: "proxy",
    },
    {
      id: "terminal-linux-x64-suspend",
      matrix: "terminal",
      kind: "physical-route",
      coverage: "terminal-route",
      platform: "linux",
      architecture: "x64",
      route: "suspend",
    },
  ],
};

function freeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

const roster = freeze(RAW_ROSTER);
const physical = roster.cases.filter((item) => item.matrix === "terminal");
const allCaseIds = roster.cases.map((item) => item.id);
const coverage = Object.fromEntries(
  [...new Set(roster.cases.map((item) => item.coverage))].map((name) => [
    name,
    roster.cases.filter((item) => item.coverage === name).map((item) => item.id),
  ]),
);
coverage["node-22"] = allCaseIds;
coverage["node-24"] = allCaseIds;

export const RELEASE_EVIDENCE_ROSTER = roster;
export const RELEASE_EVIDENCE_ROSTER_VERSION = roster.version;
export const RELEASE_EVIDENCE_FIXTURE_DIGEST = roster.fixtureDigest;
export const RELEASE_EVIDENCE_NODE_RUNTIMES = roster.runtimes;
export const RELEASE_EVIDENCE_ROSTER_CASES = roster.cases;
export const RELEASE_EVIDENCE_PHYSICAL_CASES = freeze(physical);
export const RELEASE_EVIDENCE_ROSTER_COVERAGE = freeze(coverage);
export const RELEASE_EVIDENCE_ROSTER_DIGEST = createDigest(roster);

function createDigest(value) {
  return createHash("sha256").update(canonicalize(value)).digest("hex");
}
