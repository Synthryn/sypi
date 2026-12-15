import { useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { TextArea, useFocusManagerRef, useRenderContext, type DirectHandle } from "sytui";
import { GemMark } from "../../shell/gem-mark.tsx";
import { useUiMode } from "../../slots/slot.tsx";
import { useStore } from "../../state/store.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import {
  Chip,
  MoreBelow,
  Refocus,
  Reveal,
  gap,
  gapY,
  px,
  py,
  useMoreBelow,
} from "../../ui/index.ts";
import { revealIn } from "../extensions/reveal.ts";
import { HintLine } from "../hint-line.tsx";
import { wrapRows } from "../page-shell.tsx";
import { GrantsBody, ImportPreview } from "./bodies.tsx";
import { BundlesStep } from "./bundles-step.tsx";
import { cardKeys, type KeyEvent } from "./card-keys.ts";
import { CatalogsRow } from "./catalogs-row.tsx";
import { ImportTree } from "./import-step.tsx";
import { useIntro, WelcomeArt } from "./intro.tsx";
import { KeyBasics } from "./keys-step.tsx";
import type { OnboardingPage } from "./page.ts";
import { Btn, StarterCards } from "./parts.tsx";
import { ProviderList } from "./provider-list.tsx";
import { MinimalFooter, MinimalHeader, NarrowProgress, StepRail, stepRailLabel } from "./rail.tsx";
import { ThemeColumns } from "./theme-step.tsx";

/** Minimum terminal columns for the wide desktop left step rail. */
const RAIL_MIN_COLUMNS = 90;

/** Rows around the step's list besides its body text: header, title, footer and gaps. */
const CHROME_ROWS = 9;

/**
 * Full-page onboarding wizard: step rail on desktop (`>= 90` cols), `Step X of N` on phones,
 * and a footer of Back / Skip / Next buttons; Minimal is centred full-screen with a key-hint footer.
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
  const text = config.onboarding.text;
  const { step, steps, notice, flow, firstRun, busy } = useStore(page.state, (s) => s);
  const intro = useIntro();
  const id = steps[step] ?? "";
  const last = step === steps.length - 1;
  const field = useRef<DirectHandle>(null);
  const keyBox = useRef<DirectHandle>(null);
  const { below, scroller: body, track } = useMoreBelow();
  const [hintRoom, setHintRoom] = useState(0);
  const root = useRef<DirectHandle>(null);
  const [keysHere, setKeysHere] = useState(false);
  const rootFocus = useFocusManagerRef(root);

  useLayoutEffect(() => {
    field.current?.focus();
    body.current?.scrollTo(0, { smooth: false });
  }, [step, body]);

  const action = id === "provider" ? text["providerAction"] : undefined;
  const signInFirst = action !== undefined && signedIn === undefined;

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
          Escape: () => page.skipAll(),
          ArrowRight: () => void page.next(),
          Enter: () => void (signInFirst ? page.act(action) : page.next()),
          ArrowLeft: () => page.back(),
          s: () => (last ? undefined : page.skipStep()),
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
  const minimal = useUiMode() === "minimal";
  const wide = columns >= RAIL_MIN_COLUMNS && !minimal;
  const phone = columns < config.responsive.narrowColumns;
  const tight = screenRows < config.onboarding.bundleCompactBelow;
  const contentColumns = Math.max(
    36,
    Math.min(
      id === "bundles" ? 96 : Math.max(config.onboarding.cardWidth, 68),
      wide ? columns - 26 : columns - 4,
    ),
  );
  const starters = page.starters();
  const hints =
    (id === "import" && flow.preview !== undefined ? text["importPreviewHints"] : undefined) ??
    text[`${id}Hints`] ??
    text["hints"] ??
    "";
  const listRows =
    screenRows -
    CHROME_ROWS -
    (tight ? 0 : 2) -
    wrapRows(text[`${id}Body`] ?? "", contentColumns - 4).length;
  const importing = id === "import";
  const hinted =
    id === "starter" ||
    id === "provider" ||
    id === "theme" ||
    id === "bundles" ||
    id === "grants" ||
    importing;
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
  const backLabel = step > 0 && !deciding ? (text["back"] ?? "Back") : undefined;
  const skipLabel =
    deciding || last ? undefined : (text[phone || importing ? "skip" : "skipKeyed"] ?? "Skip");
  const nextLabel = deciding
    ? undefined
    : ((previewing ? text["importPreview"] : last ? text["finish"] : text["next"]) ??
      (last ? "Open SyPi" : "Continue"));
  const footerSize = phone || screenRows < 24 ? "compact" : "regular";

  return (
    <Refocus.Provider value={() => field.current?.focus()}>
      <div
        ref={root}
        data-testid="onboarding-wizard"
        className={`flex flex-col flex-1 min-h-0 h-full w-full bg-canvas text-ink ${theme.typography.body}`}
        style={minimal ? { height: `${screenRows}rem` } : undefined}
        {...keys}
      >
        <div
          className="mx-auto flex flex-col flex-1 min-h-0 w-full"
          style={minimal ? { maxWidth: `${Math.min(columns - 2, 72)}ch` } : undefined}
        >
          {minimal ? (
            <MinimalHeader step={step} total={steps.length} label={stepRailLabel(id, text)} />
          ) : (
            <div
              data-testid="onboarding-header"
              className={`flex flex-row shrink-0 items-center border-b border-hair bg-surface ${px(2)} ${py(0)} ${gap(1)}`}
            >
              <GemMark rows={1} />
              <span className={`${theme.typography.strong} text-ink truncate`}>
                {stepRailLabel(id, text)}
              </span>
              <div className="flex-1" />
              <Btn
                testId="onboarding-skip-all"
                icon="close"
                variant="quiet"
                size="compact"
                label={text["skipAll"] ?? "Skip all"}
                onPress={() => page.skipAll()}
              />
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
                  className={`flex flex-col flex-1 min-h-0 overflow-y-auto ${px(phone ? 1 : 2)} ${py(tight ? 0 : 1)} ${space}`}
                >
                  <div
                    className={`mx-auto flex flex-col w-full ${id === "welcome" ? "flex-1 min-h-0" : "shrink-0"} ${space}`}
                    style={{ maxWidth: `${contentColumns}ch` }}
                  >
                    {!wide && !minimal && (
                      <NarrowProgress step={step} total={steps.length} stepId={id} />
                    )}
                    {id === "welcome" ? (
                      <div className="flex flex-col flex-1 min-h-0 justify-center">
                        <WelcomeArt
                          p={intro.p}
                          markRows={Math.min(8, Math.max(3, Math.floor(screenRows / 6)))}
                          title={text["welcomeTitle"] ?? "Welcome"}
                          body={text["welcomeBody"] ?? ""}
                        />
                      </div>
                    ) : (
                      <div className="flex flex-col items-center">
                        <div className={`flex flex-row items-center ${gap(1)}`}>
                          <span
                            className={`${theme.typography.title} ${theme.typography.strong} text-ink`}
                          >
                            {text[`${id}Title`] ?? id}
                          </span>
                          {importing && flow.picked.length > 0 && (
                            <Chip
                              tone="accent"
                              text={fill(text["importPickedChip"] ?? "", {
                                count: flow.picked.length,
                              })}
                            />
                          )}
                        </div>
                        <span className="text-subtle text-center break-words">
                          {text[`${id}Body`] ?? ""}
                        </span>
                      </div>
                    )}

                    {action !== undefined && (
                      <ProviderList
                        page={page}
                        action={action}
                        phone={phone}
                        primary={signInFirst}
                      />
                    )}
                    {id === "provider" && signedIn !== undefined && (
                      <span className="text-success text-center">{signedIn}</span>
                    )}
                    {id === "provider" && modelChosen !== undefined && (
                      <span className="text-subtle text-center">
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
          {minimal ? (
            <MinimalFooter hints={text["minimalHints"] ?? ""} width={Math.min(columns - 2, 72)} />
          ) : (
            <div
              data-testid="onboarding-footer"
              className={`flex flex-row shrink-0 items-center border-t border-hair bg-surface ${px(phone ? 1 : 2)} ${py(0)} ${gap(1)}`}
            >
              {backLabel !== undefined && (
                <Btn
                  testId="onboarding-back"
                  variant="quiet"
                  size={footerSize}
                  label={backLabel}
                  onPress={() => page.back()}
                />
              )}
              <div
                className="flex flex-row flex-1 min-w-0 justify-center"
                onLayoutChange={({ contentRect }) => setHintRoom(contentRect.width)}
              >
                {hinted && !phone && hintRoom > 0 && <HintLine hints={hints} width={hintRoom} />}
              </div>
              {skipLabel !== undefined && (
                <Btn
                  testId="onboarding-skip"
                  variant="quiet"
                  size={footerSize}
                  label={skipLabel}
                  onPress={() => page.skipStep()}
                />
              )}
              {nextLabel !== undefined && (
                <Btn
                  testId="onboarding-next"
                  variant={signInFirst ? "secondary" : "primary"}
                  size={footerSize}
                  label={nextLabel}
                  pending={busy}
                  onPress={() => void (previewing ? page.previewImport() : page.next())}
                />
              )}
            </div>
          )}
        </div>
      </div>
    </Refocus.Provider>
  );
}
