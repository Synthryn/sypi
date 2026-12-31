import { useContext, useEffect, useRef, type ReactElement } from "react";
import { useRenderContext, type DirectHandle } from "@synthryn/sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { useStore } from "../../state/store.ts";
import { describeSelector } from "../grants/describe.ts";
import { Button } from "../../ui/button.tsx";
import { ListRow } from "../../ui/list.tsx";
import { Refocus, Reveal } from "../../ui/page-focus.ts";
import { GrantText, type GrantGate } from "../../ui/grant-text.tsx";
import { Card, Chip, SectionHeader } from "../../ui/surfaces.tsx";
import type { Flow } from "./flow.ts";
import { ImportSheet } from "./import-sheet.tsx";
import type { OnboardingPage } from "./page.ts";
import { RISK_TONE } from "./parts.tsx";
import { permissionLines } from "./permission-lines.ts";
import { fill } from "../../text/template.ts";

/**
 * The permissions step: the presets and "Customize" as rows, then three plain lines saying what runs
 * without asking, what asks first and what never runs. The exact rules of an offer lie under them, for
 * the button that allows it waits until all of it was shown; without one they wait behind "Show details".
 */
export function GrantsBody({
  page,
  flow,
  gate,
}: {
  readonly page: OnboardingPage;
  readonly flow: Flow;
  readonly gate: GrantGate;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.onboarding.text;
  const { on } = useStore(page.tools.state, (s) => s);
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
  const offered = flow.confirmed ? undefined : flow.created?.offer;
  const selectors = offered?.selectors ?? granted.map((grant) => grant.selector);
  const lines = permissionLines(selectors, on, {
    inPath: text["grantsInFolder"] ?? "",
    elsewhere: text["grantsElsewhere"] ?? "",
    otherCommands: text["grantsOtherCommands"] ?? "",
  });
  const list = (items: readonly string[]): string =>
    items.length === 0 ? (text["grantsNothing"] ?? "") : items.join(", ");
  const plain = (
    <>
      <span className="text-success break-words">
        {fill(text["grantsFree"] ?? "", { list: list(lines.free) })}
      </span>
      <span className="text-ink break-words">
        {fill(text["grantsAsks"] ?? "", { list: list(lines.asks) })}
      </span>
      <span className="text-subtle break-words">
        {fill(text["grantsNever"] ?? "", { list: list(lines.never) })}
      </span>
    </>
  );
  const rules = (
    <>
      <SectionHeader
        title={(flow.confirmed ? text["grantsEffective"] : text["grantsRequested"]) ?? ""}
      />
      {selectors.length === 0 && <span className="text-ink">{text["grantsNothing"]}</span>}
      {selectors.map((selector) => (
        <span key={JSON.stringify(selector)} className="text-ink break-words">
          {describeSelector(selector, config.grants)}
        </span>
      ))}
    </>
  );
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
        {offered === undefined ? (
          plain
        ) : (
          <GrantText gate={gate}>
            {plain}
            <span className="text-warning break-words">
              {fill(text["grantsRisk"] ?? "", { risk: offered.risk })}
            </span>
            {rules}
          </GrantText>
        )}
        {flow.confirmed && flow.created !== undefined && (
          <span className="text-success break-words">
            {fill(text["grantsConfirmed"] ?? "", {
              starter: flow.created.offer.starter,
            })}
          </span>
        )}
        {offered === undefined && selectors.length > 0 && (
          <div className="flex flex-row">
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
          </div>
        )}
      </Card>
      {offered === undefined && flow.details && (
        <div ref={details} className="flex flex-col shrink-0">
          <Card fill="bg-surface">{rules}</Card>
        </div>
      )}
    </>
  );
}

/** What the picked items would become, over the import step. */
export function ImportPreview({
  page,
  flow,
  notice,
}: {
  readonly page: OnboardingPage;
  readonly flow: Flow;
  readonly notice: string | undefined;
}): ReactElement | null {
  const text = useEnvironment().config.onboarding.text;
  const busy = useStore(page.state, (s) => s.busy);
  if (flow.preview === undefined) return null;
  return (
    <ImportSheet
      view={flow.preview}
      text={{
        title: text["importPreview"] ?? "",
        nothing: text["importNothing"] ?? "",
        taken: text["importTaken"] ?? "",
        left: text["importLeft"] ?? "",
        references: text["importSecrets"] ?? "",
        servers: text["importServers"] ?? "",
        confirm: text["importConfirm"] ?? "",
        cancel: text["importCancel"] ?? "",
      }}
      testId="onboarding-import"
      notice={notice}
      busy={busy}
      onConfirm={() => page.confirmImport()}
      onCancel={() => page.cancelImport()}
    />
  );
}
