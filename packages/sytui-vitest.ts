/**
 * Shared Vitest defaults for the standalone SyTUI package lanes.
 *
 * Package tests run in parallel through the SyTUI runner. A single worker per
 * child keeps the aggregate pool bounded while still allowing callers to
 * raise the budget for one targeted package test.
 */
export const SYTUI_VITEST_MAX_WORKERS_ENV = "SYTUI_VITEST_MAX_WORKERS";
export const SYTUI_VITEST_MAX_WORKERS = 8;

function configuredWorkerBudget(): number {
  const raw = process.env[SYTUI_VITEST_MAX_WORKERS_ENV];
  if (raw === undefined) return 1;
  if (!/^[1-9]\d*$/u.test(raw)) {
    throw new Error(`vitest: ${SYTUI_VITEST_MAX_WORKERS_ENV} must be a positive integer`);
  }
  const requested = Number(raw);
  if (!Number.isSafeInteger(requested)) {
    throw new Error(`vitest: ${SYTUI_VITEST_MAX_WORKERS_ENV} is too large`);
  }
  return Math.min(requested, SYTUI_VITEST_MAX_WORKERS);
}

export function sytuiVitestTestDefaults(include = ["test/**/*.test.ts"]): {
  include: string[];
  maxWorkers: number;
} {
  return {
    include,
    maxWorkers: configuredWorkerBudget(),
  };
}
