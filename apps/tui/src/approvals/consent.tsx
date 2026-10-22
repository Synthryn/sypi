/** @jsxImportSource sytui */
import type { UIActionContext } from "sytui";
import { Button, RichText, Stack, Text } from "sytui/ui";
import type { DisplayedGrantChoice } from "../../../../packages/client/src/remote-profile-peer.ts";
import type {
  ApprovalOffers,
  GrantDecision,
  SelectorOffer,
} from "../../../../packages/runtime/src/service/grants.ts";
import { allocateNodeId } from "../presentation/node-id.ts";

/** Only runtime-issued selectors are selectable; controls retain their displayed revision. */
export interface ConsentControlsOptions<T> {
  load(target: T): Promise<ApprovalOffers>;
  decide(target: T, decision: GrantDecision, choice: DisplayedGrantChoice): Promise<void>;
  invalidate(): void;
}
export function createConsentControls<T>(options: ConsentControlsOptions<T>) {
  let identity = "";
  let target: T | null = null;
  let displayed: ApprovalOffers | null = null;
  let selectedId = "";
  let confirmation: { decision: GrantDecision; offer: SelectorOffer } | null = null;
  let pending = false;
  let message = "";
  let generation = 0;
  const ids = new Map<string, string>();
  const nodes = new Map<string, () => void | Promise<void>>();
  function button(label: string, action: () => void | Promise<void>, disabled = false) {
    const key = `${generation}:${label}`;
    let id = ids.get(key);
    if (!id) {
      id = allocateNodeId();
      ids.set(key, id);
    }
    const capturedGeneration = generation;
    nodes.set(id, async () => {
      if (disabled || pending || capturedGeneration !== generation) return;
      await action();
    });
    return (
      <Button id={id} label={label} commandId="consent.activate" disabled={disabled || pending}>
        {label}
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
    // Keep submitted controls fenced until fresh runtime state arrives.
    if (captured === generation) options.invalidate();
  }
  return {
    update(next: T | null, key: string, disabled: boolean) {
      if (identity === key) {
        if (disabled) nodes.clear();
        return;
      }
      identity = key;
      target = next;
      displayed = null;
      selectedId = "";
      confirmation = null;
      pending = false;
      message = next === null ? "" : "Loading runtime consent offers…";
      nodes.clear();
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
    render(columns: number, disabled: boolean) {
      nodes.clear();
      if (target === null) return null;
      const offers = displayed;
      const selected = offers?.offers.find((offer) => offer.id === selectedId);
      const workspace = offers?.offers.find(
        (offer) => offer.id === selectedId && offer.scope.kind === "workspace",
      );
      const all = offers?.offers.find((offer) => offer.scope.kind === "all-workspaces");
      const choose = (decision: GrantDecision, offer: SelectorOffer) => {
        if (offer.highRisk && (decision === "always-all" || decision === "always-workspace")) {
          confirmation = { decision, offer };
          generation++;
          options.invalidate();
        } else void submit(decision, offer, false);
      };
      return (
        <Stack direction="column" gap={1}>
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
                  <Stack direction="column">
                    {button(
                      `Granularity: ${offer.selector.family === "command" ? offer.selector.mode : offer.selector.family}${offer.id === selectedId ? " (selected)" : ""}`,
                      () => {
                        generation++;
                        selectedId = offer.id;
                        confirmation = null;
                        options.invalidate();
                      },
                      disabled,
                    )}
                    <RichText
                      columns={columns}
                      wrap
                      blocks={[
                        {
                          kind: "paragraph",
                          text: `${offer.highRisk ? "HIGH RISK · " : ""}${offer.risk} · Future selector: ${JSON.stringify(offer.selector)}`,
                        },
                      ]}
                    />
                  </Stack>
                ))
            : null}
          {offers?.persistentUnavailableReason ? (
            <Text text={`Persistent choices disabled: ${offers.persistentUnavailableReason}`} />
          ) : null}
          {selected ? button("Deny", () => submit("deny", selected, false), disabled) : null}
          {selected
            ? button(
                "Allow Once — this operation only",
                () => submit("allow-once", selected, false),
                disabled,
              )
            : null}
          {button(
            `Always allow for this Workspace — ${offers?.workspaceId ?? "unavailable"}`,
            () => {
              if (workspace) choose("always-workspace", workspace);
            },
            disabled || !workspace || !!offers?.persistentUnavailableReason,
          )}
          {!all ? (
            <Text text="Always Allow unavailable: runtime has not offered an exact all-workspaces selector." />
          ) : (
            button(
              "Always Allow — this profile in all workspaces",
              () => choose("always-all", all),
              disabled || !!offers?.persistentUnavailableReason,
            )
          )}
          {confirmation ? (
            <Stack direction="column">
              <RichText
                columns={columns}
                wrap
                blocks={[
                  {
                    kind: "paragraph",
                    text: `HIGH RISK confirmation · ${confirmation.offer.scope.kind} · ${confirmation.offer.risk} · Future selector: ${JSON.stringify(confirmation.offer.selector)}`,
                  },
                ]}
              />
              {button(
                "Confirm high-risk persistent grant",
                async () => {
                  const choice = confirmation;
                  if (choice) await submit(choice.decision, choice.offer, true);
                },
                disabled,
              )}
              {button(
                "Cancel persistent grant",
                () => {
                  confirmation = null;
                  options.invalidate();
                },
                disabled,
              )}
            </Stack>
          ) : null}
          {message ? (
            <RichText columns={columns} wrap blocks={[{ kind: "paragraph", text: message }]} />
          ) : null}
        </Stack>
      );
    },
    actions: {
      "consent.activate": async (context: UIActionContext) => {
        if (
          context.commandId !== "consent.activate" ||
          (context.inputRoute !== "keyboard" && context.inputRoute !== "pointer")
        )
          return;
        await nodes.get(context.nodeId)?.();
      },
    },
    dispose() {
      generation++;
      target = null;
      nodes.clear();
    },
  };
}
