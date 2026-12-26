import { useContext, useEffect, useRef, type ReactElement } from "react";
import { useRenderContext, type DirectHandle } from "@synthryn/sytui";
import { Reveal } from "../../ui/page-focus.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useStore } from "../../state/store.ts";
import { describeSelector } from "../grants/describe.ts";
import { Chip } from "../../ui/surfaces.tsx";
import type { Flow } from "./flow.ts";
import type { OnboardingPage } from "./page.ts";
import { Btn, Panel, RISK_TONE } from "./parts.tsx";
import { permissionLines } from "./permission-lines.ts";
import { fill } from "../../text/template.ts";

/**
 * The permissions step: the presets and "Customize" as rows, then three plain lines saying what runs
 * without asking, what asks first and what never runs. The exact rules wait behind "Show details".
 */
export function GrantsBody({
  page,
  flow,
}: {
  readonly page: OnboardingPage;
  readonly flow: Flow;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.onboarding.text;
  const { on } = useStore(page.tools.state, (s) => s);
  const busy = useStore(page.state, (s) => s.busy);
  const sandbox = useStore(page.state, (s) => s.sandbox);
  const rows = page.permRows();
  const reveal = useContext(Reveal);
  // A keyboard presses these with c and d, which the labels name; a phone taps them.
  const keyed = useRenderContext().viewport.columns >= config.responsive.narrowColumns;
  const details = useRef<DirectHandle>(null);
  // Opened details sit below the fold in a short window: scroll them into view.
  useEffect(() => {
    if (flow.details && details.current !== null) reveal(details.current);
  }, [flow.details, reveal]);
  const granted = flow.grants ?? [];
  // Once allowed, the lines say what is in effect; before, what the chosen preset would allow.
  const selectors =
    flow.confirmed || flow.created === undefined
      ? granted.map((grant) => grant.selector)
      : flow.created.offer.selectors;
  const lines = permissionLines(selectors, on, {
    inPath: text["grantsInFolder"] ?? "",
    elsewhere: text["grantsElsewhere"] ?? "",
    otherCommands: text["grantsOtherCommands"] ?? "",
  });
  const list = (items: readonly string[]): string =>
    items.length === 0 ? (text["grantsNothing"] ?? "") : items.join(", ");
  const row = (at: number, label: string, chip?: ReactElement): ReactElement => (
    <div
      key={at}
      data-testid={`onboarding-perm-${at}`}
      className={`flex flex-row items-center gap-2 px-2 ${at === flow.permCursor ? "bg-selected" : ""} rounded-card`}
      // A pointer handler, not `onClick`: a clickable row takes focus, and the arrows already choose rows.
      onPointerDown={() => void page.choosePerm(at)}
    >
      <span className={`${theme.typography.strong} flex-1 min-w-0 text-ink`}>{label}</span>
      {chip}
    </div>
  );
  return (
    <>
      {flow.created === undefined && (
        <span className="text-subtle break-words">{text["grantsNoStarter"]}</span>
      )}
      <div className="flex flex-col">
        {rows.flatMap((r, at) => {
          if (r.kind === "preset") {
            const using = flow.created?.offer.starter === r.starter;
            return [
              row(
                at,
                `${(using ? text["optionOn"] : text["optionOff"]) ?? ""} ${text[`starter${r.starter}Label`] ?? r.starter}`,
                <Chip
                  text={text[`starter${r.starter}Risk`] ?? ""}
                  tone={RISK_TONE[r.starter] ?? "neutral"}
                />,
              ),
            ];
          }
          if (r.kind === "sandbox")
            return [
              row(
                at,
                `${(sandbox ? text["optionOn"] : text["optionOff"]) ?? ""} ${text["grantsSandbox"] ?? ""}`,
              ),
            ];
          return r.kind === "customize"
            ? [row(at, `${flow.customize ? "▾" : "▸"} ${text["grantsCustomize"] ?? ""}`)]
            : [];
        })}
        {flow.customize && (
          // The tools wrap in a few rows, so the lines below stay in view while switching.
          <div className="flex flex-row flex-wrap gap-x-2 pl-4">
            {rows.flatMap((r, at) => {
              if (r.kind !== "tool") return [];
              const switched = on.includes(r.tool);
              return [
                <span
                  key={r.tool}
                  data-testid={`onboarding-perm-${at}`}
                  className={`${switched ? "text-success" : "text-subtle"} ${at === flow.permCursor ? "bg-selected" : ""}`}
                  onPointerDown={() => void page.choosePerm(at)}
                >
                  {`${(switched ? text["optionOn"] : text["optionOff"]) ?? ""} ${r.tool}`}
                </span>,
              ];
            })}
          </div>
        )}
      </div>
      {flow.customize && (
        <span className="text-subtle break-words">{text["grantsCustomizeText"]}</span>
      )}
      <Panel>
        <span className="text-success break-words">
          {fill(text["grantsFree"] ?? "", { list: list(lines.free) })}
        </span>
        <span className="text-ink break-words">
          {fill(text["grantsAsks"] ?? "", { list: list(lines.asks) })}
        </span>
        <span className="text-subtle break-words">
          {fill(text["grantsNever"] ?? "", { list: list(lines.never) })}
        </span>
        {flow.created !== undefined && !flow.confirmed && (
          <span className="text-warning break-words">
            {fill(text["grantsRisk"] ?? "", { risk: flow.created.offer.risk })}
          </span>
        )}
        {flow.confirmed && flow.created !== undefined && (
          <span className="text-success break-words">
            {fill(text["grantsConfirmed"] ?? "", {
              starter: flow.created.offer.starter,
            })}
          </span>
        )}
        <div className="flex flex-row gap-2">
          {flow.created !== undefined && !flow.confirmed && (
            <Btn
              testId="onboarding-grants-confirm"
              size="compact"
              variant="primary"
              label={text[keyed ? "grantsConfirmKeyed" : "grantsConfirm"] ?? ""}
              pending={busy}
              onPress={() => void page.confirmStarter()}
            />
          )}
          {selectors.length > 0 && (
            <Btn
              testId="onboarding-grants-details"
              size="compact"
              variant="quiet"
              label={
                text[`grants${flow.details ? "Hide" : "Show"}Details${keyed ? "Keyed" : ""}`] ?? ""
              }
              onPress={() => page.toggleDetails()}
            />
          )}
        </div>
      </Panel>
      {flow.details && (
        <div ref={details} className="flex flex-col shrink-0">
          <Panel heading={flow.confirmed ? text["grantsEffective"] : text["grantsRequested"]}>
            {selectors.length === 0 && <span className="text-ink">{text["grantsNothing"]}</span>}
            {selectors.map((selector) => (
              <span key={JSON.stringify(selector)} className="text-ink break-words">
                {describeSelector(selector, config.grants)}
              </span>
            ))}
          </Panel>
        </div>
      )}
    </>
  );
}

export function ImportPreview({
  page,
  flow,
}: {
  readonly page: OnboardingPage;
  readonly flow: Flow;
}): ReactElement | null {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  const busy = useStore(page.state, (s) => s.busy);
  if (flow.preview === undefined) return null;
  const sections = [
    ["importTaken", flow.preview.mapped],
    ["importLeft", flow.preview.unsupported],
    ["importSecrets", flow.preview.secretReferences],
    ["importServers", flow.preview.servers.map((server) => server.id)],
  ] as const;
  return (
    <>
      <span className="text-success">{text["importNothing"]}</span>
      {/* Above the lists: a long preview would push the buttons and their keys out of the window. */}
      <div className="flex flex-row gap-2">
        <Btn
          testId="onboarding-import-confirm"
          variant="primary"
          label={text["importConfirm"] ?? ""}
          pending={busy}
          onPress={() => void page.confirmImport()}
        />
        <Btn
          testId="onboarding-import-cancel"
          label={text["importCancel"] ?? ""}
          onPress={() => page.cancelImport()}
        />
      </div>
      <span className="text-subtle text-center">{text["importPreviewHints"]}</span>
      {sections.map(([heading, items]) =>
        items.length === 0 ? null : (
          <Panel key={heading} heading={text[heading]}>
            {items.map((item) => (
              <span key={item} className="text-ink break-words">
                {item}
              </span>
            ))}
          </Panel>
        ),
      )}
    </>
  );
}
