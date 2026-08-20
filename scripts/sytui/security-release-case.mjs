import { createHash } from "node:crypto";

import { auditSecurity, collectSecurityInput } from "./check-security.mjs";

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function findingCode(rule) {
  return rule.replaceAll("-", "_");
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function mutateInput(input, id) {
  if (id === "notice-inherited-marker") {
    input.rootNoticesText = input.rootNoticesText.replace("Mario Zechner", "removed");
    input.provenance.artifacts["root-notices"].sha256 = sha256(input.rootNoticesText);
    return;
  }
  if (id === "sbom-stale-manifest") {
    const name = Object.keys(input.sbom.packages)[0];
    if (name === undefined) throw new Error("SBOM has no package entry");
    input.sbom.packages[name].sha256 = "f".repeat(64);
    return;
  }
  if (id === "provenance-stale-artifact") {
    input.provenance.artifacts.license.sha256 = "f".repeat(64);
    return;
  }
  if (id === "install-script-postinstall" || id === "install-script-network") {
    const manifest = input.packageManifests[0];
    if (!isRecord(manifest?.manifest)) throw new Error("package manifest is unavailable");
    manifest.manifest.scripts = { postinstall: "node download.js" };
    return;
  }
  throw new Error(`unsupported release security case ${id}`);
}

const idIndex = process.argv.indexOf("--case-id");
const id = idIndex < 0 ? undefined : process.argv[idIndex + 1];
if (id === undefined) throw new Error("--case-id requires a corpus entry");
const input = structuredClone(collectSecurityInput());
mutateInput(input, id);
const audit = auditSecurity(input);
const finding = audit.findings.find((candidate) => candidate.rule !== "SYTUI-CORPUS-SCHEMA");
if (finding === undefined) throw new Error(`${id} produced no release-boundary finding`);
process.stdout.write(
  `${JSON.stringify({
    caseId: id,
    observed: {
      outcome: "rejected",
      code: findingCode(finding.rule),
      stateMutation: false,
      authority: "unchanged",
    },
    finding,
  })}\n`,
);
