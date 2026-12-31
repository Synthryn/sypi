import type { ReactElement } from "react";
import { TextArea } from "@synthryn/sytui";
import { showForApproval } from "../../../../../packages/runtime/src/redaction/hidden-text.ts";
import type { MemoryItem, PendingReflection } from "../../runtime/memory.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { GrantButton } from "../../ui/grant-button.tsx";
import { GrantText, useGrantGate } from "../../ui/grant-text.tsx";
import { SearchSheet } from "../../ui/search-sheet.tsx";
import { EmptyState } from "../../ui/card.tsx";
import { Card } from "../../ui/surfaces.tsx";
import { ModalSheet } from "../modal-sheet.tsx";
import { filterMemories, provenance, type Memory } from "./model.ts";

const button = (
  label: string,
  onPress: () => void,
  variant: "primary" | "secondary" | "destructive" = "secondary",
): ReactElement => <Button label={label} size="compact" variant={variant} onPress={onPress} />;

function Row({ memory, item }: { readonly memory: Memory; readonly item: MemoryItem }) {
  const { config, theme } = useEnvironment();
  const labels = config.memory;
  const { editing, confirming } = useStore(memory.state, (s) => s);
  const { gap } = theme.spacing[config.density];
  const edited = editing?.id === item.id ? editing : undefined;
  const lines = item.text.split("\n");
  const hidden = Math.max(0, lines.length - labels.previewLines);
  return (
    <Card compact={config.density === "compact"}>
      {edited === undefined ? (
        <p className="text-ink break-words">
          {lines.slice(0, labels.previewLines).join("\n") + (hidden > 0 ? " ..." : "")}
        </p>
      ) : (
        <div className="flex flex-col" style={{ height: "4rem" }}>
          <TextArea
            data-testid={"memory-edit"}
            autoFocus
            className={() => "h-full w-full text-ink"}
            value={edited.text}
            onChange={memory.setEditText}
          />
        </div>
      )}
      {labels.showProvenance && (
        <span className="text-subtle">
          {provenance(item, labels, Date.now(), config.turns.clock)}
        </span>
      )}
      <div className={`flex flex-row flex-wrap items-center ${gap} ${theme.typography.chrome}`}>
        {edited !== undefined ? (
          <>
            {button(labels.saveLabel, () => void memory.saveEdit(), "primary")}
            {button(labels.cancelLabel, memory.cancelEdit)}
          </>
        ) : confirming === item.id ? (
          <>
            <span className="shrink-0 text-warning">{labels.confirmLabel}</span>
            {button(labels.confirmYes, () => void memory.forget(item.id), "destructive")}
            {button(labels.confirmNo, memory.cancelForget)}
          </>
        ) : (
          <>
            {button(labels.editLabel, () => memory.startEdit(item.id))}
            {button(labels.forgetLabel, () => void memory.forget(item.id), "destructive")}
          </>
        )}
      </div>
    </Card>
  );
}

/** A summary the reflection model proposed: shown apart from the saved memories until the person decides. */
function Pending({
  memory,
  pending,
}: {
  readonly memory: Memory;
  readonly pending: PendingReflection;
}) {
  const { config, theme } = useEnvironment();
  const labels = config.memory;
  const { gap } = theme.spacing[config.density];
  const gate = useGrantGate(JSON.stringify(pending));
  return (
    <Card compact={config.density === "compact"}>
      <GrantText gate={gate} className={gap}>
        <span className={`text-primary ${theme.typography.headline}`}>{labels.pendingLabel}</span>
        <p className="text-ink break-words">{showForApproval(pending.text, "\n\t")}</p>
        {pending.sources.length > 0 && (
          <span className="text-subtle break-words">
            {labels.pendingSourcesLabel.replace("{sources}", () =>
              pending.sources.map((id) => showForApproval(id)).join(", "),
            )}
          </span>
        )}
      </GrantText>
      <div className={`flex flex-row flex-wrap items-center ${gap} ${theme.typography.chrome}`}>
        <GrantButton
          rest={gate.rest}
          label={labels.approveLabel}
          size="compact"
          onPress={() => gate.allow(() => void memory.approveReflection(pending.id))}
        />
        <Button
          label={labels.discardLabel}
          size="compact"
          onPress={() => void memory.discardReflection()}
        />
      </div>
    </Card>
  );
}

export function MemorySheet({ memory }: { readonly memory: Memory }): ReactElement | null {
  const { config, theme } = useEnvironment();
  const labels = config.memory;
  const state = useStore(memory.state, (s) => s);
  if (!state.open) return null;
  if (state.missing)
    return (
      <ModalSheet label={labels.title} title={labels.title} onClose={memory.close} width={90}>
        <EmptyState icon="memory" title={labels.missingTitle} hint={labels.missingHint} />
      </ModalSheet>
    );
  const shown = filterMemories(state.items, state.query);
  const { gap } = theme.spacing[config.density];
  const note =
    state.status === "loading"
      ? labels.loadingLabel
      : state.status === "failed"
        ? ""
        : state.items.length === 0
          ? labels.emptyLabel
          : shown.length === 0
            ? labels.noMatchLabel
            : "";
  return (
    <SearchSheet
      label={labels.title}
      title={labels.title}
      onClose={memory.close}
      width={90}
      search={{
        label: labels.title,
        placeholder: labels.searchPlaceholder,
        value: state.query,
        onChange: memory.setQuery,
      }}
    >
      <div className={`flex flex-col ${gap}`}>
        <span className={theme.typography.footnote}>
          {labels.countLabel
            .replace("{shown}", String(shown.length))
            .replace("{total}", String(state.items.length))}
        </span>
        {state.error !== undefined && <span className="text-danger">{state.error}</span>}
        {note !== "" && <span className="text-subtle">{note}</span>}
        {state.pending !== undefined && <Pending memory={memory} pending={state.pending} />}
        {shown.map((item) => (
          <Row key={item.id} memory={memory} item={item} />
        ))}
      </div>
    </SearchSheet>
  );
}
