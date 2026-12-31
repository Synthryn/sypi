import { useContext, useEffect, useRef, type ReactElement } from "react";
import { useRenderContext, type DirectHandle } from "@synthryn/sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { useStore } from "../../state/store.ts";
import { describeSelector } from "../grants/describe.ts";
import { Button } from "../../ui/button.tsx";
import { ListRow } from "../../ui/list.tsx";
import { Refocus, Reveal } from "../../ui/page-focus.ts";
import { gap } from "../../ui/space.ts";
import { Card, Chip, SectionHeader } from "../../ui/surfaces.tsx";
import type { Flow } from "./flow.ts";
import type { OnboardingPage } from "./page.ts";
import { RISK_TONE } from "./parts.tsx";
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
  const switches = useStore(page.state, (s) => s.switches);
  const rows = page.permRows();
  const reveal = useContext(Reveal);
  const refocus = useContext(Refocus);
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
  const choose = (at: number): void => {
    void page.choosePerm(at);
    refocus();
  };
  const row = (at: number, label: string, chip?: ReactElement): ReactElement => (
    <ListRow
      key={at}
      testId={`onboarding-perm-${at}`}
      title={label}
      plain="inset"
      selected={at === flow.permCursor}
      tabStop={false}
      onPress={() => choose(at)}
    >
      <span className={`${theme.typography.strong} flex-1 min-w-0 text-ink`}>{label}</span>
      {chip}
    </ListRow>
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
          if (r.kind === "sandbox" || r.kind === "trust") {
            const words = text[r.kind === "sandbox" ? "grantsSandbox" : "grantsTrust"] ?? "";
            const mark = switches[r.kind] ? text["optionOn"] : text["optionOff"];
            return [row(at, `${mark ?? ""} ${words}`)];
          }
          return r.kind === "customize"
            ? [row(at, `${flow.customize ? "▾" : "▸"} ${text["grantsCustomize"] ?? ""}`)]
            : [];
        })}
        {flow.customize && (
          // The tools wrap in a few rows, so the lines below stay in view while switching.
          <div className="flex flex-row flex-wrap gap-x-col-1 pl-col-2">
            {rows.flatMap((r, at) => {
              if (r.kind !== "tool") return [];
              const switched = on.includes(r.tool);
              return [
                <Button
                  key={r.tool}
                  testId={`onboarding-perm-${at}`}
                  size="compact"
                  variant="quiet"
                  tabStop={false}
                  className={`${switched ? "text-success" : "text-subtle"} ${at === flow.permCursor ? "bg-selected" : ""}`}
                  label={`${(switched ? text["optionOn"] : text["optionOff"]) ?? ""} ${r.tool}`}
                  refocus
                  onPress={() => void page.choosePerm(at)}
                />,
              ];
            })}
          </div>
        )}
      </div>
      {flow.customize && (
        <span className="text-subtle break-words">{text["grantsCustomizeText"]}</span>
      )}
      <Card fill="bg-surface" className="shrink-0">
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
        <div className={`flex flex-row ${gap(1)}`}>
          {flow.created !== undefined && !flow.confirmed && (
            <Button
              refocus
              testId="onboarding-grants-confirm"
              size="compact"
              variant="primary"
              label={text[keyed ? "grantsConfirmKeyed" : "grantsConfirm"] ?? ""}
              pending={busy}
              onPress={() => void page.confirmStarter()}
            />
          )}
          {selectors.length > 0 && (
            <Button
              refocus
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
      </Card>
      {flow.details && (
        <div ref={details} className="flex flex-col shrink-0">
          <Card fill="bg-surface">
            <SectionHeader
              title={(flow.confirmed ? text["grantsEffective"] : text["grantsRequested"]) ?? ""}
            />
            {selectors.length === 0 && <span className="text-ink">{text["grantsNothing"]}</span>}
            {selectors.map((selector) => (
              <span key={JSON.stringify(selector)} className="text-ink break-words">
                {describeSelector(selector, config.grants)}
              </span>
            ))}
          </Card>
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
      <div className={`flex flex-row ${gap(1)}`}>
        <Button
          refocus
          testId="onboarding-import-confirm"
          variant="primary"
          label={text["importConfirm"] ?? ""}
          pending={busy}
          onPress={() => void page.confirmImport()}
        />
        <Button
          refocus
          testId="onboarding-import-cancel"
          label={text["importCancel"] ?? ""}
          onPress={() => page.cancelImport()}
        />
      </div>
      <span className="text-subtle text-center">{text["importPreviewHints"]}</span>
      {sections.map(([heading, items]) =>
        items.length === 0 ? null : (
          <Card key={heading} fill="bg-surface" className="shrink-0">
            <SectionHeader title={text[heading] ?? ""} />
            {items.map((item) => (
              <span key={item} className="text-ink break-words">
                {item}
              </span>
            ))}
          </Card>
        ),
      )}
    </>
  );
}
