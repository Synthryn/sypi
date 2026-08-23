export function routeEvidenceError(index, message) {
  return `release lab route evidence ${index} ${message}`;
}

export function createValidatedRouteEvidence(
  targetId,
  platform,
  architecture,
  route,
  receipt,
  trust,
  admission,
) {
  return {
    targetId,
    platform,
    architecture,
    route,
    status: "available",
    receipt,
    verification: {
      status: "verified",
      trustDigest: trust.digest,
      trustAnchorDigest: trust.anchorDigest,
      trustRootKeyId: trust.rootKeyId,
      trustRootDigest: trust.rootDigest,
      trustPath: trust.path,
      admissionDigest: admission.digest,
      admissionPath: admission.path,
      admissionRunId: admission.runId,
    },
  };
}
