import { afterAll, afterEach } from "vitest";
import { cleanupActiveHarnesses } from "./harness.ts";

afterEach(() => {
  cleanupActiveHarnesses();
});

afterAll(() => {
  cleanupActiveHarnesses();
});
