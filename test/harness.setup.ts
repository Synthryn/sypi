import { afterAll, afterEach } from "vitest";

// Lazy-load the harness module so its static import of the coding-agent
// barrel does not pre-load the real output-guard/theme/jsonl modules into
// every worker before the suite's vi.mock registrations run. Workers that do
// not use the root harness never evaluate it; workers that do get the cached
// module at the first cleanup.
async function cleanupHarnesses(): Promise<void> {
  const { cleanupActiveHarnesses } = await import("./harness.ts");
  cleanupActiveHarnesses();
}

afterEach(async () => {
  await cleanupHarnesses();
});

afterAll(async () => {
  await cleanupHarnesses();
});
