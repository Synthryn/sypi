import { useContext, useEffect, useRef, type ReactElement } from "react";
import type { DirectHandle } from "sytui";
import type { ExtensionBundle } from "../../runtime/extensions.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Chip } from "../../ui/surfaces.tsx";
import { Refocus, Reveal } from "../../ui/page-focus.ts";
import { bundleCoverage, missingPlugins, type BundleOutcome, type Bundles } from "./bundles.ts";
import { Button } from "../../ui/button.tsx";
import { Heading, Row } from "./kit.tsx";
import { ReviewBody } from "./review.tsx";
import { fill } from "../../text/template.ts";

/** The glyph a bundle's icon name maps to, from the text settings an icon pack restyles. */
export function bundleGlyph(text: Readonly<Record<string, string>>, icon: string): string {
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
  slim,
}: {
  readonly bundle: ExtensionBundle;
  readonly bundles: Bundles;
  readonly focused: boolean;
  readonly chosen: boolean;
  readonly installed: readonly string[];
  readonly confirming: boolean;
  /** The Remove button shows on a bundle that has anything installed. */
  readonly removable: boolean;
  /** One row inside the card, for a short screen: the description moves under the list. */
  readonly compact: boolean;
  /** A narrow card: a slimmer icon column leaves the width to the words. */
  readonly slim: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.onboarding.text;
  const refocus = useContext(Refocus);
  const reveal = useContext(Reveal);
  const node = useRef<DirectHandle>(null);
  useEffect(() => {
    if (focused && node.current !== null) reveal(node.current);
  }, [focused, reveal]);
  const { done, total } = bundleCoverage(bundle, installed);
  const ring = chosen ? "bg-selected" : "bg-surface";
  const ringed = focused ? "ring-2 ring-ring" : "";
  const marker =
    done === total ? (
      <Chip tone="success" text={text["bundleInstalled"] ?? ""} />
    ) : done > 0 ? (
      <Chip tone="warning" text={fill(text["bundlePartial"] ?? "", { done, total })} />
    ) : (
      <span className={chosen ? "text-accent" : "text-subtle"}>
        {chosen ? text["optionOn"] : text["optionOff"]}
      </span>
    );
  const title = (
    <span
      className={`flex-1 min-w-0 ${theme.typography.strong} ${chosen ? "text-accent" : "text-ink"}`}
    >
      {bundle.title}
    </span>
  );
  const count = fill(text["bundleCount"] ?? "", { count: total });
  return (
    <div
      ref={node}
      data-testid={`bundle-card-${bundle.id}`}
      className={`flex flex-col flex-1 min-w-0 px-2 ${compact ? "" : "py-row-1"} ${ring} ${ringed} rounded-card`}
      onClick={() => {
        bundles.toggle(bundle.id);
        refocus();
      }}
    >
      <div className={`flex flex-row ${compact ? "items-center" : "items-start"} gap-2`}>
        <div
          className={`flex flex-col items-center justify-center shrink-0 text-accent`}
          style={{
            width: compact ? "4rem" : slim ? "2rem" : "6rem",
            height: compact ? "1rem" : "3rem",
          }}
        >
          <span className={theme.typography.strong}>{bundleGlyph(text, bundle.icon)}</span>
        </div>
        {compact ? (
          <>
            {title}
            <span className="text-subtle shrink-0">{count}</span>
            {marker}
          </>
        ) : (
          <div className="flex flex-col flex-1 min-w-0">
            <div className="flex flex-row items-center gap-2">
              {title}
              {marker}
            </div>
            <span className="text-ink">{bundle.description}</span>
            <span className="text-subtle break-words">
              {count}
              {" \u00b7 "}
              {bundle.plugins.join(", ")}
            </span>
          </div>
        )}
      </div>
      {removable && (
        // The one action row, as on an extension card: its Remove is the same secondary button.
        <div className="flex flex-col pt-row-1">
          <Row>
            {confirming ? (
              <>
                <span className="text-warning break-words">
                  {fill(text["bundleRemoveQuestion"] ?? "", { title: bundle.title })}
                </span>
                <Button
                  size="compact"
                  variant="destructive"
                  label={text["bundleRemoveYes"] ?? ""}
                  onPress={() => void bundles.remove(bundle.id)}
                />
                <Button
                  size="compact"
                  variant="cancel"
                  label={text["bundleBack"] ?? ""}
                  onPress={bundles.cancelRemove}
                />
              </>
            ) : (
              <Button
                size="compact"
                variant="secondary"
                icon="trash"
                iconOnly={false}
                label={text["bundleRemove"] ?? ""}
                onPress={() => void bundles.remove(bundle.id)}
              />
            )}
          </Row>
        </div>
      )}
    </div>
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
      {failing && <Heading>{text["bundleFailedHeading"] ?? ""}</Heading>}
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
}: {
  readonly bundles: Bundles;
  readonly available: number;
  readonly focus?: boolean;
  readonly removable?: boolean;
  readonly compact?: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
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
  const { gap } = theme.spacing[config.density];
  return (
    // The extra bottom rows keep the last card whole when a wrapped description is measured short.
    <div className={`flex flex-col pb-2 ${gap}`}>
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
                slim={available < config.onboarding.bundleWideFrom * 0.75}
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
          <Heading>{text["bundleFailedHeading"] ?? ""}</Heading>
          {review.failures.map(({ id, reason }) => (
            <span key={id} className="text-warning break-words">
              {fill(text["bundleFailedLine"] ?? "", { id, reason })}
            </span>
          ))}
        </div>
      )}
      {review.reviews.map((item) => (
        <div
          key={item.token}
          className={`flex flex-col gap-1 px-2 py-row-1 bg-raised rounded-card`}
        >
          <Row>
            <span className={`${theme.typography.strong} text-ink`}>{item.details.name}</span>
            <Chip
              tone="accent"
              text={fill(labels.versionLabel, { version: item.details.version })}
            />
          </Row>
          <ReviewBody details={item.details} review={item} />
        </div>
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
  if (state.chosen.length === 0) return null;
  return (
    <Row>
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
    <Row>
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
