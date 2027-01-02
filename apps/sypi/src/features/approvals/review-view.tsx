import { useContext, useEffect, useLayoutEffect, useRef, type ReactElement } from "react";
import { TextArea, useRenderContext, type DirectHandle } from "@synthryn/sytui";
import { FieldFrame } from "../../ui/text-box.tsx";
import type { ShownHunk } from "../../../../../packages/runtime/src/service/approval-hunks.ts";
import { cardIsShort } from "../../shell/shell-classes.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { KeyHints } from "../key-hints.tsx";
import { DiffBody } from "../tool-cards/diff-body.tsx";
import { showForApproval } from "../../../../../packages/runtime/src/redaction/hidden-text.ts";
import { Button } from "../../ui/button.tsx";
import { ControlHeight } from "../../ui/control-size.ts";
import { DockActions } from "../../ui/dock-card.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { Chip, ROW_SURFACE } from "../../ui/surfaces.tsx";
import { escapeTaken, modalsOpen, sheetRefocus } from "../../ui/modals-open.ts";
import { cardFocus } from "./above-sheets.tsx";
import type { Approvals } from "./model.ts";
import type { ReviewPlan } from "./review.ts";
import { fill } from "../../text/template.ts";
import { useGuard } from "../../ui/press-guard.ts";
import { KeyCatcher } from "../key-catcher.tsx";

/** Keeps the shared review on the changes of `plan`, all of them kept at first when `all`; none without a plan. */
export function useReview(
  { review }: Approvals,
  visible: boolean,
  plan: ReviewPlan | undefined,
  request: string | undefined,
  all: boolean,
): void {
  useEffect(() => {
    if (!visible) return;
    if (request !== undefined && plan !== undefined)
      review.open(
        request,
        plan.hunks.map((hunk) => hunk.newText),
        all,
      );
    else review.close();
  }, [visible, request, plan, review, all]);
}

interface KeyEvent {
  readonly key: string;
  readonly shortcutKey?: string;
  readonly modifiers: readonly string[];
  readonly repeat?: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

const patchOf = (hunk: ShownHunk): string =>
  [
    hunk.header,
    ...hunk.lines.map((line) => `${line.kind}${showForApproval(line.text, "\t")}`),
  ].join("\n");

const keyName = (event: KeyEvent): string =>
  event.key === " " ? "space" : (event.shortcutKey ?? event.key).toLowerCase();

const handled = (event: KeyEvent, run: () => void): void => {
  event.preventDefault();
  event.stopPropagation();
  run();
};

/** The field a change's new text is rewritten in; it takes the keys while it is on screen. */
function RewriteField({
  text,
  approvals,
}: {
  readonly text: string;
  readonly approvals: Approvals;
}): ReactElement {
  const { config } = useEnvironment();
  const { review } = approvals;
  const field = useRef<DirectHandle>(null);
  useEffect(() => field.current?.focus(), []);
  const onKeyDown = (event: KeyEvent): void => {
    if (event.key === "Escape")
      handled(event, () => {
        escapeTaken();
        review.stopEdit();
      });
    else if (event.modifiers.includes("ctrl") && keyName(event) === config.approvals.reviewKeyReset)
      handled(event, () => review.undoTyped());
  };
  return (
    <FieldFrame
      bordered
      fill="bg-raised"
      className="flex flex-col shrink-0"
      style={{ height: `${Math.min(10, text.split("\n").length + 2)}rem` }}
    >
      <TextArea
        data-testid={"approval-review-edit"}
        ref={field}
        className={() => "h-full w-full text-ink"}
        value={text}
        onChange={(value) => review.type(value)}
        onKeyDown={onKeyDown}
      />
    </FieldFrame>
  );
}

const hunkId = (at: number): string => `approval-review-option-${at}`;

/** Each change of an edit as a card: a checkbox, its diff and, once rewritten, the text typed for it. */
export function ReviewList({
  hunks,
  masked,
  approvals,
}: {
  readonly hunks: readonly ShownHunk[];
  readonly masked: readonly number[];
  readonly approvals: Approvals;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const settings = config.approvals;
  const { review } = approvals;
  const state = useStore(review.state, (value) => value);
  const rows = useRef<(DirectHandle | null)[]>([]);
  const { gap } = theme.spacing[config.density];

  // The change under the cursor starts at the top of the scrolling part, as much of it as fits.
  useEffect(() => {
    const box = approvals.scrollBox.current;
    const frame = box?.getRect();
    const at = box?.getScroll();
    const rect = rows.current[state.cursor]?.getRect();
    if (box && frame && at && rect)
      box.scrollTo(Math.max(0, at.offset.row + rect.row - frame.row), { smooth: false });
  }, [state.cursor, approvals.scrollBox]);

  return (
    <div className="flex flex-col shrink-0">
      {hunks.map((hunk, at) => {
        const kept = state.kept[at] === true;
        const typed = state.typed[at];
        const rewritten = typed !== undefined && typed !== hunk.newText;
        const here = at === state.cursor;
        return (
          <div
            key={at}
            ref={(node) => {
              rows.current[at] = node;
            }}
            className={`flex flex-col shrink-0 ${here ? "bg-selected" : "bg-surface"} rounded-row`}
          >
            <button
              id={hunkId(at)}
              role="option"
              aria-posinset={at + 1}
              aria-setsize={hunks.length}
              aria-selected={kept}
              data-testid={`approval-review-hunk-${at}`}
              className={`flex flex-row items-center shrink-0 px-2 ${gap} rounded-row ${ROW_SURFACE}`}
              onClick={() => review.pick(at)}
            >
              <span className={kept ? "text-primary" : "text-subtle"}>
                {kept ? settings.reviewCheckOn : settings.reviewCheckOff}
              </span>
              <span className={`${theme.typography.strong} ${kept ? "text-ink" : "text-subtle"}`}>
                {fill(settings.reviewHunk, {
                  n: String(at + 1),
                  total: String(hunks.length),
                  line: String(hunk.line),
                  added: String(hunk.added),
                  removed: String(hunk.removed),
                })}
              </span>
              <span className="text-success">{`+${hunk.added}`}</span>
              <span className="text-danger">{`-${hunk.removed}`}</span>
              {rewritten && <Chip tone="accent" text={settings.reviewEdited} />}
              {masked.includes(at) && <span className="text-subtle">{settings.reviewMasked}</span>}
            </button>
            <div className="flex flex-col bg-canvas">
              <DiffBody diff={patchOf(hunk)} bare whole />
            </div>
            {kept && here && state.editing && (
              <RewriteField text={typed ?? hunk.newText} approvals={approvals} />
            )}
            {kept && rewritten && !(here && state.editing) && (
              <div className="flex flex-col px-2 bg-canvas">
                {typed.split("\n").map((line, index) => (
                  <span key={index} className={`${theme.typography.mono} text-primary break-words`}>
                    {`+ ${line}`}
                  </span>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * The key hints and the box that takes the keys while the review is open (outside the scrolling
 * part, so focusing it never scrolls the changes): the keys named in the settings move, keep or
 * drop and rewrite; Enter applies what is kept. The composer gets the keys back afterwards.
 */
export function ReviewKeys({
  approvalId,
  masked,
  approvals,
  onLeave,
  page,
  floating = false,
}: {
  readonly approvalId: string;
  readonly masked: readonly number[];
  readonly approvals: Approvals;
  /** Esc: back to the whole diff and the usual answers. */
  readonly onLeave: () => void;
  /** How often a press went to the first unread row: one on the line that offers it moves the focus away. */
  readonly page: number;
  /** The card floats above a sheet: the keys belong to the sheet until the card is used. */
  readonly floating?: boolean;
}): ReactElement {
  const { config, actions } = useEnvironment();
  const settings = config.approvals;
  const { review } = approvals;
  const state = useStore(review.state, (value) => value);
  const keys = useRef<DirectHandle>(null);
  // Where fingers answer, the key hints give their rows to a change that does not fit.
  const crowded = useContext(ControlHeight) === "row";
  const { fingers } = useMetrics();
  const short = cardIsShort(useRenderContext().viewport.rows) || (fingers && crowded);
  // The card takes the keys as it appears: until then, what was typed for the composer changes nothing.
  const ready = useGuard(config.ask.permissionGuardMillis);

  useEffect(() => {
    return () => {
      // Behind an open sheet the keys belong to the sheet, not the composer.
      if (modalsOpen.get() === 0 && actions.get("composer.focus") !== undefined)
        void actions.run("composer.focus");
    };
  }, [actions]);
  // Left above a sheet, the review gives the keys back to what had them there. In the same commit as
  // its key field goes: SyTUI would else focus the sheet's first control, its close button.
  useLayoutEffect(
    () => () => {
      if (cardFocus.current) sheetRefocus.current?.();
    },
    [],
  );
  // A click on a change or a button moves the focus away; every change of the review takes it back.
  // In an open sheet the keys are the sheet's until the person is on the card (a click, or Tab).
  useEffect(() => {
    if (!state.editing && (!floating || cardFocus.current)) keys.current?.focus();
  }, [state.editing, state.cursor, state.kept, page, floating]);

  const onKeyDown = (event: KeyEvent): void => {
    if (event.modifiers.length > 0) return;
    const key = keyName(event);
    const acts =
      key === "enter" ||
      key === settings.reviewKeyToggle ||
      key === settings.reviewKeyAll ||
      key === settings.reviewKeyNone ||
      key === settings.reviewKeyEdit;
    if (acts && (!ready || (key === "enter" && event.repeat === true)))
      return handled(event, () => undefined);
    if (key === "arrowdown" || key === settings.reviewKeyNext) handled(event, () => review.move(1));
    else if (key === "arrowup" || key === settings.reviewKeyPrev)
      handled(event, () => review.move(-1));
    else if (key === settings.reviewKeyToggle) handled(event, () => review.toggle());
    else if (key === settings.reviewKeyAll) handled(event, () => review.keepAll(true));
    else if (key === settings.reviewKeyNone) handled(event, () => review.keepAll(false));
    else if (key === settings.reviewKeyEdit)
      handled(event, () => {
        if (settings.reviewEdit && !masked.includes(state.cursor)) review.startEdit();
      });
    else if (key === "enter") handled(event, () => void approvals.decide(approvalId, "once"));
    else if (key === "escape")
      handled(event, () => {
        escapeTaken();
        onLeave();
      });
    else if (event.key.length === 1) event.preventDefault();
  };

  const hints = fill(state.editing ? settings.reviewEditHints : settings.reviewHints, {
    next: settings.reviewKeyNext,
    prev: settings.reviewKeyPrev,
    toggle: settings.reviewKeyToggle,
    all: settings.reviewKeyAll,
    none: settings.reviewKeyNone,
    edit: settings.reviewKeyEdit,
    reset: settings.reviewKeyReset,
  });
  return (
    <div className={`flex flex-col shrink-0 ${short ? "relative h-0" : ""}`}>
      {!short && <KeyHints hints={hints} wrap />}
      {/* On a short window the key catcher lies over the empty start of the answers row, not on a row of its own. */}
      <div
        className={short ? "absolute top-0 left-0" : ""}
        style={{ width: "1rem", height: "1rem" }}
      >
        <KeyCatcher
          testId="approval-review-keys"
          role="listbox"
          label="Changes to keep"
          active={hunkId(state.cursor)}
          multiselectable
          catcherRef={keys}
          onKeyDown={onKeyDown}
        />
      </div>
    </div>
  );
}

/** Apply what is kept, deny, or go back to the whole change. */
export function ReviewButtons({
  approvalId,
  total,
  flush,
  approvals,
  onLeave,
}: {
  readonly approvalId: string;
  readonly total: number;
  /** The line above says the changes go on, so no air is kept there. */
  readonly flush: boolean;
  readonly approvals: Approvals;
  readonly onLeave: () => void;
}): ReactElement {
  const { config } = useEnvironment();
  const settings = config.approvals;
  const { columns } = useRenderContext().viewport;
  // The words of the third answer do not fit beside the other two on a phone: its icon stands for it.
  const narrow = columns < config.responsive.narrowColumns;
  const state = useStore(approvals.review.state, (value) => value);
  const kept = state.kept.filter(Boolean).length;
  return (
    <DockActions flush={flush}>
      <Button
        testId="approval-review-whole"
        label={settings.reviewWhole}
        icon="panels"
        variant="quiet"
        iconOnly={narrow}
        onPress={onLeave}
      />
      <div className="flex flex-row gap-col-1 shrink-0">
        <Button
          testId="approval-review-deny"
          label={settings.deny}
          icon="danger"
          variant="secondary"
          iconOnly={false}
          onPress={() => void approvals.decide(approvalId, "deny")}
        />
        <Button
          testId="approval-review-apply"
          label={fill(settings.reviewApply, { kept: String(kept), total: String(total) })}
          icon="success"
          variant="primary"
          iconOnly={false}
          disabled={kept === 0}
          onPress={() => void approvals.decide(approvalId, "once")}
        />
      </div>
    </DockActions>
  );
}
