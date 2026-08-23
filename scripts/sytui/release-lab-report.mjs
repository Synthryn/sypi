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
    "| id | matrix | coverage | boundary | route | status | oracle match | evidence |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...report.cases.map(
      (item) =>
        `| ${item.id} | ${item.matrix} | ${item.coverage} | ${item.boundary} | ${item.route ?? "none"} | ${item.status} | ${item.match ? "yes" : "no"} | ${item.evidenceDigest} |`,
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

export function routeObservationReceipt(admitted, reason) {
  if (admitted === true) return { status: "observed", physicalRouteClaim: true };
  if (typeof reason !== "string" || reason.length === 0) {
    throw new Error("skipped route observations require a reason");
  }
  return { status: "skipped", physicalRouteClaim: false, reason };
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
    .filter(
      (execution) =>
        execution.status === "conditional" ||
        execution.status === "unavailable" ||
        !execution.match,
    )
    .map((execution) => execution.blocker);
  const physicalRouteClaims = executions.filter(
    (execution) => execution.matrix === "terminal" && execution.observed.physicalClaim === true,
  ).length;
  const nativeAccessibilityClaims = executions.filter(
    (execution) => execution.matrix === "accessibility" && execution.observed.nativeClaim === true,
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
  const status = failures.length > 0 ? "failed" : conditionalCases > 0 ? "conditional" : "passed";
  return {
    schemaVersion: 1,
    ticket: validated.ticket,
    contractRevision: validated.contractRevision,
    testDate: validated.testDate,
    fixtureDigest,
    executionPolicy: validated.executionPolicy,
    cases: executions,
    coverage,
    claims: {
      physicalRouteClaims,
      nativeAccessibilityClaims,
      conditionalCases,
    },
    failures,
    blockers,
    status,
    failClosed: true,
    nextCommand: blockers[0]?.nextCommand ?? "none",
  };
}
