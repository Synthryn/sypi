/** @jsxImportSource @sytui/react */
import { Fragment, type ReactNode } from "react";
import { OwnActions, commandSegment, type ViewAction } from "../presentation/owned-actions.tsx";
import { Button, RichText, Stack, Text } from "@sytui/react";
import type { DisplayedGrantChoice } from "../../../../packages/client/src/remote-profile-peer.ts";
import type {
  ApprovalOffers,
  GrantDecision,
  SelectorOffer,
} from "../../../../packages/runtime/src/service/grants.ts";
import { ONE_ROW_BUTTON } from "../presentation/one-row-button.ts";
import { allocateNodeId } from "../presentation/node-id.ts";
import { describeScope } from "./scope-text.ts";

/** Only runtime-issued selectors are selectable; controls retain their displayed revision. */
export interface ConsentControlsOptions<T> {
  /** Prefix of the per-button command ids; unique per approval view so no view serves another's ids. */
  readonly commandId: string;
  /** Refuses every consent button while false; defaults to always allowed. */
  allowed?(): boolean;
  load(target: T): Promise<ApprovalOffers>;
  decide(target: T, decision: GrantDecision, choice: DisplayedGrantChoice): Promise<void>;
  invalidate(): void;
}
/** A one-row pill two cells wider than its label on each side. */
const pill = (text: string) => ({
  style: {
    layout: {
      ...ONE_ROW_BUTTON.style.layout,
      width: { kind: "cells" as const, value: Array.from(text).length + 4 },
    },
  },
});

export function createConsentControls<T>(options: ConsentControlsOptions<T>) {
  const commandId = options.commandId;
  let identity = "";
  let target: T | null = null;
  let displayed: ApprovalOffers | null = null;
  let selectedId = "";
  let confirmation: { decision: GrantDecision; offer: SelectorOffer } | null = null;
  let pending = false;
  // The host's latest verdict: a control rendered before the host locked the decision is refused.
  let locked = false;
  let message = "";
  // Plain-language scope by default; the exact selector is one toggle away.
  let showExact = false;
  let generation = 0;
  const ids = new Map<string, string>();
  const handlers = new Map<string, ViewAction>();
  const compact = { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } };
  // Deny is the safe action and reads as the danger variant; the one-shot allow leads.
  const VARIANTS: Readonly<Record<string, "primary" | "ghost" | "danger">> = {
    Deny: "danger",
    once: "primary",
    confirm: "primary",
    cancel: "ghost",
    "exact-scope": "ghost",
  };
  const DECISION_KEYS = new Set(["Deny", "once", "workspace", "all", "confirm", "cancel"]);
  function controlId(key: string): string {
    const controlKey = `${generation}:${key}`;
    let id = ids.get(controlKey);
    if (!id) {
      id = allocateNodeId();
      ids.set(controlKey, id);
    }
    return id;
  }
  function resolveAction(command: string): ViewAction | undefined {
    return handlers.get(command);
  }
  const owned = (controls: ReactNode) => (
    <OwnActions resolve={resolveAction}>{controls}</OwnActions>
  );
  function button(
    label: string,
    action: () => void | Promise<void>,
    disabled = false,
    key = label,
    text = label,
  ) {
    const id = controlId(key);
    const inline = !DECISION_KEYS.has(key);
    const captured = generation;
    const command = `${commandId}:${commandSegment(identity)}:${generation}:${commandSegment(key)}`;
    handlers.set(command, async () => {
      if (disabled || locked || pending || captured !== generation || options.allowed?.() === false)
        return;
      await action();
    });
    return (
      <Button
        id={id}
        label={label}
        commandId={command}
        disabled={disabled || pending}
        variant={VARIANTS[key] ?? (inline ? "ghost" : "secondary")}
        // Decisions are label-sized pills; scope rows are quiet left-aligned lines.
        {...(inline ? { className: "border-0 rounded-none justify-start" } : {})}
        {...(inline ? ONE_ROW_BUTTON : pill(text))}
      >
        {text}
      </Button>
    );
  }
  async function submit(decision: GrantDecision, offer: SelectorOffer, confirmed: boolean) {
    if (!displayed || target === null) return;
    const captured = generation;
    const original = target;
    const choice = { displayed, offerId: offer.id, highRiskConfirmed: confirmed };
    pending = true;
    options.invalidate();
    try {
      await options.decide(original, decision, choice);
    } catch (error) {
      if (captured === generation)
        message = `Decision outcome unconfirmed; refresh trusted state before retrying. ${String(error)}`;
    }
    // Only a trusted reconciliation can rotate submitted controls and reload offers.
    if (captured === generation) options.invalidate();
  }
  return {
    /** The Deny control's node while a decision is shown: the safe place for focus. */
    focusNodeId(): string | null {
      return target === null ? null : controlId("Deny");
    },
    update(next: T | null, key: string, disabled: boolean, reconciled = false) {
      locked = disabled;
      if (identity === key && !reconciled) {
        if (disabled) handlers.clear();
        return;
      }
      identity = key;
      target = next;
      displayed = null;
      selectedId = "";
      confirmation = null;
      pending = false;
      message = next === null ? "" : "Loading runtime consent offers…";
      handlers.clear();
      ids.clear();
      const captured = ++generation;
      if (next === null) return;
      void options.load(next).then(
        (offers) => {
          if (captured !== generation) return null;
          displayed = structuredClone(offers);
          selectedId = offers.defaultOfferId;
          message = "";
          options.invalidate();
          return null;
        },
        (error: unknown) => {
          if (captured !== generation) return;
          message = `Consent offers unavailable: ${String(error)}`;
          options.invalidate();
        },
      );
    },
    render(columns: number, disabled: boolean, section: "details" | "actions" = "details") {
      if (section === "details") handlers.clear();
      if (target === null) return null;
      const offers = displayed;
      const exact = offers?.offers.find((offer) => offer.id === offers.defaultOfferId);
      const workspace = offers?.offers.find(
        (offer) => offer.id === selectedId && offer.scope.kind === "workspace",
      );
      const all = offers?.offers.find((offer) => offer.scope.kind === "all-workspaces");
      const choose = (decision: GrantDecision, offer: SelectorOffer) => {
        if (offer.highRisk) {
          confirmation = { decision, offer };
          generation++;
          options.invalidate();
        } else void submit(decision, offer, false);
      };
      if (section === "actions")
        return owned(
          <Stack
            direction="column"
            gap={0}
            style={{ layout: { height: { kind: "cells", value: confirmation ? 4 : 1 } } }}
          >
            <Stack className="row justify-end" direction="row" gap={1} style={compact}>
              {exact ? button("Deny", () => submit("deny", exact, false), disabled) : null}
              {exact
                ? button(
                    "Allow Once — this operation only",
                    () => submit("allow-once", exact, false),
                    disabled,
                    "once",
                    "Allow Once",
                  )
                : null}
              {button(
                `Always allow for this Workspace — ${offers?.workspaceId ?? "unavailable"}`,
                () => {
                  if (workspace) choose("always-workspace", workspace);
                },
                disabled || !workspace || !!offers?.persistentUnavailableReason,
                "workspace",
                "Workspace",
              )}
              {button(
                "Always Allow — this profile in all workspaces",
                () => {
                  if (all) choose("always-all", all);
                },
                disabled || !all || !!offers?.persistentUnavailableReason,
                "all",
                "Always",
              )}
            </Stack>
            {confirmation ? (
              <>
                <Text
                  text={`HIGH RISK · ${confirmation.offer.scope.kind} · ${confirmation.offer.risk}`}
                />
                <Stack direction="row" gap={1} style={compact}>
                  {button(
                    "Confirm high-risk persistent grant",
                    async () => {
                      const choice = confirmation;
                      if (choice) await submit(choice.decision, choice.offer, true);
                    },
                    disabled,
                    "confirm",
                    "Confirm",
                  )}
                  {button(
                    "Cancel persistent grant",
                    () => {
                      confirmation = null;
                      generation++;
                      options.invalidate();
                    },
                    disabled,
                    "cancel",
                    "Cancel",
                  )}
                </Stack>
              </>
            ) : null}
          </Stack>,
        );
      return owned(
        <Stack direction="column" gap={0}>
          {offers ? (
            <RichText
              columns={columns}
              wrap
              blocks={[
                {
                  kind: "paragraph",
                  text: `Original profile: ${offers.profileId} · Workspace: ${offers.workspaceId}`,
                },
              ]}
            />
          ) : null}
          {offers
            ? offers.offers
                .filter((offer) => offer.scope.kind === "workspace")
                .map((offer) => (
                  <Fragment key={offer.id}>
                    <Stack direction="column" gap={0}>
                      {button(
                        `Granularity: ${offer.selector.family === "command" ? offer.selector.mode : offer.selector.family}${offer.id === selectedId ? " (selected)" : ""} · ${offer.selector.family === "plugin" ? "Exact runtime selector" : JSON.stringify(offer.selector)}`,
                        () => {
                          generation++;
                          selectedId = offer.id;
                          confirmation = null;
                          options.invalidate();
                        },
                        disabled,
                        offer.id,
                        `${offer.selector.family === "command" ? offer.selector.mode : offer.selector.family}${offer.id === selectedId ? " (selected)" : ""} · ${describeScope(offer.selector)}`,
                      )}
                      <RichText
                        columns={columns}
                        wrap
                        blocks={[
                          {
                            kind: "paragraph",
                            text: `${offer.highRisk ? "HIGH RISK · " : ""}${offer.risk} · Allows: ${describeScope(offer.selector)}`,
                          },
                        ]}
                      />
                      {showExact ? (
                        <RichText
                          columns={columns}
                          wrap
                          blocks={[
                            {
                              kind: "paragraph",
                              text: `Exact selector: ${JSON.stringify(offer.selector)}`,
                            },
                          ]}
                        />
                      ) : null}
                    </Stack>
                  </Fragment>
                ))
            : null}
          {offers
            ? button(
                showExact ? "Hide exact scope" : "Show exact scope",
                () => {
                  showExact = !showExact;
                  generation++;
                  options.invalidate();
                },
                false,
                "exact-scope",
              )
            : null}
          {offers?.persistentUnavailableReason ? (
            <Text text={`Persistent choices disabled: ${offers.persistentUnavailableReason}`} />
          ) : null}
          {!all && offers ? (
            <Text text="Always Allow unavailable: runtime has not offered an exact all-workspaces selector." />
          ) : null}
          {message ? (
            <RichText columns={columns} wrap blocks={[{ kind: "paragraph", text: message }]} />
          ) : null}
        </Stack>,
      );
    },
    dispose() {
      generation++;
      target = null;
      handlers.clear();
    },
  };
}
