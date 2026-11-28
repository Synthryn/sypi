import { afterEach } from "vitest";
import { createHarness, type HarnessOptions } from "./harness.ts";
import { ORIGIN, routes } from "./routes.ts";

const open: { cleanup(): void }[] = [];
/** A harness with the shared routes and an `origin` remote on acme/app; removed after each test. */
export const harness = (options: Partial<HarnessOptions> = {}) => {
  const made = createHarness({ routes, git: { config: ORIGIN }, ...options });
  open.push(made);
  return made;
};
afterEach(() => {
  for (const made of open.splice(0)) made.cleanup();
});
