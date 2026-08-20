import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
export const ROUTE_CASES_PATH = join(ROOT, "benchmarks/sytui/routes/route-profile-cases.json");
export const INVENTORY_PATH = join(ROOT, "benchmarks/sytui/routes/terminal-version-inventory.json");
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const DIGEST_PATTERN = /^[a-f0-9]{64}$/u;
const REQUIRED_CELL_IDS = [
  "direct-kitty",
  "direct-iterm2",
  "direct-xterm-vte",
  "windows-conpty",
  "posix-tty",
  "term-dumb",
  "tmux-passthrough-off",
  "tmux-passthrough-on",
  "zellij",
  "screen-4",
  "screen-5",
  "ssh-no-pty",
  "ssh-pty",
  "ssh-shaped",
  "nested-ssh-tmux",
  "color-ansi16",
  "color-ansi256",
  "color-truecolor",
  "theme-dark",
  "theme-light",
  "no-color",
  "os-macos",
  "os-linux",
  "os-windows",
];
const REQUIRED_PROFILE_IDS = ["ansi16", "ansi256", "truecolor-dark", "truecolor-light", "no-color"];
const ALLOWED_STATUS = new Set(["supported", "unsupported"]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireRecord(value, label) {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  return value;
}

function requireString(value, label) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

function requireBoolean(value, label) {
  if (typeof value !== "boolean") throw new Error(`${label} must be a boolean`);
  return value;
}

function requireArray(value, label) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${label} must be a non-empty array`);
  }
  return value;
}

function readJson(path, label) {
  if (!existsSync(path)) throw new Error(`${label} is missing at ${path}`);
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${label} is malformed: ${detail}`, { cause: error });
  }
}

function validateDate(value, label) {
  const date = requireString(value, label);
  if (!DATE_PATTERN.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    throw new Error(`${label} must be an ISO calendar date`);
  }
  return date;
}

function validateInventory(inventory) {
  requireRecord(inventory, "terminal inventory");
  if (inventory.schemaVersion !== 1) throw new Error("terminal inventory schemaVersion must be 1");
  requireString(inventory.inventoryRevision, "terminal inventory inventoryRevision");
  const testDate = validateDate(inventory.testDate, "terminal inventory testDate");
  const host = requireRecord(inventory.host, "terminal inventory host");
  requireString(host.id, "terminal inventory host id");
  requireString(host.platform, "terminal inventory host platform");
  requireString(host.architecture, "terminal inventory host architecture");
  requireString(host.osVersion, "terminal inventory host osVersion");
  requireString(host.source, "terminal inventory host source");
  requireBoolean(host.routeObserved, "terminal inventory host routeObserved");
  requireBoolean(host.ptyObserved, "terminal inventory host ptyObserved");
  if (host.availability !== "installed" && host.availability !== "unavailable") {
    throw new Error("terminal inventory host availability is invalid");
  }
  if (host.routeObserved && host.availability !== "installed") {
    throw new Error("unavailable terminal inventory host cannot have route evidence");
  }
  if (host.ptyObserved && !host.routeObserved) {
    throw new Error("terminal inventory host PTY evidence requires route evidence");
  }
  requireString(host.nextCommand, "terminal inventory host nextCommand");

  const runtime = requireRecord(inventory.runtime, "terminal inventory runtime");
  requireString(runtime.node, "terminal inventory runtime node");
  requireString(runtime.source, "terminal inventory runtime source");
  requireBoolean(runtime.routeObserved, "terminal inventory runtime routeObserved");

  const hosts =
    inventory.hosts === undefined ? [] : requireArray(inventory.hosts, "terminal inventory hosts");
  const programs = requireArray(inventory.programs, "terminal inventory programs");
  const ids = new Set([host.id]);
  for (const candidate of [...hosts, ...programs]) {
    const entry = requireRecord(candidate, "terminal inventory entry");
    const id = requireString(entry.id, "terminal inventory entry id");
    if (ids.has(id)) throw new Error(`terminal inventory entry id is duplicated: ${id}`);
    ids.add(id);
    requireString(entry.source, `terminal inventory ${id} source`);
    requireString(entry.nextCommand, `terminal inventory ${id} nextCommand`);
    requireString(entry.version ?? entry.osVersion, `terminal inventory ${id} version`);
    requireBoolean(entry.routeObserved, `terminal inventory ${id} routeObserved`);
    if (entry.availability !== "installed" && entry.availability !== "unavailable") {
      throw new Error(`terminal inventory ${id} availability is invalid`);
    }
    if (entry.routeObserved && entry.availability !== "installed") {
      throw new Error(`unavailable inventory entry ${id} cannot have route evidence`);
    }
  }
  return { host, hosts, programs, testDate };
}

function validateProfile(profile, index) {
  const value = requireRecord(profile, `profile ${index}`);
  requireString(value.id, `profile ${index} id`);
  requireString(value.colorMode, `profile ${index} colorMode`);
  requireString(value.theme, `profile ${index} theme`);
  requireBoolean(value.noColor, `profile ${index} noColor`);
}

function validateCell(cell, index, profiles, inventoryIds, testDate) {
  const value = requireRecord(cell, `route cell ${index}`);
  const id = requireString(value.id, `route cell ${index} id`);
  requireString(value.kind, `route cell ${id} kind`);
  requireString(value.label, `route cell ${id} label`);
  const inventoryId = requireString(value.inventoryId, `route cell ${id} inventoryId`);
  if (!inventoryIds.has(inventoryId))
    throw new Error(`route cell ${id} references unknown inventory ${inventoryId}`);
  const profileId = requireString(value.profileId, `route cell ${id} profileId`);
  const profile = profiles.get(profileId);
  if (profile === undefined)
    throw new Error(`route cell ${id} references unknown profile ${profileId}`);
  const configuration = requireRecord(value.configuration, `route cell ${id} configuration`);
  if (configuration.noColor !== undefined && configuration.noColor !== profile.noColor) {
    throw new Error(`route cell ${id} noColor does not match profile ${profileId}`);
  }
  if (configuration.colorMode !== undefined && configuration.colorMode !== profile.colorMode) {
    throw new Error(`route cell ${id} colorMode does not match profile ${profileId}`);
  }
  if (configuration.theme !== undefined && configuration.theme !== profile.theme) {
    throw new Error(`route cell ${id} theme does not match profile ${profileId}`);
  }
  const topology = requireArray(value.routeTopology, `route cell ${id} routeTopology`);
  topology.forEach((hop, hopIndex) =>
    requireString(hop, `route cell ${id} routeTopology[${hopIndex}]`),
  );
  const status = requireString(value.status, `route cell ${id} status`);
  if (!ALLOWED_STATUS.has(status)) throw new Error(`route cell ${id} status is invalid: ${status}`);
  requireString(value.nextCommand, `route cell ${id} nextCommand`);
  if (status === "unsupported") {
    requireString(value.reason, `route cell ${id} reason`);
    if (value.evidence !== undefined) {
      const evidence = requireRecord(value.evidence, `route cell ${id} evidence`);
      requireString(evidence.kind, `route cell ${id} evidence kind`);
      requireString(evidence.source, `route cell ${id} evidence source`);
      requireBoolean(evidence.routeObserved, `route cell ${id} evidence routeObserved`);
      validateDate(evidence.observedAt ?? testDate, `route cell ${id} evidence observedAt`);
      if (evidence.routeObserved)
        throw new Error(`unsupported route cell ${id} has route evidence`);
    }
  } else {
    const evidence = requireRecord(value.evidence, `route cell ${id} evidence`);
    requireString(evidence.kind, `route cell ${id} evidence kind`);
    requireString(evidence.source, `route cell ${id} evidence source`);
    requireBoolean(evidence.routeObserved, `route cell ${id} evidence routeObserved`);
    validateDate(evidence.observedAt ?? testDate, `route cell ${id} evidence observedAt`);
    if (evidence.kind === "inventory-only") {
      throw new Error(`supported route cell ${id} cannot use inventory-only evidence`);
    }
    if (!evidence.routeObserved) {
      const isPlainFloor =
        value.kind === "fallback" &&
        configuration.pty === false &&
        configuration.term === "dumb" &&
        evidence.kind === "encoder-session";
      if (!isPlainFloor) {
        throw new Error(`supported route cell ${id} lacks physical route evidence`);
      }
    }
  }
  return id;
}

export function loadRouteLab(options = {}) {
  const casesPath = options.casesPath ?? ROUTE_CASES_PATH;
  const inventoryPath = options.inventoryPath ?? INVENTORY_PATH;
  const cases = readJson(casesPath, "route profile cases");
  const inventory = readJson(inventoryPath, "terminal version inventory");
  return {
    cases,
    inventory,
    casesPath,
    inventoryPath,
    fixtureDigest: createHash("sha256")
      .update(readFileSync(casesPath))
      .update(readFileSync(inventoryPath))
      .digest("hex"),
  };
}

export function validateRouteLab(lab) {
  const cases = requireRecord(lab.cases, "route profile cases");
  const inventoryResult = validateInventory(lab.inventory);
  if (cases.schemaVersion !== 1) throw new Error("route profile cases schemaVersion must be 1");
  requireString(cases.contractRevision, "route profile cases contractRevision");
  requireString(cases.matrixRevision, "route profile cases matrixRevision");
  const testDate = validateDate(cases.testDate, "route profile cases testDate");
  if (testDate !== inventoryResult.testDate)
    throw new Error("route and inventory test dates differ");
  const policy = requireRecord(cases.evidencePolicy, "route profile cases evidencePolicy");
  requireBoolean(policy.physicalRouteRequired, "evidencePolicy physicalRouteRequired");
  requireBoolean(
    policy.identityIsNotCapabilityEvidence,
    "evidencePolicy identityIsNotCapabilityEvidence",
  );
  requireBoolean(
    policy.unsupportedNeedsReasonAndNextCommand,
    "evidencePolicy unsupportedNeedsReasonAndNextCommand",
  );
  requireString(policy.silenceState, "evidencePolicy silenceState");

  const profiles = requireArray(cases.profiles, "route profile cases profiles");
  const profileIds = new Map();
  profiles.forEach((profile, index) => {
    validateProfile(profile, index);
    if (profileIds.has(profile.id)) throw new Error(`profile id is duplicated: ${profile.id}`);
    profileIds.set(profile.id, profile);
  });
  const missingProfiles = REQUIRED_PROFILE_IDS.filter((id) => !profileIds.has(id));
  const extraProfiles = [...profileIds.keys()].filter((id) => !REQUIRED_PROFILE_IDS.includes(id));
  if (missingProfiles.length > 0)
    throw new Error(`route profile cases are missing profiles: ${missingProfiles.join(", ")}`);
  if (extraProfiles.length > 0)
    throw new Error(`route profile cases contain undeclared profiles: ${extraProfiles.join(", ")}`);
  const inventoryIds = new Set([
    inventoryResult.host.id,
    ...inventoryResult.hosts.map((entry) => entry.id),
    ...inventoryResult.programs.map((entry) => entry.id),
  ]);
  const cells = requireArray(cases.cells, "route profile cases cells");
  const cellIds = new Set();
  cells.forEach((cell, index) => {
    const id = validateCell(cell, index, profileIds, inventoryIds, testDate);
    if (cellIds.has(id)) throw new Error(`route cell id is duplicated: ${id}`);
    cellIds.add(id);
  });
  const missing = REQUIRED_CELL_IDS.filter((id) => !cellIds.has(id));
  const extra = [...cellIds].filter((id) => !REQUIRED_CELL_IDS.includes(id));
  if (missing.length > 0)
    throw new Error(`route profile cases are missing cells: ${missing.join(", ")}`);
  if (extra.length > 0)
    throw new Error(`route profile cases contain undeclared cells: ${extra.join(", ")}`);
  if (lab.fixtureDigest !== undefined && !DIGEST_PATTERN.test(lab.fixtureDigest)) {
    throw new Error("route profile fixtureDigest must be a SHA-256 digest");
  }
  return {
    cases,
    inventory: lab.inventory,
    fixtureDigest: lab.fixtureDigest ?? null,
    profiles,
    cells,
    testDate,
    inventoryResult,
  };
}

function inventoryEntry(inventory, id) {
  if (inventory.host.id === id) return inventory.host;
  const host = inventory.hosts?.find((candidate) => candidate.id === id);
  if (host !== undefined) return host;
  const program = inventory.programs.find((candidate) => candidate.id === id);
  if (program !== undefined) return program;
  throw new Error(`inventory entry is missing: ${id}`);
}

function evidenceForCell(cell, inventory, testDate) {
  const entry = inventoryEntry(inventory, cell.inventoryId);
  if (cell.evidence !== undefined) {
    return {
      ...cell.evidence,
      observedAt: cell.evidence.observedAt ?? testDate,
      inventoryId: cell.inventoryId,
    };
  }
  return {
    kind: "inventory-only",
    source: entry.source,
    observedAt: testDate,
    inventoryId: cell.inventoryId,
    routeObserved: entry.routeObserved,
    summary: `${entry.id} inventory was observed without opening the claimed route`,
  };
}

function versionsForCell(cell, inventory) {
  const entry = inventoryEntry(inventory, cell.inventoryId);
  return {
    host: `${inventory.host.platform} ${inventory.host.architecture} ${inventory.host.osVersion}`,
    routePeer: entry.version ?? entry.osVersion ?? "unavailable",
    routePeerAvailability:
      entry.availability ?? (entry.routeObserved ? "installed" : "unavailable"),
    routePeerSource: entry.source,
  };
}

function cellMarkdownRow(cell, inventory, testDate) {
  const entry = inventoryEntry(inventory, cell.inventoryId);
  const evidence = evidenceForCell(cell, inventory, testDate);
  const route = evidence.routeObserved ? "yes" : "no";
  return `| ${cell.id} | ${entry.id} | ${entry.version ?? entry.osVersion ?? "unavailable"} | ${entry.availability ?? "observed"} | ${route} | ${evidence.kind} |`;
}

function unsupportedMarkdownRow(cell, inventory, testDate) {
  const evidence = evidenceForCell(cell, inventory, testDate);
  return `| ${cell.id} | ${cell.label} | ${evidence.kind} | ${evidence.source} | ${evidence.routeObserved ? "yes" : "no"} | ${cell.reason} | ${cell.nextCommand} |`;
}

export function buildArtifacts(lab) {
  const validated = validateRouteLab(lab);
  const { cases, inventory, cells, profiles, testDate } = validated;
  const matrixCells = cells.map((cell) => {
    const evidence = evidenceForCell(cell, inventory, testDate);
    return {
      id: cell.id,
      kind: cell.kind,
      label: cell.label,
      status: cell.status,
      profileId: cell.profileId,
      configuration: cell.configuration,
      routeTopology: cell.routeTopology,
      versions: versionsForCell(cell, inventory),
      evidence,
      reason: cell.reason,
      nextCommand: cell.nextCommand,
    };
  });
  const unsupported = matrixCells.filter((cell) => cell.status === "unsupported");
  const supported = matrixCells.filter((cell) => cell.status === "supported");
  const matrix = {
    schemaVersion: 1,
    ticket: "P4-01",
    contractRevision: cases.contractRevision,
    matrixRevision: cases.matrixRevision,
    testDate,
    evidenceKind: "route/multiplexer",
    fixtureDigest: lab.fixtureDigest,
    policy: cases.evidencePolicy,
    profiles,
    cells: matrixCells,
    summary: {
      totalCells: matrixCells.length,
      supportedCells: supported.length,
      unsupportedCells: unsupported.length,
      physicalRouteClaims: matrixCells.filter((cell) => cell.evidence.routeObserved).length,
    },
  };
  const inventoryMarkdown = [
    "# P4-01 terminal version inventory",
    "",
    `Test date: ${testDate}`,
    "",
    "This is a static host inventory. A program version does not authorize a terminal capability; route evidence requires an opened PTY or ConPTY topology.",
    "",
    "## Host",
    "",
    `- id: ${inventory.host.id}`,
    `- platform: ${inventory.host.platform}`,
    `- architecture: ${inventory.host.architecture}`,
    `- OS: ${inventory.host.osVersion}`,
    `- availability: ${inventory.host.availability}`,
    `- route observed: ${inventory.host.routeObserved ? "yes" : "no"}`,
    `- PTY observed: ${inventory.host.ptyObserved ? "yes" : "no"}`,
    `- source: ${inventory.host.source}`,
    `- next command: ${inventory.host.nextCommand}`,
    "",
    "## Other hosts",
    "",
    "| inventory id | platform | architecture | OS version | availability | route observed | source | next command |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...inventory.hosts.map(
      (host) =>
        `| ${host.id} | ${host.platform} | ${host.architecture} | ${host.osVersion} | ${host.availability} | ${host.routeObserved ? "yes" : "no"} | ${host.source} | ${host.nextCommand} |`,
    ),
    "",
    "## Runtime",
    "",
    `- Node: ${inventory.runtime.node}`,
    `- source: ${inventory.runtime.source}`,
    `- route observed: ${inventory.runtime.routeObserved ? "yes" : "no"}`,
    "",
    "## Programs",
    "",
    "| route peer | inventory id | version | availability | route observed | evidence kind |",
    "| --- | --- | --- | --- | --- | --- |",
    ...inventory.programs.map((program) => {
      const route = program.routeObserved ? "yes" : "no";
      return `| ${program.family} | ${program.id} | ${program.version} | ${program.availability} | ${route} | host inventory |`;
    }),
    "",
    "## Cell references",
    "",
    "| cell | inventory id | version | availability | route observed | evidence kind |",
    "| --- | --- | --- | --- | --- | --- |",
    ...cells.map((cell) => cellMarkdownRow(cell, inventory, testDate)),
    "",
    "All rows with `route observed: no` remain diagnostics and cannot support a physical terminal claim.",
    "",
  ].join("\n");
  const unsupportedMarkdown = [
    "# P4-01 unsupported cells",
    "",
    `Test date: ${testDate}`,
    "",
    "No physical terminal route was opened by this deterministic gate. Unsupported cells are intentionally retained so later route workers can replace them with evidence without turning inventory into a capability claim.",
    "",
    "| cell | label | evidence kind | evidence source | route observed | reason | next command |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...cells
      .filter((cell) => cell.status === "unsupported")
      .map((cell) => unsupportedMarkdownRow(cell, inventory, testDate)),
    "",
    `Supported fallback cells: ${supported.map((cell) => cell.id).join(", ") || "none"}`,
    "",
  ].join("\n");
  return {
    "route-profile-matrix.json": `${JSON.stringify(matrix, null, 2)}\n`,
    "terminal-version-inventory.md": inventoryMarkdown,
    "unsupported-cells.md": unsupportedMarkdown,
  };
}

function writeOne(path, content) {
  const parent = dirname(path);
  mkdirSync(parent, { recursive: true });
  const temporary = mkdtempSync(join(parent, `.${basename(path)}.tmp-`));
  const temporaryFile = join(temporary, basename(path));
  try {
    writeFileSync(temporaryFile, content);
    renameSync(temporaryFile, path);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

export function writeArtifacts(outputDirectory, artifacts) {
  mkdirSync(outputDirectory, { recursive: true });
  for (const [name, content] of Object.entries(artifacts))
    writeOne(join(outputDirectory, name), content);
}
