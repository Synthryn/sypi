/**
 * check-package-gate-policy — fails the gate when packages/UPSTREAM.md still
 * lists a permanently-excluded package, declares no gate-covered packages, or
 * the formatter/linter configuration ignores a package root the policy
 * claims is covered.
 */
import { fileURLToPath } from "node:url";
import { readPackageGatePolicy } from "./package-gate-policy.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

try {
  readPackageGatePolicy(ROOT);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`check-package-gate-policy: ${message}`);
  process.exitCode = 1;
}
