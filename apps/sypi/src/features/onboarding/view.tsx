import { useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { TextArea, useRenderContext, type DirectHandle } from "@synthryn/sytui";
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
  Button,
} from "../../ui/index.ts";
import { GrantButton } from "../../ui/grant-button.tsx";
import { ScrollBox, useGrantGate } from "../../ui/grant-text.tsx";
import { useMainArea } from "../../shell/main-area.ts";
import { PickFocus } from "../extensions/bundle-views.tsx";
import { revealIn } from "../extensions/reveal.ts";
import { wrapRows } from "../page-shell.tsx";
import { GrantsBody, ImportPreview } from "./bodies.tsx";
import { BundlesStep } from "./bundles-step.tsx";
import { cardKeys, type KeyEvent } from "./card-keys.ts";
import { CatalogsRow } from "./catalogs-row.tsx";
import { ImportTree } from "./import-step.tsx";
import { useIntro } from "./intro.tsx";
import { StepHead, WelcomeSlot } from "./step-head.tsx";
import { KeyBasics } from "./keys-step.tsx";
import type { OnboardingPage } from "./page.ts";
import { StarterCards } from "./parts.tsx";
import { ProviderList } from "./provider-list.tsx";
import { FullHeader, NarrowProgress, StepRail, stepRailLabel } from "./rail.tsx";
import { ThemeColumns } from "./theme-step.tsx";
import { useStepSpoken } from "./step-spoken.ts";

const RAIL_MIN_COLUMNS = 90;

/** Rows around the step's list besides its body text: header, title, footer and gaps. */
const CHROME_ROWS = 9;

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
  const { step, steps, skipped, connected, notice, flow, firstRun, busy } = useStore(
    page.state,
    (s) => s,
  );
  const intro = useIntro();
  const id = steps[step] ?? "";
  const last = step === steps.length - 1;
  const first = step === 0;
  const field = useRef<DirectHandle>(null);
  const search = useRef<DirectHandle>(null);
  const { below, scroller: body, track } = useMoreBelow();
  const [keysHere, setKeysHere] = useState(false);
  // A press on a bundle card holds the focus until its release: the card cursor must not leave meanwhile.
  const [onCard, setOnCard] = useState(false);

  useLayoutEffect(() => {
    // The provider step is typed into: its search field takes the focus, the others' keys do.
    (search.current ?? field.current)?.focus();
    body.current?.scrollTo(0, { smooth: false });
  }, [step, body]);

  const toolsOn = useStore(page.tools.state, (s) => s.on);
  const offering = id === "grants" && flow.created !== undefined && !flow.confirmed;
  const gate = useGrantGate(JSON.stringify([flow.created?.offer, toolsOn]));
  const allow = (): void => gate.allow(() => void page.confirmStarter());
  const area = useMainArea(false);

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
    const importing = id === "import";
    const run: Record<string, (() => void) | undefined> = importing
      ? {
          Escape: () => page.skipAll(),
          Enter: () =>
            void (page.openRow()
              ? undefined
              : flow.picked.length > 0
                ? page.previewImport()
                : page.next()),
          ArrowDown: () => page.moveFound(1),
          ArrowUp: () => page.moveFound(-1),
          " ": () => page.togglePick(),
          Space: () => page.togglePick(),
          ArrowRight: () => void (page.sideRow(1) || page.next()),
          ArrowLeft: () => void (page.sideRow(-1) || page.back()),
        }
      : {
          Escape: () => (first ? page.skipAll() : page.back()),
          ArrowRight: () => void page.next(),
          Enter: () => void page.next(),
          ArrowLeft: () => page.back(),
          s: () => (last ? undefined : page.skipStep()),
          t: () => (id === "done" ? page.tour() : undefined),
          a: () => (action === undefined ? undefined : void page.act(action)),
          m: () => (id === "provider" ? page.toggleCatalogs() : undefined),
          c: () => (id === "grants" ? allow() : undefined),
          d: () => (id === "grants" && !offering ? page.toggleDetails() : undefined),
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
    const handler = run[event.shortcutKey ?? event.key];
    if (handler === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    handler();
  };
  const { rows: screenRows, columns } = useRenderContext().viewport;
  const wide = columns >= RAIL_MIN_COLUMNS;
  // Zen is Full without sidebars: the step rail gives way to the narrow progress header.
  const rail = wide && config.ui.mode !== "zen";
  const phone = columns < config.responsive.narrowColumns;
  const tight = screenRows < config.onboarding.bundleCompactBelow;
  const contentColumns = Math.max(
    36,
    Math.min(
      id === "bundles" ? 106 : config.onboarding.cardWidth,
      rail ? columns - 26 : columns - 4,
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
  const fitted = id === "provider" || id === "theme";
  const space = gapY(tight ? 0 : 1);
  const headId = id === "done" && connected === false ? "doneNoProvider" : id;
  const title = text[`${headId}Title`] ?? headId;
  const linear = config.appearance.linear;
  const keyField = (
    <div
      data-testid="onboarding-keys"
      className="absolute"
      style={{ width: "1rem", height: "1rem" }}
      tabIndex={-1}
      onClick={() => field.current?.focus()}
    >
      <TextArea
        ref={field}
        excludeFromTabOrder
        aria-label={linear ? title : ""}
        isReadOnly
        className={() => "h-[1rem] w-full"}
        value=""
        onFocusChange={setKeysHere}
        onKeyDown={onKeyDown}
      />
    </div>
  );
  const reviewing = useStore(page.bundles.state, (s) => s.review !== undefined);
  // A sheet over the page has the keys: its arrows scroll what it says.
  const keys = reviewing || flow.preview !== undefined ? {} : cardKeys(field, onKeyDown);
  const previewing = importing && flow.picked.length > 0;
  const skipLabel = first || last ? undefined : (text["skip"] ?? "Skip");
  const nextLabel =
    (previewing
      ? text["importPreview"]
      : first
        ? text["start"]
        : last
          ? text["finish"]
          : text["next"]) ?? (last ? "Open SyPi" : "Continue");
  const footerRule = useBarRule("top");
  useStepSpoken({
    id,
    headId,
    title,
    first,
    next: nextLabel,
    skip: skipLabel,
  });
  return (
    <Refocus.Provider value={() => field.current?.focus()}>
      <div
        data-testid="onboarding-wizard"
        className={`flex flex-col flex-1 min-h-0 h-full w-full bg-canvas text-ink ${theme.typography.body}`}
        {...keys}
        {...area}
      >
        <div className="mx-auto flex flex-col flex-1 min-h-0 w-full">
          <FullHeader
            tight={tight}
            label={stepRailLabel(id, text)}
            skip={
              last
                ? undefined
                : {
                    label: text["skipAll"] ?? "Skip setup",
                    key: first && wide,
                    onPress: () => page.skipAll(),
                  }
            }
          />
          <div className="flex flex-row flex-1 min-h-0">
            {rail && (
              <StepRail
                steps={steps}
                current={step}
                skipped={skipped}
                onSelect={(index) => page.goTo(index)}
              />
            )}
            <div className="flex flex-col flex-1 min-w-0 min-h-0">
              <Reveal.Provider value={(target) => revealIn(body.current, target)}>
                <div
                  {...track}
                  className={`flex flex-col flex-1 min-h-0 overflow-y-auto ${px(phone ? 1 : 2)} ${tight ? "py-0" : "pt-2 pb-1"} ${space}`}
                >
                  <div
                    className={`mx-auto flex flex-col w-full ${id === "welcome" || fitted ? "flex-1 min-h-0" : "shrink-0"} ${space}`}
                    style={{ maxWidth: `${contentColumns}ch` }}
                  >
                    <ScrollBox.Provider value={body}>
                      {!rail && <NarrowProgress step={step} total={steps.length} stepId={id} />}
                      {id === "welcome" ? (
                        <WelcomeSlot p={intro.p} screenRows={screenRows} />
                      ) : (
                        <StepHead
                          id={headId}
                          airy={!tight}
                          badge={importing ? flow.picked.length : 0}
                        />
                      )}
                      {id === "done" && (
                        <div className="flex flex-row shrink-0">
                          <Button
                            size="compact"
                            variant="secondary"
                            iconOnly={false}
                            label={text["tourButton"] ?? "Take the tour"}
                            testId="onboarding-tour"
                            onPress={() => page.tour()}
                          />
                        </div>
                      )}
                      {action !== undefined && (
                        <ProviderList
                          page={page}
                          action={action}
                          phone={phone}
                          primary={false}
                          button={false}
                          searchRef={search}
                        />
                      )}
                      {id === "provider" && <div className="shrink-0 border-t border-hair" />}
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
                        <PickFocus.Provider value={setOnCard}>
                          <BundlesStep
                            page={page}
                            available={contentColumns}
                            compact={tight}
                            focus={keysHere || onCard}
                          />
                        </PickFocus.Provider>
                      )}
                      {id === "grants" && <GrantsBody page={page} flow={flow} gate={gate} />}
                      {importing && <ImportTree page={page} flow={flow} />}
                    </ScrollBox.Provider>
                  </div>
                </div>
              </Reveal.Provider>
              <MoreBelow below={below} scroller={body} />
              {/* Beside the words, which scroll: under them it would leave the window as they are paged. */}
              {offering && (
                <div className={`flex flex-row shrink-0 ${px(phone ? 1 : 2)}`}>
                  <GrantButton
                    refocus
                    testId="onboarding-grants-confirm"
                    size="compact"
                    rest={gate.rest}
                    pending={busy}
                    label={text[phone ? "grantsConfirm" : "grantsConfirmKeyed"] ?? ""}
                    onPress={allow}
                  />
                </div>
              )}
              {notice !== undefined && (
                <div className={`shrink-0 ${px(2)}`}>
                  <span className="text-warning break-words">{notice}</span>
                </div>
              )}
            </div>
          </div>
          {keyField}
          {importing && <ImportPreview page={page} flow={flow} notice={notice} />}
          <div
            data-testid="onboarding-footer"
            className={`flex flex-row shrink-0 items-center ${footerRule.frame} bg-surface ${tight ? "" : "min-h-[3rem]"} ${px(phone ? 1 : 2)} ${py(0)} ${gap(1)}`}
          >
            <Button
              refocus
              testId="onboarding-back"
              variant="quiet"
              lead={ascii ? "<" : "\u2039"}
              label={text["back"] ?? "Back"}
              disabled={first}
              onPress={() => page.back()}
            />
            <div className="flex-1" />
            {skipLabel !== undefined && (
              <Button
                refocus
                testId="onboarding-skip"
                variant="quiet"
                label={skipLabel}
                onPress={() => page.skipStep()}
              />
            )}
            <Button
              refocus
              testId="onboarding-next"
              variant="primary"
              label={nextLabel}
              pending={busy}
              trailing={wide ? <Kbd keys="Enter" literal on /> : undefined}
              onPress={() => void (previewing ? page.previewImport() : page.next())}
            />
            {footerRule.rule}
          </div>
        </div>
      </div>
    </Refocus.Provider>
  );
}
