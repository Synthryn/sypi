import processModule from "node:process";
import { runShowcase } from "./index.ts";
import { runInteractionTour } from "./tour.ts";

interface NodeProcessRuntime {
  readonly argv: readonly string[];
  readonly stdout: Readonly<{ write: (value: string) => boolean }>;
}

const nodeProcess = requireNodeProcess(processModule);

if (nodeProcess.argv.includes("--tour")) {
  const report = await runInteractionTour();
  nodeProcess.stdout.write(
    [
      "SyTUI showcase interaction tour",
      ...report.steps.map((step, index) => `${String(index + 1)}. ${step}`),
      `result: passed (${String(report.framesWritten)} frames)`,
    ].join("\n") + "\n",
  );
} else {
  await runShowcase();
}

function requireNodeProcess(value: unknown): NodeProcessRuntime {
  if (!isRecord(value) || !Array.isArray(value.argv) || !value.argv.every(isString)) {
    throw new Error("showcase process argv is unavailable");
  }
  if (!isRecord(value.stdout) || typeof value.stdout.write !== "function") {
    throw new Error("showcase process stdout is unavailable");
  }
  const stdout = value.stdout;
  const write = stdout.write;
  if (typeof write !== "function") throw new Error("showcase process stdout is unavailable");
  return {
    argv: value.argv,
    stdout: {
      write: (text: string): boolean => Reflect.apply(write, stdout, [text]) !== false,
    },
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}
