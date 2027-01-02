import type { Meter } from "./budget.ts";
import type { Configuration } from "./config.ts";
import type { Totals } from "./ledger.ts";
import { amount, bar, glyph, money, PERIOD, tokens } from "./format.ts";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

interface Period {
  readonly label: string;
  readonly total: Totals;
  readonly models: ReadonlyMap<string, Totals>;
}
export interface View {
  readonly config: Configuration;
  readonly meters: readonly Meter[];
  readonly periods: readonly Period[];
  readonly session: Totals;
  readonly notice: string;
}

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });

const label = (meter: Meter) =>
  `${PERIOD[meter.period]}${meter.kind === "tokens" ? " tokens" : ""}`.padEnd(18);

function limits(view: View): Node {
  const { config, meters } = view;
  if (meters.length === 0)
    return text(
      "limits",
      [
        "No limit is active: Cost guard only counts what you spend.",
        'For $5 a day, put {"dailyLimit": 5} in the row "Package cost-guard" of /profile.',
        'No such row yet? The Cost guard README says under "Set the first limit" where these lines go:',
        '"hostSettings": [',
        '  { "origin": "local:sypi-cost-guard", "packageId": "cost-guard", "value": { "dailyLimit": 5 } }',
        "],",
      ].join("\n"),
    );
  const lines = meters.map(
    (meter) =>
      `${glyph(config, meter.level)} ${label(meter)} ${bar(config, meter.used / meter.limit)} ${String(Math.round(meter.percent)).padStart(3)}%  ${amount(config, meter, meter.used)} / ${amount(config, meter, meter.limit)}`,
  );
  return text("limits", lines.join("\n"));
}

function spend(view: View, period: Period, at: number): Node {
  const { config } = view;
  const ranked = [...period.models].toSorted(
    (a, b) => b[1].usd - a[1].usd || b[1].input + b[1].output - a[1].input - a[1].output,
  );
  const shown = ranked.slice(0, config.modelsShown);
  const top = Math.max(1e-9, ...shown.map(([, totals]) => totals.usd));
  const topTokens = Math.max(1, ...shown.map(([, totals]) => totals.input + totals.output));
  const priced = top > 1e-9;
  const width = Math.min(32, Math.max(5, ...shown.map(([model]) => model.length)));
  const lines = shown.map(([model, totals]) => {
    const fraction = priced ? totals.usd / top : (totals.input + totals.output) / topTokens;
    return `${model.padEnd(width)} ${bar(config, fraction)} ${money(config, totals.usd).padStart(9)}  ${tokens(totals.input + totals.output)} tok  ${totals.n} req${totals.unpriced > 0 ? `  (${totals.unpriced} unpriced)` : ""}`;
  });
  const hidden = ranked.length - shown.length;
  const head = `${money(config, period.total.usd)} · ${tokens(period.total.input + period.total.output)} tok · ${period.total.n} requests`;
  return {
    kind: "group",
    nodeId: `period:${at}`,
    label: `${period.label}: ${head}`,
    children: [
      text(
        `models:${at}`,
        lines.length === 0
          ? "Nothing used yet."
          : [...lines, ...(hidden > 0 ? [`… ${hidden} more models`] : [])].join("\n"),
      ),
    ],
  };
}

export function panelChildren(view: View): Node[] {
  const { config } = view;
  const unpriced = view.periods.reduce((sum, period) => sum + period.total.unpriced, 0);
  return [
    ...(view.notice === "" ? [] : [text("notice", view.notice)]),
    {
      kind: "group",
      nodeId: "limits-group",
      label: `Remaining budget · this session ${money(config, view.session.usd)} · ${tokens(view.session.input + view.session.output)} tok`,
      children: [limits(view)],
    },
    ...view.periods.map((period, at) => spend(view, period, at)),
    ...(unpriced > 0
      ? [
          text(
            "unpriced",
            `${unpriced} requests had no price, so their cost is not counted. Add a price for the model under "prices" in the package settings (token limits still count them).`,
          ),
        ]
      : []),
    {
      kind: "button",
      nodeId: "raise",
      label: `Raise limit (+${money(config, config.raiseAmount / config.currencyRate)} / +${tokens(config.raiseTokens)} tok)`,
    },
    { kind: "button", nodeId: "refresh", label: "Refresh" },
  ];
}
