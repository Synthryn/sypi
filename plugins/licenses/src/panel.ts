import type { Configuration, Ecosystem } from "./config.ts";
import { badgesNode, tableNode, type Drawn, type Node, type Tone } from "./nodes.ts";
import type { Judged, Status } from "./policy.ts";
import { glyph, label, STATUS_FILTERS, type Count, type Filter, type Totals } from "./report.ts";

/** Everything the panel draws, gathered by the consumer. */
export interface View {
  readonly notice: string;
  readonly filter: Filter;
  readonly totals: Totals;
  /** The ecosystems that have packages. */
  readonly present: readonly Ecosystem[];
  /** Licenses of the chosen ecosystem, the most used first. */
  readonly counts: readonly Count[];
  /** Packages that pass the filter, worst first. */
  readonly rows: readonly Judged[];
  readonly picked: number | undefined;
}

const ID_BYTES = 240;
const bytes = (value: string) => Buffer.byteLength(value);
const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, name: string): Node => ({ kind: "button", nodeId, label: name });
const group = (nodeId: string, name: string, children: Node[]): Node => ({
  kind: "group",
  nodeId,
  label: name,
  children,
});
const mark = (on: boolean) => (on ? "● " : "○ ");
const oneLine = (value: string) =>
  Array.from(value, (char) => (char < " " || char === "\u007f" ? " " : char))
    .join("")
    .replaceAll(/\s+/gu, " ")
    .trim();

const TONES: Readonly<Record<Status, Tone>> = {
  ok: "success",
  copyleft: "warning",
  unknown: "warning",
  denied: "danger",
};

/** The composer text of the ask button, cut so the button's id fits. */
export function question(pkg: Judged, config: Configuration): string {
  const fill = (why: string) =>
    config.askTemplate
      .replaceAll("{name}", pkg.name)
      .replaceAll("{version}", pkg.version)
      .replaceAll("{license}", label(pkg.license))
      .replaceAll("{why}", why);
  let why = oneLine(pkg.why);
  const room = ID_BYTES - bytes("client:insert:");
  while (why.length > 1 && bytes(fill(why)) > room)
    why = `${why.slice(0, Math.floor(why.length * 0.8))}…`;
  return fill(why);
}

const intent = (verb: "insert" | "copy" | "edit", value: string, name: string): Node[] => {
  const nodeId = `client:${verb}:${value}`;
  return bytes(nodeId) > ID_BYTES ? [] : [button(nodeId, name)];
};

function detail(pkg: Judged, config: Configuration): Node {
  const facts = [
    `${glyph(pkg.status, config)} ${pkg.status}${pkg.why === "" ? "" : `: ${pkg.why}`}`,
    `License: ${label(pkg.license)}${pkg.via === "text" ? " (read from its license file)" : ""}`,
    pkg.raw !== "" && pkg.raw !== pkg.license ? `Declared as: ${pkg.raw}` : "",
    `${pkg.ecosystem}${pkg.direct ? " · a direct dependency" : " · pulled in by another package"}`,
    pkg.dir,
  ].filter(Boolean);
  return group("selected", `${pkg.name} ${pkg.version}`.slice(0, 80), [
    text("facts", facts.join("\n")),
    ...(pkg.file === "" ? [] : intent("edit", pkg.file, "Open license file")),
    ...(pkg.status === "ok"
      ? []
      : intent("insert", question(pkg, config), "Ask the agent about this")),
    ...intent("copy", `${pkg.name}@${pkg.version}`, "Copy name"),
  ]);
}

export function panelChildren(view: View, config: Configuration, drawn: Drawn): Node[] {
  const out: Node[] = [];
  if (view.notice !== "") out.push(text("notice", view.notice.slice(0, 600)));
  const { totals, filter } = view;
  if (totals.total === 0) {
    out.push(
      text("none", "No installed dependencies were found."),
      button("refresh", "Scan again"),
    );
    return out;
  }
  const { status } = totals;
  out.push(
    badgesNode(
      "counts",
      [
        { label: `${totals.total} packages`, tone: "info" },
        ...(status.denied > 0 ? [{ label: `${status.denied} denied`, tone: TONES.denied }] : []),
        ...(status.copyleft > 0
          ? [{ label: `${status.copyleft} copyleft`, tone: TONES.copyleft }]
          : []),
        ...(status.unknown > 0
          ? [{ label: `${status.unknown} unknown`, tone: TONES.unknown }]
          : []),
        ...(status.denied + status.copyleft + status.unknown === 0
          ? [{ label: "all fine", tone: TONES.ok }]
          : []),
        ...Object.entries(totals.ecosystems).map(([name, count]) => ({
          label: `${name} ${count}`,
          tone: "neutral" as Tone,
        })),
      ],
      drawn,
    ),
  );
  if (view.present.length > 1)
    out.push(
      group("ecosystems", "Ecosystem", [
        button("eco:all", `${mark(filter.ecosystem === "all")}all`),
        ...view.present.map((name) =>
          button(`eco:${name}`, `${mark(filter.ecosystem === name)}${name}`),
        ),
      ]),
    );
  out.push(
    group(
      "statuses",
      "Show",
      STATUS_FILTERS.map((name) =>
        button(`status:${name}`, `${mark(filter.status === name)}${name}`),
      ),
    ),
  );
  const shown = view.rows.slice(0, config.panelRows);
  out.push(
    shown.length === 0
      ? text("empty", "No package matches this filter.")
      : tableNode(
          "list",
          ["status", "package", "version", "license"],
          shown.map((pkg) => [
            `${glyph(pkg.status, config)} ${pkg.status}`,
            pkg.name,
            pkg.version,
            label(pkg.license),
          ]),
          drawn,
        ),
  );
  if (view.rows.length > shown.length)
    out.push(
      text(
        "more",
        `${view.rows.length - shown.length} more: raise panelRows in the package settings.`,
      ),
    );
  if (shown.length > 0)
    out.push(
      group(
        "pick",
        "Look at",
        shown.map((_, at) => button(`pick:${at}`, `${at === view.picked ? "● " : ""}#${at + 1}`)),
      ),
    );
  const chosen = view.picked === undefined ? undefined : shown[view.picked];
  if (chosen) out.push(detail(chosen, config));
  const top = view.counts.slice(0, config.licenseRows);
  out.push(
    tableNode(
      "per-license",
      ["license", "packages", "status"],
      top.map((entry) => [
        entry.license,
        String(entry.count),
        `${glyph(entry.status, config)} ${entry.status}`,
      ]),
      drawn,
      [1],
    ),
    group("license", "License", [
      button("license:", `${mark(filter.license === "")}any`),
      ...top.flatMap((entry) =>
        bytes(`license:${entry.license}`) > ID_BYTES
          ? []
          : [
              button(
                `license:${entry.license}`,
                `${mark(filter.license.toLowerCase() === entry.license.toLowerCase())}${entry.license} (${entry.count})`,
              ),
            ],
      ),
    ]),
  );
  out.push(
    button("refresh", "Scan again"),
    group("export", "Write a file (you approve each change)", [
      button("export:notices", `Notices (${config.noticesFile})`),
      button("export:csv", `CSV (${config.csvFile})`),
      button("export:json", `JSON (${config.jsonFile})`),
    ]),
  );
  return out;
}
