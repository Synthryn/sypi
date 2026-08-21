#!/usr/bin/env node

import { dirname, resolve } from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const TICKET = "P5-03";
const SCHEMA_VERSION = 1;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const CANDIDATE_IDS = Object.freeze(["release-candidate-1", "release-candidate-2"]);
const REQUIRED_TIERS = Object.freeze(["A", "B", "C"]);
const DEFECT_CLASSES = Object.freeze([
  "correctness",
  "restoration",
  "security",
  "accessibility-claim",
  "packaging",
  "data-loss",
]);
const DEFECT_STATUSES = new Set(["open", "reopened", "resolved", "closed"]);
const ACTIVE_DEFECT_STATUSES = new Set(["open", "reopened"]);
const TRUSTED_MANIFEST = JSON.parse(
  readFileSync(new URL("../../spec/sytui/manifest.json", import.meta.url), "utf8"),
);

if (
  !isRecord(TRUSTED_MANIFEST) ||
  stringValue(TRUSTED_MANIFEST.contractId) === null ||
  stringValue(TRUSTED_MANIFEST.revision) === null ||
  !SHA256_PATTERN.test(String(TRUSTED_MANIFEST.manifestDigest)) ||
  !SHA256_PATTERN.test(String(TRUSTED_MANIFEST.semanticHash))
) {
  throw new Error("p5-03: trusted SyTUI manifest identity is invalid");
}

const TRUSTED_CONTRACT_ID = TRUSTED_MANIFEST.contractId;
const TRUSTED_CONTRACT_REVISION = TRUSTED_MANIFEST.revision;
const TRUSTED_MANIFEST_DIGEST = TRUSTED_MANIFEST.manifestDigest;
const TRUSTED_SEMANTIC_HASH = TRUSTED_MANIFEST.semanticHash;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stringValue(value) {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function severityValue(value) {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 3) {
    return value;
  }
  if (typeof value !== "string") return null;
  const match = /^(?:s|severity-)?([0-3])$/u.exec(value.toLowerCase());
  return match === null ? null : Number(match[1]);
}

function blocker(code, detail, remedy, candidateId = null) {
  return { code, detail, remedy, candidateId };
}

function evaluateContractIdentity(candidate, candidateId, blockers) {
  const identity = [
    [
      "CONTRACT_ID_MISMATCH",
      "contractId",
      TRUSTED_CONTRACT_ID,
      "the candidate does not identify the trusted SyTUI contract",
      `bind the candidate to contract ${TRUSTED_CONTRACT_ID}`,
    ],
    [
      "CONTRACT_REVISION_MISMATCH",
      "contractRevision",
      TRUSTED_CONTRACT_REVISION,
      "the candidate is not bound to the accepted SyTUI contract revision",
      `rebuild the candidate against SyTUI revision ${TRUSTED_CONTRACT_REVISION}`,
    ],
    [
      "CONTRACT_MANIFEST_DIGEST_MISMATCH",
      "manifestDigest",
      TRUSTED_MANIFEST_DIGEST,
      "the candidate manifest digest does not match the trusted SyTUI manifest",
      "regenerate candidate evidence from the current SyTUI manifest",
    ],
    [
      "CONTRACT_SEMANTIC_HASH_MISMATCH",
      "semanticHash",
      TRUSTED_SEMANTIC_HASH,
      "the candidate semantic hash does not match the trusted SyTUI manifest",
      "regenerate candidate evidence from the current SyTUI semantic contract",
    ],
  ];
  for (const [code, field, expected, detail, remedy] of identity) {
    if (candidate[field] !== expected) blockers.push(blocker(code, detail, remedy, candidateId));
  }
  return {
    contractId: candidate.contractId === TRUSTED_CONTRACT_ID ? candidate.contractId : null,
    contractRevision:
      candidate.contractRevision === TRUSTED_CONTRACT_REVISION ? candidate.contractRevision : null,
    manifestDigest:
      candidate.manifestDigest === TRUSTED_MANIFEST_DIGEST ? candidate.manifestDigest : null,
    semanticHash: candidate.semanticHash === TRUSTED_SEMANTIC_HASH ? candidate.semanticHash : null,
  };
}

function statusOfTier(value) {
  if (typeof value === "string") return stringValue(value);
  if (!isRecord(value)) return null;
  return stringValue(value.status);
}

function cellsOfTier(value) {
  if (!isRecord(value)) return [];
  return Array.isArray(value.cells) ? value.cells : [];
}

function evaluateTier(candidate, tier, blockers) {
  const value = candidate.tiers?.[tier];
  const status = statusOfTier(value);
  if (status === null) {
    blockers.push(
      blocker(
        "TIER_STATUS_MISSING",
        `candidate ${candidate.id} is missing Tier ${tier} status`,
        `record a passed Tier ${tier} receipt before rerunning ${TICKET}`,
        candidate.id,
      ),
    );
    return "missing";
  }
  if (status !== "passed") {
    blockers.push(
      blocker(
        "TIER_NOT_PASSED",
        `candidate ${candidate.id} Tier ${tier} status is ${status}`,
        `complete the required Tier ${tier} cells before rerunning ${TICKET}`,
        candidate.id,
      ),
    );
  }
  const cellIds = new Set();
  for (const cell of cellsOfTier(value)) {
    if (!isRecord(cell) || stringValue(cell.id) === null) {
      blockers.push(
        blocker(
          "TIER_CELL_INVALID",
          `candidate ${candidate.id} has an invalid Tier ${tier} cell`,
          `record every Tier ${tier} cell with an id and status`,
          candidate.id,
        ),
      );
      continue;
    }
    if (cellIds.has(cell.id)) {
      blockers.push(
        blocker(
          "TIER_CELL_ID_DUPLICATE",
          `candidate ${candidate.id} repeats Tier ${tier} cell ${cell.id}`,
          `record each Tier ${tier} cell exactly once before rerunning ${TICKET}`,
          candidate.id,
        ),
      );
    } else {
      cellIds.add(cell.id);
    }
    if (cell.status !== "passed") {
      blockers.push(
        blocker(
          "TIER_CELL_NOT_PASSED",
          `candidate ${candidate.id} Tier ${tier} cell ${cell.id} is not passed`,
          `complete or explicitly block Tier ${tier} cell ${cell.id}`,
          candidate.id,
        ),
      );
    }
  }
  return status;
}

function evaluateTierD(candidate, blockers) {
  const value = candidate.tiers?.D;
  if (!Array.isArray(value) || value.length === 0) {
    blockers.push(
      blocker(
        "TIER_D_CELLS_MISSING",
        `candidate ${candidate.id} has no required Tier D support cells`,
        "declare and run the required Tier D support cells before rerunning P5-03",
        candidate.id,
      ),
    );
    return [];
  }
  const cells = [];
  const cellIds = new Set();
  for (const cell of value) {
    if (!isRecord(cell) || stringValue(cell.id) === null) {
      blockers.push(
        blocker(
          "TIER_D_CELL_INVALID",
          `candidate ${candidate.id} has an invalid Tier D support cell`,
          "record every required Tier D cell with an id and status",
          candidate.id,
        ),
      );
      continue;
    }
    if (cellIds.has(cell.id)) {
      blockers.push(
        blocker(
          "TIER_D_CELL_ID_DUPLICATE",
          `candidate ${candidate.id} repeats Tier D support cell ${cell.id}`,
          `record each required Tier D support cell exactly once before rerunning ${TICKET}`,
          candidate.id,
        ),
      );
    } else {
      cellIds.add(cell.id);
    }
    cells.push({ id: cell.id, status: cell.status });
    if (cell.status !== "passed") {
      blockers.push(
        blocker(
          "TIER_D_CELL_NOT_PASSED",
          `candidate ${candidate.id} Tier D cell ${cell.id} is ${String(cell.status)}`,
          `complete the external support cell ${cell.id} before rerunning ${TICKET}`,
          candidate.id,
        ),
      );
    }
  }
  return cells;
}

export function evaluateDefects(defects, candidateId) {
  const blockers = [];
  const counts = { total: 0, active: 0, severity0: 0, severity1: 0 };
  const byClass = Object.fromEntries(DEFECT_CLASSES.map((name) => [name, 0]));
  if (!Array.isArray(defects)) {
    return {
      counts,
      byClass,
      blockers: [
        blocker(
          "DEFECTS_MISSING",
          `candidate ${candidateId} has no defect-severity list`,
          "provide the complete defect-severity report before rerunning P5-03",
          candidateId,
        ),
      ],
    };
  }
  const ids = new Set();
  for (const defect of defects) {
    counts.total += 1;
    if (!isRecord(defect)) {
      blockers.push(
        blocker(
          "DEFECT_INVALID",
          `candidate ${candidateId} contains a non-object defect`,
          "record each defect with id, class, severity, and status",
          candidateId,
        ),
      );
      continue;
    }
    const id = stringValue(defect.id, "defect id");
    const defectClass = stringValue(defect.class, "defect class");
    const severity = severityValue(defect.severity);
    const status = stringValue(defect.status, "defect status");
    if (id === null || ids.has(id)) {
      blockers.push(
        blocker(
          "DEFECT_ID_INVALID",
          `candidate ${candidateId} contains a missing or duplicate defect id`,
          "give every defect a unique stable id within its candidate",
          candidateId,
        ),
      );
    } else {
      ids.add(id);
    }
    if (defectClass === null || !DEFECT_CLASSES.includes(defectClass)) {
      blockers.push(
        blocker(
          "DEFECT_CLASS_INVALID",
          `candidate ${candidateId} defect ${id ?? "<unknown>"} has an unknown class`,
          `use one of: ${DEFECT_CLASSES.join(", ")}`,
          candidateId,
        ),
      );
    } else {
      byClass[defectClass] += 1;
    }
    if (severity === null) {
      blockers.push(
        blocker(
          "DEFECT_SEVERITY_INVALID",
          `candidate ${candidateId} defect ${id ?? "<unknown>"} has an invalid severity`,
          "use severity 0, 1, 2, or 3",
          candidateId,
        ),
      );
    }
    if (status === null || !DEFECT_STATUSES.has(status)) {
      blockers.push(
        blocker(
          "DEFECT_STATUS_INVALID",
          `candidate ${candidateId} defect ${id ?? "<unknown>"} has an invalid status`,
          "use open, reopened, resolved, or closed",
          candidateId,
        ),
      );
    }
    if (severity !== null && status !== null && ACTIVE_DEFECT_STATUSES.has(status)) {
      counts.active += 1;
      if (severity === 0) counts.severity0 += 1;
      if (severity === 1) counts.severity1 += 1;
      if (severity <= 1) {
        blockers.push(
          blocker(
            `DEFECT_SEVERITY_${severity}`,
            `candidate ${candidateId} has active severity-${severity} defect ${id ?? "<unknown>"}`,
            `resolve or explicitly re-evaluate defect ${id ?? "<unknown>"} before rerunning ${TICKET}`,
            candidateId,
          ),
        );
      }
    }
  }
  return { counts, byClass, blockers };
}

function evaluatePrerequisites(prerequisites, blockers) {
  if (!isRecord(prerequisites)) {
    blockers.push(
      blocker(
        "PREREQUISITES_MISSING",
        "independent conformance and external route prerequisites are missing",
        "provide both prerequisite receipts before rerunning P5-03",
      ),
    );
    return {
      independentConformance: { status: "missing", verified: false },
      externalRoutes: { status: "missing", verified: false, cells: 0 },
    };
  }
  const conformance = prerequisites.independentConformance;
  const conformanceVerified =
    isRecord(conformance) &&
    conformance.status === "verified" &&
    conformance.independent === true &&
    stringValue(conformance.reportId, "conformance report id") !== null;
  if (!conformanceVerified) {
    blockers.push(
      blocker(
        "INDEPENDENT_CONFORMANCE_REQUIRED",
        "independent conformance has not been verified",
        "run P5-02 and provide its independent oracle receipt before rerunning P5-03",
      ),
    );
  }
  const routes = prerequisites.externalRoutes;
  const routeCells = isRecord(routes) && Array.isArray(routes.cells) ? routes.cells : [];
  const routeIds = new Set();
  const routeCellsValid = routeCells.every((cell) => {
    if (
      !isRecord(cell) ||
      stringValue(cell.id) === null ||
      stringValue(cell.receiptId) === null ||
      cell.status !== "passed"
    ) {
      return false;
    }
    if (routeIds.has(cell.id)) return false;
    routeIds.add(cell.id);
    return true;
  });
  const routesVerified =
    isRecord(routes) && routes.status === "verified" && routeCells.length > 0 && routeCellsValid;
  if (!routesVerified) {
    blockers.push(
      blocker(
        "EXTERNAL_ROUTES_REQUIRED",
        "external route prerequisites have not been verified",
        "provision and independently receipt the required route cells before rerunning P5-03",
      ),
    );
  }
  return {
    independentConformance: {
      status:
        isRecord(conformance) && typeof conformance.status === "string"
          ? conformance.status
          : "missing",
      verified: conformanceVerified,
    },
    externalRoutes: {
      status: isRecord(routes) && typeof routes.status === "string" ? routes.status : "missing",
      verified: routesVerified,
      cells: routeCells.length,
    },
  };
}

function evaluateCandidate(candidate, blockers) {
  if (!isRecord(candidate)) {
    blockers.push(
      blocker(
        "CANDIDATE_INVALID",
        "release candidate receipt is not an object",
        "provide a complete release candidate receipt before rerunning P5-03",
      ),
    );
    return {
      id: null,
      contractId: null,
      contractRevision: null,
      manifestDigest: null,
      semanticHash: null,
      unchangedDays: null,
      tiers: {},
      defects: null,
    };
  }
  const id = stringValue(candidate.id, "candidate id");
  if (id === null) {
    blockers.push(
      blocker(
        "CANDIDATE_ID_MISSING",
        "release candidate has no id",
        "record a stable candidate id",
      ),
    );
  }
  const contractIdentity = evaluateContractIdentity(candidate, id, blockers);
  const contractRevision = stringValue(candidate.contractRevision, "contract revision");
  const unchangedDays = candidate.contractUnchangedDays;
  if (
    contractRevision === null ||
    typeof unchangedDays !== "number" ||
    !Number.isFinite(unchangedDays)
  ) {
    blockers.push(
      blocker(
        "CONTRACT_WINDOW_INVALID",
        `candidate ${id ?? "<unknown>"} has no valid contract revision or unchanged-day window`,
        "record the contract revision and a numeric unchanged-day window",
        id,
      ),
    );
  } else if (unchangedDays < 30) {
    blockers.push(
      blocker(
        "CONTRACT_WINDOW_INCOMPLETE",
        `candidate ${id} contract has only ${unchangedDays} unchanged days`,
        "keep the public contract unchanged for 30 days before rerunning P5-03",
        id,
      ),
    );
  }
  if (!isRecord(candidate.tiers)) {
    blockers.push(
      blocker(
        "TIERS_MISSING",
        `candidate ${id ?? "<unknown>"} has no Tier A-D results`,
        "record Tier A-C and required Tier D support cells",
        id,
      ),
    );
  }
  const tierSummary = {};
  for (const tier of REQUIRED_TIERS) tierSummary[tier] = evaluateTier(candidate, tier, blockers);
  tierSummary.D = evaluateTierD(candidate, blockers).map((cell) => ({ ...cell }));
  const defects = evaluateDefects(candidate.defects, id ?? "<unknown>");
  blockers.push(...defects.blockers);
  return {
    id,
    ...contractIdentity,
    unchangedDays: typeof unchangedDays === "number" ? unchangedDays : null,
    tiers: tierSummary,
    defects: { counts: defects.counts, byClass: defects.byClass },
  };
}

function deduplicateBlockers(blockers) {
  const seen = new Set();
  return blockers.filter((entry) => {
    const key = `${entry.code}\u0000${entry.candidateId ?? ""}\u0000${entry.detail}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function evaluateReleaseCandidates(report) {
  const blockers = [];
  if (!isRecord(report)) {
    blockers.push(
      blocker(
        "REPORT_INVALID",
        "second-consumer report is not an object",
        "provide the JSON report from P5-01",
      ),
    );
  } else {
    if (report.schemaVersion !== SCHEMA_VERSION || report.reportType !== "sytui-second-consumer") {
      blockers.push(
        blocker(
          "REPORT_SCHEMA_INVALID",
          "second-consumer report schema or type is unsupported",
          "provide a schema-version 1 sytui-second-consumer report",
        ),
      );
    }
    const consumer = report.consumer;
    if (
      !isRecord(consumer) ||
      stringValue(consumer.id) === null ||
      consumer.independent !== true ||
      consumer.publicApisOnly !== true ||
      consumer.status !== "passed"
    ) {
      blockers.push(
        blocker(
          "SECOND_CONSUMER_NOT_READY",
          "the second-consumer report does not prove an independent public-API consumer",
          "complete P5-01's independent consumer report before rerunning P5-03",
        ),
      );
    }
    if (!Array.isArray(report.candidates) || report.candidates.length !== CANDIDATE_IDS.length) {
      blockers.push(
        blocker(
          "TWO_CANDIDATES_REQUIRED",
          "exactly two release candidate receipts are required",
          "provide release-candidate-1 and release-candidate-2 receipts",
        ),
      );
    }
  }

  const candidates = isRecord(report) && Array.isArray(report.candidates) ? report.candidates : [];
  const ids = candidates.map((candidate) => (isRecord(candidate) ? candidate.id : null));
  if (ids.length === CANDIDATE_IDS.length && CANDIDATE_IDS.some((id) => !ids.includes(id))) {
    blockers.push(
      blocker(
        "CANDIDATE_IDS_INVALID",
        `release candidate ids must be ${CANDIDATE_IDS.join(" and ")}`,
        "use the two consecutive release candidate ids",
      ),
    );
  }
  const candidateReceipts = candidates.map((candidate) => evaluateCandidate(candidate, blockers));
  if (candidateReceipts.length === CANDIDATE_IDS.length) {
    const revisions = candidateReceipts.map((candidate) => candidate.contractRevision);
    if (revisions.some((revision) => revision === null) || new Set(revisions).size !== 1) {
      blockers.push(
        blocker(
          "CONTRACT_REVISION_MISMATCH",
          "the two release candidates do not share one contract revision",
          "rebuild both candidates from the same unchanged public contract",
        ),
      );
    }
  }
  const prerequisiteSummary = evaluatePrerequisites(
    isRecord(report) ? report.prerequisites : null,
    blockers,
  );
  const finalBlockers = deduplicateBlockers(blockers);
  const status = finalBlockers.length === 0 ? "ready-for-review" : "blocked";
  return {
    schemaVersion: SCHEMA_VERSION,
    ticket: TICKET,
    kind: "release-candidate-evaluation",
    status,
    failClosed: true,
    releaseAccepted: false,
    candidateIds: candidateReceipts.map((candidate) => candidate.id),
    candidates: candidateReceipts,
    prerequisites: prerequisiteSummary,
    blockers: finalBlockers,
    nextAction:
      finalBlockers[0]?.remedy ??
      "obtain independent human review; this preparation receipt does not accept a release",
  };
}

function parseArguments(argv) {
  let reportPath = null;
  let outputPath = null;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--report" || argument === "--output") {
      const value = argv[index + 1];
      if (value === undefined || value.length === 0 || value.startsWith("--")) {
        throw new Error(`${argument} requires a file`);
      }
      if (argument === "--report") reportPath = resolve(value);
      else outputPath = resolve(value);
      index += 1;
      continue;
    }
    throw new Error(`unknown option ${argument}`);
  }
  if (reportPath === null)
    throw new Error("usage: p5-03-focused.mjs --report <json> [--output <json>]");
  return { reportPath, outputPath };
}

function main() {
  const options = parseArguments(process.argv.slice(2));
  const report = JSON.parse(readFileSync(options.reportPath, "utf8"));
  const receipt = evaluateReleaseCandidates(report);
  const text = `${JSON.stringify(receipt, null, 2)}\n`;
  if (options.outputPath !== null) {
    mkdirSync(dirname(options.outputPath), { recursive: true });
    writeFileSync(options.outputPath, text);
  }
  process.stdout.write(text);
  if (receipt.status !== "ready-for-review") process.exitCode = 2;
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`p5-03: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
