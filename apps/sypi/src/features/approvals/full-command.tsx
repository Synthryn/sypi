import { hintKey } from "../../actions/hint-keys.ts";
import { showForApproval } from "../../../../../packages/runtime/src/redaction/hidden-text.ts";
import { maskForApproval, maskPatchForApproval } from "../../redaction.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { useContext, useMemo, type ReactElement, type ReactNode } from "react";
import { formatChord } from "../../actions/chord-text.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { ApprovalChoice } from "../../runtime/control.ts";
import type { ApprovalDetail } from "../../state/entities.ts";
import { Button } from "../../ui/button.tsx";
import { ControlHeight } from "../../ui/control-size.ts";
import { DockActions, DockCard, FINGER_GAP, useRoomy } from "../../ui/dock-card.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { cutLine } from "../../ui/long-text.ts";
import { GOES_ON } from "../tool-cards/diff-fit.ts";
import { Icon } from "../../ui/icon.tsx";
import { Kbd } from "../../ui/kbd.tsx";
import { gap, HALF_PAD_Y, px, py } from "../../ui/space.ts";
import { Chip } from "../../ui/surfaces.tsx";
import { APPROVAL_ACTIONS, withCount, type Approvals } from "./model.ts";
import { MoreMenu, type MoreItem } from "./more-menu.tsx";
import type { ScrollTrack } from "../../ui/read-to-end.tsx";

/**
 * The Full interface's command approval, as the transcript's card: a title row with a status pill,
 * the folder and command under a hairline, and the answers in a row under another.
 */
export function FullCommandCard({
  title,
  waiting,
  maxRows,
  crowded,
  scrollBox,
  body,
  bodyKey,
  track,
  moreBelow,
  status,
  answers,
}: {
  readonly title: string;
  readonly waiting: string;
  readonly maxRows: number;
  /** The body has not fitted. */
  readonly crowded: boolean;
  readonly scrollBox: Approvals["scrollBox"];
  readonly body: ReactNode;
  /** Another one draws the body afresh, so that it is measured again. */
  readonly bodyKey: string;
  /** Measures the body, so the card knows when all of it has been in sight. */
  readonly track: ScrollTrack;
  /** The line saying the body goes on. */
  readonly moreBelow: ReactNode;
  /** Stays in sight below the scrolling body. */
  readonly status: ReactNode;
  readonly answers: ReactNode;
}): ReactElement {
  const { theme } = useEnvironment();
  const { fingers } = useMetrics();
  // A short window keeps its rows for the command: first the hairlines go, then the title row.
  const bare = maxRows < 8;
  const rule = maxRows < 10 ? "" : "border-t border-hair";
  // On pixels half a row of air takes a whole one from the text: what does not fit needs it more.
  const pad = useRoomy() || !crowded ? HALF_PAD_Y : "";
  return (
    // The answers are one row each, like the transcript card's, so every button of this card is.
    <DockCard maxRows={maxRows} flush oneRow crowded={crowded}>
      {!bare && (
        <div className={`flex flex-row items-center shrink-0 ${gap(1)} ${px(2)} ${py(0)} ${pad}`}>
          <Icon name="shield" className="text-subtle" />
          <span className={`min-w-0 truncate shrink ${theme.typography.strong} text-ink`}>
            {title}
          </span>
          <div className="flex-1" />
          <Chip text={waiting} tone="warning" />
        </div>
      )}
      <div
        key={bodyKey}
        ref={scrollBox}
        className={`flex flex-col min-h-[1rem] shrink overflow-y-auto ${rule} ${px(2)} ${py(0)}`}
        {...track}
      >
        {body}
      </div>
      {moreBelow}
      <div className={`flex flex-col shrink-0 ${px(2)}`}>{status}</div>
      <div
        className={`flex flex-row flex-wrap items-center shrink-0 ${rule} ${fingers ? FINGER_GAP : "gap-x-col-1"} pl-col-2 pr-col-1 ${py(0)} ${pad}`}
      >
        {answers}
      </div>
    </DockCard>
  );
}

/** What the runtime says about a request: why it cannot be remembered or is always asked. */
export function ApprovalNotes({
  detail,
}: {
  readonly detail: ApprovalDetail | undefined;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const settings = config.approvals;
  return (
    <>
      {detail?.unavailable !== undefined && (
        <span className={`shrink-0 text-subtle ${theme.typography.callout}`}>
          {detail.unavailable}
        </span>
      )}
      {detail?.critical !== undefined && (
        <span className="text-danger shrink-0">
          {settings.criticalLabel.replace("{reason}", detail.critical)}
        </span>
      )}
      {detail?.diff?.shrinks !== undefined && (
        <span className="text-warning shrink-0">
          {settings.removesMost
            .replace("{from}", String(detail.diff.shrinks.from))
            .replace("{to}", String(detail.diff.shrinks.to))}
        </span>
      )}
    </>
  );
}

/**
 * What stands over a file change or a plugin's arguments, in the scrolling part, for a path or a
 * package's own words can be any length: what cannot be shown, folders it would create, and, where
 * the card has no scope line, what "Always allow" (`always`) would cover.
 */
export function RequestNotes({
  detail,
  always,
}: {
  readonly detail: ApprovalDetail | undefined;
  readonly always: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const settings = config.approvals;
  return (
    <>
      {detail?.unshown !== undefined && (
        <div className="flex flex-col shrink-0 text-warning">
          {cutLine(detail.unshown).map((piece, at) => (
            <span key={at} className="shrink-0 break-words">
              {piece}
            </span>
          ))}
        </div>
      )}
      {detail?.createsFolders !== undefined && (
        <span className="text-warning shrink-0 break-words">
          {settings.createsFolder.replace("{folders}", detail.createsFolders.join(", "))}
        </span>
      )}
      {always && detail?.covers !== undefined && (
        <span className={`shrink-0 text-subtle break-words ${theme.typography.callout}`}>
          {`${settings.always}: ${detail.covers}`}
        </span>
      )}
    </>
  );
}

/** What allowing a plugin's tool means, with a row of `air` over it where the card has one to give. */
export function RunsToolNote({ air }: { readonly air: boolean }): ReactElement {
  const { config, theme } = useEnvironment();
  return (
    <span className={`shrink-0 text-subtle ${theme.typography.footnote} ${air ? "pt-row-1" : ""}`}>
      {config.approvals.runsTool}
    </span>
  );
}

/** What follows the arguments: lines left out, an answer in flight, a failed answer. */
export function ApprovalStatus({
  hidden,
  off,
  sending,
  failure,
}: {
  readonly hidden: number;
  /** The settings leave the arguments or the change off the card. */
  readonly off: boolean;
  readonly sending: boolean;
  readonly failure: string | undefined;
}): ReactElement {
  const { config } = useEnvironment();
  const settings = config.approvals;
  return (
    <>
      {off && <span className="shrink-0 text-warning">{settings.detailsOff}</span>}
      {hidden > 0 && <span className="text-subtle">{withCount(settings.overflow, hidden)}</span>}
      {sending && <span className="text-subtle">{settings.sending}</span>}
      {failure !== undefined && (
        <span className="text-danger">{`${settings.failed}: ${failure}`}</span>
      )}
    </>
  );
}

/** The card's answers, in one row where they fit, each with its key cap; Deny is quiet red text. */
export function FullAnswers({
  choices,
  chords,
  narrow,
  more,
  approvals,
  approvalId,
}: {
  readonly choices: readonly ApprovalChoice[];
  readonly chords: ReadonlyMap<string, readonly string[]>;
  readonly narrow: boolean;
  readonly more: readonly MoreItem[];
  readonly approvals: Approvals;
  readonly approvalId: string;
}): ReactElement {
  const { config } = useEnvironment();
  const settings = config.approvals;
  return (
    <>
      <MoreMenu items={more} approvals={approvals} />
      {choices.toReversed().map((choice) => {
        const chord = hintKey(chords.get(APPROVAL_ACTIONS[choice]) ?? []);
        return (
          <Button
            key={choice}
            testId={`approval-${choice}`}
            label={settings[choice]}
            trailing={
              settings.showKeys && !narrow && chord !== undefined ? (
                <Kbd keys={chord} on={choice === "once"} />
              ) : undefined
            }
            variant={choice === "once" ? "primary" : choice === "deny" ? "quiet" : "secondary"}
            {...(choice === "deny" ? { className: "text-danger" } : {})}
            iconOnly={false}
            onPress={() => void approvals.decide(approvalId, choice)}
          />
        );
      })}
    </>
  );
}

/** The docked card's answers: buttons, or Minimal's line of keys. */
export function DockAnswers({
  minimal,
  loading,
  flush,
  choices,
  inline,
  chords,
  label,
  more,
  approvals,
  approvalId,
}: {
  readonly minimal: boolean;
  /** The details have not arrived: the request can only be denied. */
  readonly loading: boolean;
  /** The line above says the request goes on, so no air is kept there. */
  readonly flush: boolean;
  readonly choices: readonly ApprovalChoice[];
  /** Those with a place on the card; the rest are in the menu. */
  readonly inline: readonly ApprovalChoice[];
  readonly chords: ReadonlyMap<string, readonly string[]>;
  readonly label: (choice: ApprovalChoice) => string;
  readonly more: readonly MoreItem[];
  readonly approvals: Approvals;
  readonly approvalId: string;
}): ReactElement {
  const { config } = useEnvironment();
  const settings = config.approvals;
  const loadingNote = loading && <span className="shrink-0 text-subtle">{settings.loading}</span>;
  if (minimal)
    return (
      <div className="flex flex-row items-center shrink-0 gap-col-1 pl-col-2">
        {loadingNote}
        <span className="min-w-0 text-warning break-words">
          {(loading ? inline : choices)
            .map((choice) => {
              const chord = hintKey(chords.get(APPROVAL_ACTIONS[choice]) ?? []);
              return chord === undefined ? choice : `${formatChord(chord)} ${choice}`;
            })
            .join(" \u00b7 ")}
        </span>
      </div>
    );
  return (
    <DockActions flush={flush}>
      {loadingNote}
      <MoreMenu items={more} approvals={approvals} />
      {inline.toReversed().map((choice) => (
        <Button
          key={choice}
          testId={`approval-${choice}`}
          label={label(choice)}
          {...(choice === "once"
            ? { icon: "success" as const }
            : choice === "deny"
              ? { icon: "danger" as const }
              : {})}
          variant={choice === "once" ? "primary" : choice === "deny" ? "cancel" : "secondary"}
          iconOnly={false}
          onPress={() => void approvals.decide(approvalId, choice)}
        />
      ))}
    </DockActions>
  );
}

export function DetailToggle({
  testId = "approval-detail-toggle",
  open,
  onPress,
}: {
  readonly testId?: string;
  readonly open: boolean;
  readonly onPress: () => void;
}): ReactElement {
  const { config } = useEnvironment();
  const crowded = useContext(ControlHeight) === "row";
  const flush = !useRoomy() && crowded;
  return (
    <div className={`flex flex-row shrink-0 ${flush ? "" : "pixel:pt-[0.5rem]"}`}>
      <Button
        testId={testId}
        label={open ? config.approvals.collapse : config.approvals.expand}
        variant="quiet"
        iconOnly={false}
        onPress={onPress}
      />
    </div>
  );
}

/** The request's arguments, one line each; a command's folder line is dim. Clipped to the configured rows until opened. */
export function ArgumentLines({
  lines,
  command,
  clipped,
  indent,
}: {
  readonly lines: readonly string[];
  readonly command: boolean;
  readonly clipped: boolean;
  readonly indent: boolean;
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  if (lines.length === 0) return null;
  return (
    <div
      // The lines never shrink: the card's own scroll is what measures them.
      className={`flex flex-col overflow-y-auto shrink-0 ${clipped ? `max-h-[${config.approvals.codeRows}rem]` : ""}`}
    >
      {lines.map((line, index) =>
        // SyTUI refuses a frame that holds a text over 64 KiB, so a very long line is several.
        cutLine(line).map((piece, at) => (
          <span
            key={`${index}-${at}`}
            className={`${theme.typography.mono} break-words shrink-0 ${command && line.startsWith("in ") ? "text-subtle" : "text-ink"} ${indent ? "pl-col-2" : ""}`}
          >
            {at === 0 ? piece : `${GOES_ON}${piece}`}
          </span>
        )),
      )}
    </div>
  );
}

/** A change's lines as an approval draws them: secrets masked, hidden characters written out. */
function maskedPatch(
  patch: string | undefined,
  config: SypiConfig,
): { readonly lines: string[]; readonly masked: boolean } {
  if (patch === undefined) return { lines: [], masked: false };
  // A plugin names the cell or action after the path (`path · cell 3`).
  const path = (patch.split("\n", 1)[0]?.replace(/^--- /u, "") ?? "").split(" · ")[0] ?? "";
  const shown = maskPatchForApproval(patch, path, config);
  return {
    lines: shown.split("\n").map((line) => showForApproval(line, "\t")),
    masked: shown !== patch,
  };
}

/** The words of a request as its card draws them. Masking a long one takes a while, so it is done once, not at every step of the scrolling. */
export function useMasked(
  detail: ApprovalDetail | undefined,
  config: SypiConfig,
  showDiff: boolean,
): { readonly args: string; readonly patch: ReturnType<typeof maskedPatch> } {
  const change = showDiff ? detail?.diff?.patch : undefined;
  const words = detail?.arguments ?? "";
  const args = useMemo(() => maskForApproval(words, config), [words, config]);
  const patch = useMemo(() => maskedPatch(change, config), [change, config]);
  return { args, patch };
}
