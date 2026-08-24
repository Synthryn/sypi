export function releaseMarkdown(report) {
  const lines = [
    "# P4-02 release lab matrix",
    "",
    `Test date: ${report.testDate}`,
    `Fixture digest: ${report.fixtureDigest}`,
    "",
    "This credentialless, networkless matrix does not turn a host label or installed executable into a physical route claim. Physical rows remain conditional until trusted worker evidence is attached.",
    "",
    "## Cases",
    "",
    "| id | matrix | coverage | boundary | route | observation | status | oracle match | evidence |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...report.cases.map(
      (item) =>
        `| ${item.id} | ${item.matrix} | ${item.coverage} | ${item.boundary} | ${item.route === null ? "none" : `${item.route} (${item.routeClass})`} | ${item.observed.observation ?? "none"} | ${item.status} | ${item.match ? "yes" : "no"} | ${item.evidenceDigest} |`,
    ),
    "",
    "## Claims",
    "",
    `- physical route claims: ${report.claims.physicalRouteClaims}`,
    `- native accessibility claims: ${report.claims.nativeAccessibilityClaims}`,
    `- conditional or unavailable cases: ${report.claims.conditionalCases}`,
    `- blockers: ${report.blockers.length}`,
    "",
  ];
  return lines.join("\n");
}
const SPEC_REVISION_PATTERN =
  /^(?:@[A-Za-z0-9][A-Za-z0-9._-]{0,62}\/)?[A-Za-z0-9][A-Za-z0-9._:-]{0,127}:(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;

export function routeObservationReceipt(admitted, reason, specRevision) {
  if (typeof specRevision !== "string" || !SPEC_REVISION_PATTERN.test(specRevision))
    throw new Error("route observations require an exact spec revision");
  if (admitted === true) {
    return {
      status: "observed",
      state: "observed",
      physicalRouteClaim: true,
      specRevision,
    };
  }
  if (typeof reason !== "string" || reason.trim().length === 0)
    throw new Error("skipped route observations require a reason");
  return {
    status: "skipped",
    state: "unknown",
    physicalRouteClaim: false,
    specRevision,
    reason: reason.trim(),
  };
}

export function buildReleaseLabReport(validated, fixtureDigest, executions, requiredCoverage) {
  const failures = executions
    .filter((execution) => !execution.match)
    .map((execution) => ({
      id: execution.id,
      reason: "case observation did not match the fixture oracle",
      expected: execution.oracle,
      observed: execution.observed,
      nextCommand: execution.nextCommand,
      evidenceDigest: execution.evidenceDigest,
    }));
  const blockers = executions
    .filter((execution) => execution.status !== "passed" || !execution.match)
    .map((execution) => execution.blocker);
  const physicalRouteClaims = executions.filter((execution) => {
    const receipt = execution.observed.receipt;
    return (
      execution.matrix === "terminal" &&
      execution.status === "passed" &&
      execution.match &&
      receipt?.specRevision === validated.specRevision &&
      execution.observed.physicalClaim === true &&
      receipt?.status === "observed" &&
      receipt.state === "observed" &&
      receipt.physicalRouteClaim === true
    );
  }).length;
  const nativeAccessibilityClaims = executions.filter(
    (execution) =>
      execution.matrix === "accessibility" &&
      execution.status === "passed" &&
      execution.match === true &&
      execution.observed.status === "passed" &&
      execution.observed.nativeClaim === true,
  ).length;
  const conditionalCases = executions.filter(
    (execution) => execution.status === "conditional" || execution.status === "unavailable",
  ).length;
  const coverage = Object.fromEntries(
    [...requiredCoverage]
      .toSorted((left, right) => left.localeCompare(right))
      .map((name) => {
        const cases = executions.filter((execution) => execution.coverage === name);
        const enabled =
          cases.length > 0 && cases.every((execution) => execution.status === "passed");
        return [
          name,
          {
            status: enabled ? "enabled" : "disabled",
            caseIds: cases.map((execution) => execution.id),
            reason: enabled
              ? "all required cases passed"
              : "one or more required cases is conditional or unavailable",
          },
        ];
      }),
  );
  const status =
    failures.length > 0 || executions.some((execution) => execution.status === "failed")
      ? "failed"
      : blockers.length > 0
        ? "conditional"
        : "passed";
  return {
    schemaVersion: 1,
    ticket: validated.ticket,
    contractRevision: validated.contractRevision,
    specRevision: validated.specRevision,
    testDate: validated.testDate,
    fixtureDigest,
    executionPolicy: validated.executionPolicy,
    cases: executions,
    coverage,
    implementationCommit: executions[0]?.evidence?.implementationCommit ?? null,
    claims: { physicalRouteClaims, nativeAccessibilityClaims, conditionalCases },
    outcomes: {
      passed: executions.filter(({ outcome }) => outcome === "passed").length,
      failed: executions.filter(({ outcome }) => outcome === "failed").length,
      blocked: executions.filter(({ outcome }) => outcome === "blocked").length,
      skipped: executions.filter(({ outcome }) => outcome === "skipped").length,
    },
    failures,
    blockers,
    status,
    failClosed: true,
    nextCommand: blockers[0]?.nextCommand ?? "none",
  };
}
