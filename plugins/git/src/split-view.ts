import { plural } from "@synthryn/sypi/sdk/host";
import { describe, type Group, type Unit } from "./split.ts";

const SHOWN_LINES = 6;

/** Diffstat line for a group: counts, totals and the files it touches. */
function summary(units: readonly Unit[], group: Group) {
  const mine = units.filter((unit) => group.units.includes(unit.id));
  const added = mine.reduce((sum, unit) => sum + unit.added, 0);
  const deleted = mine.reduce((sum, unit) => sum + unit.deleted, 0);
  const paths = [...new Set(mine.map((unit) => unit.path))];
  const shown =
    paths.slice(0, 4).join(", ") + (paths.length > 4 ? ` +${paths.length - 4} more` : "");
  return `${plural(mine.length, "change")}  +${added} -${deleted}  ${shown}`;
}

/** Every hunk of a group with its own stat and the first changed lines. */
function hunks(units: readonly Unit[], group: Group) {
  return group.units
    .map((id) => units.find((unit) => unit.id === id))
    .filter((unit): unit is Unit => unit !== undefined)
    .flatMap((unit) => [
      `${describe(unit)}  +${unit.added} -${unit.deleted}`,
      ...unit.lines
        .slice(unit.whole ? 0 : 1, (unit.whole ? 0 : 1) + SHOWN_LINES)
        .map((line) => `  ${line.slice(0, 90)}`),
    ])
    .join("\n");
}

/** The panel rows for the proposed commits: stat or hunks, editable message and one action choice each. */
export function splitNodes(units: readonly Unit[], groups: readonly Group[]) {
  return groups.flatMap((group, at) => {
    const actions = [
      { id: "toggle", label: group.open ? "Hide hunks" : "Show hunks" },
      ...(at > 0 ? [{ id: "up", label: "Move up" }] : []),
      ...(at < groups.length - 1 ? [{ id: "down", label: "Move down" }] : []),
      ...(at > 0 ? [{ id: "merge", label: "Merge into previous" }] : []),
      ...(group.units.length > 1 ? [{ id: "split", label: "Split off last change" }] : []),
    ];
    return [
      {
        kind: "text" as const,
        nodeId: `d${at}`,
        text: `Commit ${at + 1} of ${groups.length}: ${summary(units, group)}${group.open ? `\n${hunks(units, group)}` : ""}`,
      },
      {
        kind: "input" as const,
        nodeId: `m${at}`,
        label: `Message ${at + 1}`,
        value: group.message,
        maxBytes: 8192,
      },
      {
        kind: "choice" as const,
        nodeId: `a${at}`,
        label: `Edit commit ${at + 1}`,
        options: actions,
        selectedId: null,
      },
    ];
  });
}
