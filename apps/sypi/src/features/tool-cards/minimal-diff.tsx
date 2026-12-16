import type { ReactElement } from "react";
import { maskPatchForDisplay } from "../../redaction.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { diffOf, type Call } from "./model.ts";

const ROW = {
  "+": ["text-success", "bg-success-soft"],
  "-": ["text-danger", "bg-danger-soft"],
  " ": ["text-subtle", ""],
} as const;

/** Whether an edit's result is a change to draw, not a summary line. */
export const hasDiff = (call: Call, output: string): boolean =>
  /^[+@-]/mu.test(diffOf(call, output));

/** `+3 -1`: how many lines an edit added and removed. */
export function changeCounts(call: Call, output: string): string {
  const lines = diffOf(call, output).split("\n");
  const count = (mark: string) =>
    lines.filter((line) => line.startsWith(mark) && !/^(\+\+\+|---) /u.test(line)).length;
  return `+${String(count("+"))} -${String(count("-"))}`;
}

/** The change an edit made as plain rows: a marker, the line, a soft green or red ground; no hunk header or numbers. */
export function MinimalDiff({
  call,
  path,
  output,
}: {
  readonly call: Call;
  readonly path: string;
  readonly output: string;
}): ReactElement {
  const { config } = useEnvironment();
  const raw = diffOf(call, output);
  const rows = maskPatchForDisplay(raw, path, config)
    .split("\n")
    .filter((line) => !/^(@@|\+\+\+ |--- )/u.test(line) && line !== "");
  return (
    <div className="flex flex-col -mx-col-2">
      {rows.map((line, index) => {
        const mark = line[0] === "+" || line[0] === "-" ? line[0] : " ";
        const [tone, ground] = ROW[mark];
        return (
          // The rows of a patch have no identity but their position.
          <div key={index} className={`flex flex-row gap-1 w-full px-col-2 ${ground}`}>
            <span className={`shrink-0 ${tone}`}>{mark}</span>
            <span
              className={`flex-1 min-w-0 whitespace-pre ${tone === "text-subtle" ? tone : "text-ink"}`}
            >
              {line.slice(1)}
            </span>
          </div>
        );
      })}
    </div>
  );
}
