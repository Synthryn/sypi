import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { useFocusManagerRef, type DirectHandle } from "@synthryn/sytui";
import type { ExtensionBundle } from "../../runtime/extensions.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Refocus, Reveal } from "../../ui/page-focus.ts";
import { bundleCoverage, missingPlugins, type BundleOutcome, type Bundles } from "./bundles.ts";
import { Button } from "../../ui/button.tsx";
import { Card, Chip, SectionHeader } from "../../ui/surfaces.tsx";
import { ListRow } from "../../ui/list.tsx";
import { EDGE_PAD, gap, gapY, px } from "../../ui/space.ts";
import {
  BundleDescription,
  BundleMarker,
  BundleRemoveRow,
  IconTile,
} from "./bundle-card-parts.tsx";
import { ReviewBody } from "./review.tsx";
import { fill } from "../../text/template.ts";
import { Row } from "../../ui/layout.tsx";

/** Told when a card's head takes or leaves the focus: a press moves it there before the release. */
export const PickFocus = createContext<(on: boolean) => void>(() => undefined);

/** The glyph a bundle's icon name maps to, from the text settings an icon pack restyles. */
function bundleGlyph(text: Readonly<Record<string, string>>, icon: string): string {
  const key = `bundleIcon${icon.charAt(0).toUpperCase()}${icon.slice(1)}`;
  return text[key] ?? text["bundleIconDefault"] ?? "";
}

function BundleCard({
  bundle,
  bundles,
  focused,
  chosen,
  installed,
  confirming,
  removable,
  compact,
  keyed,
}: {
  readonly bundle: ExtensionBundle;
  readonly bundles: Bundles;
  readonly focused: boolean;
  readonly chosen: boolean;
  readonly installed: readonly string[];
  readonly confirming: boolean;
  /** The Remove button shows on a bundle that has anything installed. */
  readonly removable: boolean;
  /** One row inside the card, for a short screen. */
  readonly compact: boolean;
  /** A key field drives the grid, so the card answers the pointer only. */
  readonly keyed: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.onboarding.text;
  const refocus = useContext(Refocus);
  const reveal = useContext(Reveal);
  const onPickFocus = useContext(PickFocus);
  const node = useRef<DirectHandle>(null);
  const focus = useFocusManagerRef(node);
  const [open, setOpen] = useState(false);
  const back = useStore(bundles.state, (s) => s.back === bundle.id);
  useEffect(() => {
    if (focused && node.current !== null) reveal(node.current);
  }, [focused, reveal]);
  // Back from the review: the card the person came from takes the focus, so
  // focus is not left to the sheet's repair, which picks the first thing drawn. The card has no place
  // until its first layout, so it scrolls into view then.
  const returning = useRef(false);
  useEffect(() => {
    if (!back) return;
    bundles.state.set((s) => ({ ...s, back: undefined }));
    // A key field keeps the focus and its cursor card is revealed already.
    if (keyed) return refocus();
    returning.current = true;
    focus.focusFirst();
  }, [back, bundles, focus, keyed, refocus]);
  const placed = (): void => {
    if (!returning.current || node.current === null) return;
    returning.current = false;
    reveal(node.current);
  };
  const { done, total } = bundleCoverage(bundle, installed);
  const glyph = bundleGlyph(text, bundle.icon);
  const count =
    total === 1
      ? (text["bundleCountOne"] ?? "")
      : fill(text["bundleCount"] ?? "", { count: total });
  const review = (
    <Button
      testId={`bundle-plugins-${bundle.id}`}
      size="compact"
      variant="secondary"
      label={(open ? text["bundleHidePlugins"] : text["bundleShowPlugins"]) ?? ""}
      onPress={() => setOpen((was) => !was)}
    />
  );
  const title = (
    <span
      className={`flex-1 min-w-0 truncate ${theme.typography.strong} ${chosen ? "text-primary" : "text-ink"}`}
    >
      {bundle.title}
    </span>
  );
  const toggle = (): void => {
    bundles.toggle(bundle.id);
    // A key field moves the cursor and keeps the focus; without one the card holds it.
    if (keyed) refocus();
  };
  // The card's head picks the bundle; its own buttons sit beside and under it.
  const pick = (children: ReactNode): ReactElement => (
    <div
      className="flex flex-col flex-1 min-w-0 -mx-col-1"
      onFocusWithin={() => onPickFocus(true)}
      onBlurWithin={() => onPickFocus(false)}
    >
      <ListRow
        testId={`bundle-pick-${bundle.id}`}
        title={bundle.title}
        plain="inset"
        tabStop={!keyed}
        reveal={false}
        onPress={toggle}
      >
        {children}
      </ListRow>
    </div>
  );
  return (
    <Card
      ref={node}
      data-testid={`bundle-card-${bundle.id}`}
      onLayoutChange={placed}
      flush
      fill={chosen ? "bg-selected" : "bg-surface"}
      outline={focused ? "border-ring" : chosen ? "border-primary" : "border-border"}
      className={`flex-1 min-w-0 ${px(1)} ${EDGE_PAD}`}
    >
      {compact ? (
        <div className={`flex flex-row items-center ${gap(1)}`}>
          {pick(
            <div className={`flex flex-row flex-1 min-w-0 items-center ${gap(1)}`}>
              <span className={`w-[2ch] shrink-0 text-primary ${theme.typography.strong}`}>
                {glyph}
              </span>
              {title}
              <span className="text-subtle shrink-0">{count}</span>
              <BundleMarker done={done} total={total} chosen={chosen} />
            </div>,
          )}
          {review}
        </div>
      ) : (
        <>
          {pick(
            <div className={`flex flex-row flex-1 min-w-0 items-center ${gap(1)}`}>
              <IconTile glyph={glyph} chosen={chosen} />
              <div className="flex flex-col flex-1 min-w-0">
                <div className={`flex flex-row items-center ${gap(1)}`}>
                  {title}
                  <BundleMarker done={done} total={total} chosen={chosen} />
                </div>
                <BundleDescription text={bundle.description} full={focused} />
              </div>
            </div>,
          )}
          <div className={`flex flex-row items-center ${gap(1)}`}>
            <span className="flex-1 min-w-0 text-ink truncate">{count}</span>
            {review}
          </div>
        </>
      )}
      {open && <span className="text-subtle break-words">{bundle.plugins.join(", ")}</span>}
      {removable && <BundleRemoveRow bundle={bundle} bundles={bundles} confirming={confirming} />}
    </Card>
  );
}

/** The result of the last install or removal: a count, then every package that did not complete. */
export function BundleOutcomeNote({ outcome }: { readonly outcome: BundleOutcome }): ReactElement {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  const counts = { done: outcome.done.length, total: outcome.total };
  const failing = outcome.failed.length > 0;
  return (
    <div className="flex flex-col">
      <span className={failing ? "text-warning" : "text-success"}>
        {fill(
          (outcome.kind === "install"
            ? text["bundleInstalledNotice"]
            : text["bundleRemovedNotice"]) ?? "",
          counts,
        )}
      </span>
      {failing && <SectionHeader title={text["bundleFailedHeading"] ?? ""} />}
      {outcome.failed.map(({ id, reason }) => (
        <span key={id} className="text-warning break-words">
          {fill(text["bundleFailedLine"] ?? "", { id, reason })}
        </span>
      ))}
    </div>
  );
}

/**
 * The bundles as large cards that toggle on a tap: one column on a narrow card, two on a wide
 * one. `available` is the columns the grid may use; `focus` draws the keyboard cursor; `compact`
 * is for a short screen.
 */
export function BundleGrid({
  bundles,
  available,
  focus = false,
  removable = false,
  compact = false,
  keyed = false,
}: {
  readonly bundles: Bundles;
  readonly available: number;
  readonly focus?: boolean;
  readonly removable?: boolean;
  readonly compact?: boolean;
  /** A key field moves the cursor and picks; the cards never take focus from it. */
  readonly keyed?: boolean;
}): ReactElement {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  const state = useStore(bundles.state, (s) => s);
  if (state.bundles.length === 0)
    return (
      <span className="text-subtle break-words">
        {state.status === "loading" || state.status === "idle"
          ? text["bundlesLoading"]
          : (state.error ?? text["bundlesNone"])}
      </span>
    );
  const perRow = available >= config.onboarding.bundleWideFrom ? 2 : 1;
  const rows = Array.from({ length: Math.ceil(state.bundles.length / perRow) }, (_, at) =>
    state.bundles.slice(at * perRow, (at + 1) * perRow),
  );
  // Half a row between cards on pixels; on cells their borders part them.
  return (
    <div className="flex flex-col pixel:gap-y-[0.5rem]">
      {rows.map((row) => (
        <div key={row.map(({ id }) => id).join()} className="flex flex-row">
          {row.map((bundle, at) => (
            <div
              key={bundle.id}
              className={`flex flex-col ${perRow === 2 ? "w-1/2" : "w-full"} ${perRow === 2 ? (at === 0 ? "pr-1" : "pl-1") : ""}`}
            >
              <BundleCard
                bundle={bundle}
                bundles={bundles}
                focused={focus && state.bundles[state.cursor]?.id === bundle.id}
                chosen={state.chosen.includes(bundle.id)}
                installed={state.installed}
                confirming={state.confirming === bundle.id}
                removable={removable && bundleCoverage(bundle, state.installed).done > 0}
                compact={compact}
                keyed={keyed}
              />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** The combined review: every package's impact, one after the other, then what could not be read. */
export function BundleReviewBody({ bundles }: { readonly bundles: Bundles }): ReactElement | null {
  const { config, theme } = useEnvironment();
  const text = config.onboarding.text;
  const review = useStore(bundles.state, (s) => s.review);
  if (review === undefined) return null;
  const labels = config.extensions;
  return (
    <div className={`flex flex-col ${theme.spacing[config.density].gap}`}>
      <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
        {fill(text["bundleReviewTitle"] ?? "", { count: review.reviews.length })}
      </span>
      <span className="text-subtle break-words">{text["bundleReviewNote"]}</span>
      {review.failures.length > 0 && (
        <div className="flex flex-col">
          <SectionHeader title={text["bundleFailedHeading"] ?? ""} />
          {review.failures.map(({ id, reason }) => (
            <span key={id} className="text-warning break-words">
              {fill(text["bundleFailedLine"] ?? "", { id, reason })}
            </span>
          ))}
        </div>
      )}
      {review.reviews.map((item) => (
        <Card key={item.token} className={gapY(1)}>
          <Row wrap>
            <span className={`${theme.typography.strong} text-ink`}>{item.details.name}</span>
            <Chip
              tone="accent"
              text={fill(labels.versionLabel, { version: item.details.version })}
            />
          </Row>
          <ReviewBody details={item.details} review={item} />
        </Card>
      ))}
    </div>
  );
}

/**
 * What the Bundles tab can do next: Review the chosen bundles, or Install / Back once the combined
 * review is up. Nothing when no bundle is chosen. A sheet draws it in its footer so it stays in view.
 */
export function BundleActions({ bundles }: { readonly bundles: Bundles }): ReactElement | null {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  const state = useStore(bundles.state, (s) => s);
  if (state.review !== undefined)
    return (
      <BundleReviewButtons
        bundles={bundles}
        count={state.review.reviews.length}
        busy={state.busy}
      />
    );
  if (state.chosen.length === 0 && state.custom.length === 0) return null;
  return (
    <Row wrap>
      <Button
        testId="bundles-review"
        variant="primary"
        disabled={state.busy}
        label={fill(text["bundleReview"] ?? "", {
          count: missingPlugins(state, state.chosen).length,
        })}
        onPress={() => void bundles.reviewChosen()}
      />
    </Row>
  );
}

/** Install every reviewed package, or go back; Install is absent when nothing could be read. */
export function BundleReviewButtons({
  bundles,
  count,
  busy,
}: {
  readonly bundles: Bundles;
  readonly count: number;
  readonly busy: boolean;
}): ReactElement {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  return (
    <Row wrap>
      <Button
        testId="bundles-review-back"
        variant="cancel"
        disabled={busy}
        label={text["bundleBack"] ?? ""}
        onPress={bundles.cancelReview}
      />
      {count > 0 && (
        <Button
          testId="bundles-review-install"
          variant="primary"
          disabled={busy}
          label={fill(text["bundleInstallAll"] ?? "", { count })}
          onPress={() => void bundles.installReviewed()}
        />
      )}
    </Row>
  );
}
