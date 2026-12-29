import { afterEach, expect, it, vi } from "vitest";
import { installLiveClock, waiting } from "./live-client.tsx";

installLiveClock();

afterEach(() => vi.unstubAllEnvs());

it("keeps the sidebar's buttons and selected session readable under NO_COLOR", async () => {
  vi.stubEnv("NO_COLOR", "1");
  const size = { columns: 160, rows: 30, styleEnvironment: { noColor: true } };
  const t = await waiting(size);
  const rows = t.view.frame().split("\n");
  expect(rows.find((row) => row.includes("✚ New session"))).toMatch(/\[ .*New session.* \]/u);
  expect(rows.some((row) => /\[\s+›\s+New session/u.test(row))).toBe(true);
});
