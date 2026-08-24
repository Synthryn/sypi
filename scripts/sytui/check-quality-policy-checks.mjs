import { verifyManifest } from "../../packages/sytui-spec/src/manifest.ts";

export function checkPolicyFiles(policyFiles, add) {
  for (const file of policyFiles) {
    if (!file.exists)
      add(
        "SYTUI-POLICY-RUNNER",
        file.path,
        "required policy runner is missing",
        "keep the boundary and typed-error gates present",
      );
  }
  const vectors = policyFiles.find((file) =>
    file.path.endsWith("error-policy-vectors.json"),
  )?.value;
  if (!Array.isArray(vectors) || vectors.length < 4)
    add(
      "SYTUI-ERROR-VECTORS",
      "scripts/sytui/error-policy-vectors.json",
      "typed failure vector corpus is incomplete",
      "keep representative refusal and recovery vectors",
    );
}

export function checkSpecManifest(manifest, add) {
  const verification = verifyManifest(manifest);
  if (!verification.ok) {
    add(
      "SYTUI-SPEC-MANIFEST",
      "spec/sytui/manifest.json",
      `SyTUI contract manifest is not trusted (${verification.error.code})`,
      "restore the accepted manifest or publish a new trusted major.minor revision",
    );
  }
}
