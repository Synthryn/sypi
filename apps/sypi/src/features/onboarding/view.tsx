import { useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { TextArea, useFocusManagerRef, useRenderContext, type DirectHandle } from "sytui";
import { GemMark } from "../../shell/gem-mark.tsx";
import { useUiMode } from "../../slots/slot.tsx";
import { useStore } from "../../state/store.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import {
  Kbd,
  MoreBelow,
  Refocus,
  Reveal,
  gap,
  gapY,
  px,
  py,
  useBarRule,
  useMoreBelow,
} from "../../ui/index.ts";
import { revealIn } from "../extensions/reveal.ts";
import { wrapRows } from "../page-shell.tsx";
import { GrantsBody, ImportPreview } from "./bodies.tsx";
import { BundlesStep } from "./bundles-step.tsx";
import { cardKeys, type KeyEvent } from "./card-keys.ts";
import { CatalogsRow } from "./catalogs-row.tsx";
import { ImportTree } from "./import-step.tsx";
import { useIntro } from "./intro.tsx";
import { StepHead, WelcomeSlot } from "./step-head.tsx";
import { ZenBody } from "./zen-body.tsx";
import { ZenKeys, ZEN_COLS, type ZenKey } from "./zen-parts.tsx";
import { KeyBasics } from "./keys-step.tsx";
import type { OnboardingPage } from "./page.ts";
import { Btn, StarterCards } from "./parts.tsx";
import { ProviderList } from "./provider-list.tsx";
import { ZenFooter, ZenHeader, NarrowProgress, StepRail, stepRailLabel } from "./rail.tsx";
import { ThemeColumns } from "./theme-step.tsx";

/** Minimum terminal columns for the wide desktop left step rail. */
const RAIL_MIN_COLUMNS = 90;

/** Rows around the step's list besides its body text: header, title, footer and gaps. */
const CHROME_ROWS = 9;

/**
 * Full-page onboarding wizard: step rail on desktop (`>= 90` cols), `Step X of N` on phones,
 * and a footer of Back / Skip / Next buttons; Zen is centred full-screen with a key-hint footer.
 */
export function OnboardingView({
  page,
  current,
  signedIn,
  modelChosen,
}: {
  readonly page: OnboardingPage;
  /** The theme id in use now, so the theme step can mark it. */
  readonly current: string;
  /** The confirmation of a sign-in made from this flow, shown on the provider step. */
  readonly signedIn?: string | undefined;
  /** The name of the model the sign-in started on, once there is one. */
  readonly modelChosen?: string | undefined;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const ascii = config.appearance.ascii;
  const text = config.onboarding.text;
  const { step, steps, notice, flow, firstRun, busy } = useStore(page.state, (s) => s);
  const intro = useIntro();
  const id = steps[step] ?? "";
  const last = step === steps.length - 1;
  const first = step === 0;
  const zenHints = first ? "zenHintsFirst" : last ? "zenHintsLast" : "zenHints";
  const field = useRef<DirectHandle>(null);
  const keyBox = useRef<DirectHandle>(null);
  const { below, scroller: body, track } = useMoreBelow();
  const root = useRef<DirectHandle>(null);
  const zenKey = useRef<ZenKey | undefined>(undefined);
  const [keysHere, setKeysHere] = useState(false);
  const rootFocus = useFocusManagerRef(root);

  useLayoutEffect(() => {
    field.current?.focus();
    body.current?.scrollTo(0, { smooth: false });
  }, [step, body]);

  const action = id === "provider" ? text["providerAction"] : undefined;
  const move = (delta: number): void => {
    if (id === "theme") page.moveTheme(delta);
    else if (id === "starter") page.moveStarter(delta);
    else if (id === "bundles") page.bundles.move(delta);
    else if (id === "grants") page.movePerm(delta);
  };
  const pressSpace = (): void => {
    if (id === "bundles") page.bundles.toggleCursor();
    else if (id === "grants") void page.choosePerm();
  };
  const onKeyDown = (event: KeyEvent): void => {
    if (event.modifiers.length > 0) return;
    if (id === "welcome") intro.end();
    if (zenKey.current?.(event) === true) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const importing = id === "import";
    const listing = importing && flow.preview === undefined;
    const run: Record<string, (() => void) | undefined> = importing
      ? {
          Escape: () => (listing ? page.skipAll() : page.cancelImport()),
          Enter: () =>
            void (!listing
              ? page.confirmImport()
              : page.openRow()
                ? undefined
                : flow.picked.length > 0
                  ? page.previewImport()
                  : page.next()),
          ...(listing
            ? {
                ArrowDown: () => page.moveFound(1),
                ArrowUp: () => page.moveFound(-1),
                " ": () => page.togglePick(),
                Space: () => page.togglePick(),
                ArrowRight: () => void (page.sideRow(1) || page.next()),
                ArrowLeft: () => void (page.sideRow(-1) || page.back()),
              }
            : {}),
        }
      : {
          Escape: () => (first ? page.skipAll() : page.back()),
          ArrowRight: () => void page.next(),
          Enter: () => void page.next(),
          ArrowLeft: () => page.back(),
          s: () => (last ? undefined : page.skipStep()),
          ...(zen && !first && !last ? { Tab: () => page.skipStep() } : {}),
          a: () => (action === undefined ? undefined : void page.act(action)),
          m: () => (id === "provider" ? page.toggleCatalogs() : undefined),
          c: () => (id === "grants" ? void page.confirmStarter() : undefined),
          d: () => (id === "grants" ? page.toggleDetails() : undefined),
          " ": pressSpace,
          Space: pressSpace,
          ArrowDown: () => move(1),
          ArrowUp: () => move(-1),
        };
    if (id === "theme" && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      if (page.crossTheme(event.key === "ArrowRight" ? 1 : -1)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }
    const handler = run[event.key];
    if (handler === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    handler();
  };
  const { rows: screenRows, columns } = useRenderContext().viewport;
  const zenWidth = Math.min(columns - 2, ZEN_COLS);
  const zen = useUiMode() !== "full";
  const wide = columns >= RAIL_MIN_COLUMNS && !zen;
  const phone = columns < config.responsive.narrowColumns;
  const tight = screenRows < config.onboarding.bundleCompactBelow;
  const contentColumns = Math.max(
    36,
    Math.min(
      id === "bundles" ? 106 : config.onboarding.cardWidth,
      wide ? columns - 26 : columns - 4,
    ),
  );
  const starters = page.starters();
  const listRows =
    screenRows -
    CHROME_ROWS -
    (tight ? 0 : 4) -
    wrapRows(text[`${id}Body`] ?? "", contentColumns - 4).length;
  const importing = id === "import";
  /** The steps whose list scrolls on its own under a fixed head. */
  const fitted = !zen && (id === "provider" || id === "theme");
  const space = gapY(tight ? 0 : 1);
  const keyField = (
    <div
      ref={keyBox}
      data-testid="onboarding-keys"
      className="absolute"
      style={{ width: "1rem", height: "1rem" }}
      onClick={() => field.current?.focus()}
    >
      <TextArea
        ref={field}
        aria-label=""
        isReadOnly
        className="h-[1rem] w-full"
        value=""
        onFocusChange={setKeysHere}
        onKeyDown={onKeyDown}
      />
    </div>
  );
  const keys = cardKeys(rootFocus, keyBox, field, onKeyDown);
  const previewing = importing && flow.preview === undefined && flow.picked.length > 0;
  const deciding = importing && flow.preview !== undefined;
  const skipLabel = deciding || first || last ? undefined : (text["skip"] ?? "Skip");
  const nextLabel = deciding
    ? undefined
    : ((previewing
        ? text["importPreview"]
        : first
          ? text["start"]
          : last
            ? text["finish"]
            : text["next"]) ?? (last ? "Open SyPi" : "Continue"));
  const [headerRule, footerRule] = [useBarRule("bottom"), useBarRule("top")];
  return (
    <Refocus.Provider value={() => field.current?.focus()}>
      <div
        ref={root}
        data-testid="onboarding-wizard"
        className={`flex flex-col flex-1 min-h-0 h-full w-full bg-canvas text-ink ${theme.typography.body}`}
        style={zen ? { height: `${screenRows}rem` } : undefined}
        {...keys}
      >
        <div
          className="mx-auto flex flex-col flex-1 min-h-0 w-full"
          style={zen ? { maxWidth: `${zenWidth}ch`, padding: "1rem 0" } : undefined}
        >
          {zen ? (
            <ZenHeader step={step} total={steps.length} label={stepRailLabel(id, text)} />
          ) : (
            <div
              data-testid="onboarding-header"
              className={`flex flex-row shrink-0 items-center ${headerRule.frame} bg-surface ${px(2)} ${py(0)} ${gap(1)}`}
            >
              <GemMark rows={1} />
              <span className={`${theme.typography.strong} text-ink truncate`}>
                {stepRailLabel(id, text)}
              </span>
              <div className="flex-1" />
              {!last && (
                <Btn
                  testId="onboarding-skip-all"
                  variant="quiet"
                  size="compact"
                  label={text["skipAll"] ?? "Skip setup"}
                  trailing={first && wide ? <Kbd keys="Esc" literal flat /> : undefined}
                  onPress={() => page.skipAll()}
                />
              )}
              {headerRule.rule}
            </div>
          )}
          <div className="flex flex-row flex-1 min-h-0">
            {wide && (
              <StepRail steps={steps} current={step} onSelect={(index) => page.goTo(index)} />
            )}
            <div className="flex flex-col flex-1 min-w-0 min-h-0">
              <Reveal.Provider value={(target) => revealIn(body.current, target)}>
                <div
                  {...track}
                  className={`flex flex-col flex-1 min-h-0 overflow-y-auto ${zen ? "" : `${px(phone ? 1 : 2)} ${tight ? "py-0" : "pt-2 pb-1"} ${space}`}`}
                  style={zen ? { paddingTop: "1rem" } : undefined}
                >
                  <div
                    className={`mx-auto flex flex-col w-full ${id === "welcome" || fitted ? "flex-1 min-h-0" : "shrink-0"} ${zen && id !== "welcome" ? "" : space}`}
                    style={{ maxWidth: `${contentColumns}ch` }}
                  >
                    {zen && id !== "welcome" ? (
                      <ZenKeys.Provider value={zenKey}>
                        <ZenBody
                          page={page}
                          id={id}
                          flow={flow}
                          current={current}
                          action={action}
                          signedIn={signedIn}
                          modelChosen={modelChosen}
                        />
                      </ZenKeys.Provider>
                    ) : (
                      <>
                        {!wide && !zen && (
                          <NarrowProgress step={step} total={steps.length} stepId={id} />
                        )}
                        {id === "welcome" ? (
                          <WelcomeSlot p={intro.p} screenRows={screenRows} />
                        ) : (
                          <StepHead
                            id={id}
                            airy={!tight}
                            badge={importing ? flow.picked.length : 0}
                          />
                        )}
                        {action !== undefined && (
                          <ProviderList
                            page={page}
                            action={action}
                            phone={phone}
                            primary={false}
                            button={false}
                          />
                        )}
                        {id === "provider" && !zen && (
                          <div className="shrink-0 border-t border-hair" />
                        )}
                        {id === "provider" && (
                          <span className={signedIn === undefined ? "text-subtle" : "text-success"}>
                            {signedIn ?? text["providerNone"] ?? ""}
                          </span>
                        )}
                        {id === "provider" && modelChosen !== undefined && (
                          <span className="text-subtle">
                            {fill(text["modelChosenTitle"] ?? "", {
                              model: modelChosen,
                            })}
                          </span>
                        )}
                        {id === "provider" && <CatalogsRow page={page} phone={phone} />}
                        {id === "theme" && <ThemeColumns page={page} current={current} />}
                        {(id === "keys" || id === "done") && (
                          <KeyBasics page={page} columns={contentColumns} tight={tight} />
                        )}
                        {id === "starter" && (
                          <StarterCards
                            starters={starters}
                            choice={flow.choice}
                            firstRun={firstRun}
                            tight={tight}
                            listRows={listRows}
                            contentColumns={contentColumns}
                            onChoose={(at) => page.chooseStarter(at)}
                          />
                        )}
                        {id === "bundles" && (
                          <BundlesStep
                            page={page}
                            available={contentColumns}
                            compact={tight}
                            focus={keysHere}
                          />
                        )}
                        {id === "grants" && <GrantsBody page={page} flow={flow} />}
                        {importing && <ImportTree page={page} flow={flow} />}
                        {importing && <ImportPreview page={page} flow={flow} />}
                      </>
                    )}
                  </div>
                </div>
              </Reveal.Provider>
              <MoreBelow below={below} scroller={body} />
              {notice !== undefined && (
                <div className={`shrink-0 ${px(2)}`}>
                  <span className="text-warning break-words">{notice}</span>
                </div>
              )}
            </div>
          </div>
          {keyField}
          {zen ? (
            <ZenFooter hints={text[zenHints] ?? ""} width={zenWidth} />
          ) : (
            <div
              data-testid="onboarding-footer"
              className={`flex flex-row shrink-0 items-center ${footerRule.frame} bg-surface ${px(phone ? 1 : 2)} ${py(0)} ${gap(1)}`}
            >
              <Btn
                testId="onboarding-back"
                variant="quiet"
                size="regular"
                lead={ascii ? "<" : "\u2039"}
                label={text["back"] ?? "Back"}
                disabled={first || deciding}
                onPress={() => page.back()}
              />
              <div className="flex-1" />
              {skipLabel !== undefined && (
                <Btn
                  testId="onboarding-skip"
                  variant="quiet"
                  size="regular"
                  label={skipLabel}
                  onPress={() => page.skipStep()}
                />
              )}
              {nextLabel !== undefined && (
                <Btn
                  testId="onboarding-next"
                  variant="primary"
                  size="regular"
                  label={nextLabel}
                  pending={busy}
                  trailing={wide ? <Kbd keys="Enter" literal on flat /> : undefined}
                  onPress={() => void (previewing ? page.previewImport() : page.next())}
                />
              )}
              {footerRule.rule}
            </div>
          )}
        </div>
      </div>
    </Refocus.Provider>
  );
}
