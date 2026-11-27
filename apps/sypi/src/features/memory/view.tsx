import type { ReactElement } from "react";
import { Dialog, Modal, ModalOverlay, TextArea } from "sytui";
import type { MemoryItem, PendingReflection } from "../../runtime/memory.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../ui.tsx";
import { filterMemories, provenance, type Memory } from "./model.ts";

function Row({ memory, item }: { readonly memory: Memory; readonly item: MemoryItem }) {
  const { config, theme } = useEnvironment();
  const labels = config.memory;
  const { editing, confirming } = useStore(memory.state, (s) => s);
  const { gap, padCard } = theme.spacing[config.density];
  const button = (label: string, onClick: () => void, accent = false): ReactElement => (
    <button
      className={`px-2 ${theme.radius.control} ${accent ? "bg-accent text-on-accent" : "bg-raised text-ink"}`}
      onClick={onClick}
    >
      {label}
    </button>
  );
  const edited = editing?.id === item.id ? editing : undefined;
  const lines = item.text.split("\n");
  const hidden = Math.max(0, lines.length - labels.previewLines);
  return (
    <div className={`flex flex-col bg-surface ${theme.radius.card} ${padCard}`}>
      {edited === undefined ? (
        <p className="text-ink break-words">
          {lines.slice(0, labels.previewLines).join("\n") + (hidden > 0 ? " ..." : "")}
        </p>
      ) : (
        <div className="flex flex-col" style={{ height: "4rem" }}>
          <TextArea
            autoFocus
            className="h-full w-full text-ink"
            value={edited.text}
            onChange={memory.setEditText}
          />
        </div>
      )}
      {labels.showProvenance && (
        <span className="text-subtle">{provenance(item, labels, Date.now())}</span>
      )}
      <div className={`flex flex-row items-center ${gap} ${theme.typography.chrome}`}>
        {edited !== undefined ? (
          <>
            {button(labels.saveLabel, () => void memory.saveEdit(), true)}
            {button(labels.cancelLabel, memory.cancelEdit)}
          </>
        ) : confirming === item.id ? (
          <>
            <span className="text-warning">{labels.confirmLabel}</span>
            {button(labels.confirmYes, () => void memory.forget(item.id), true)}
            {button(labels.confirmNo, memory.cancelForget)}
          </>
        ) : (
          <>
            {button(labels.editLabel, () => memory.startEdit(item.id))}
            {button(labels.forgetLabel, () => void memory.forget(item.id))}
          </>
        )}
      </div>
    </div>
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
  const { gap, padCard } = theme.spacing[config.density];
  return (
    <div
      className={`flex flex-col border border-accent bg-surface ${theme.radius.card} ${padCard}`}
    >
      <span className={`text-accent ${theme.typography.strong}`}>{labels.pendingLabel}</span>
      <p className="text-ink break-words">{pending.text}</p>
      {pending.sources.length > 0 && (
        <span className="text-subtle">
          {labels.pendingSourcesLabel.replace("{sources}", pending.sources.join(", "))}
        </span>
      )}
      <div className={`flex flex-row items-center ${gap} ${theme.typography.chrome}`}>
        <Button kind="primary" onClick={() => void memory.approveReflection()}>
          {labels.approveLabel}
        </Button>
        <Button onClick={() => void memory.discardReflection()}>{labels.discardLabel}</Button>
      </div>
    </div>
  );
}

/** The Memory sheet: a search field over what the agent remembers, each memory with provenance, edit and forget. */
export function MemorySheet({ memory }: { readonly memory: Memory }): ReactElement | null {
  const { config, theme } = useEnvironment();
  const labels = config.memory;
  const state = useStore(memory.state, (s) => s);
  if (!state.open) return null;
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
    <ModalOverlay isOpen onOpenChange={(next) => !next && memory.close()}>
      <Modal className="w-full h-full bg-canvas">
        <Dialog aria-label={labels.title} className="flex flex-col h-full w-full">
          <div className={`flex flex-row items-center ${gap} px-2 bg-surface`}>
            <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
              {labels.title}
            </span>
            <span className="text-subtle">
              {labels.countLabel
                .replace("{shown}", String(shown.length))
                .replace("{total}", String(state.items.length))}
            </span>
            <div className="flex-1" />
            <Button onClick={memory.close}>{labels.closeLabel}</Button>
          </div>
          <div className={`flex flex-row ${gap} px-2`}>
            <span className="text-accent">{theme.icons.prompt}</span>
            <div className="flex-1" style={{ height: "1rem" }}>
              <TextArea
                autoFocus
                className="h-full w-full text-ink"
                placeholder={labels.searchPlaceholder}
                value={state.query}
                onChange={memory.setQuery}
              />
            </div>
          </div>
          {state.error !== undefined && <span className="px-2 text-danger">{state.error}</span>}
          {note !== "" && <span className="px-2 text-subtle">{note}</span>}
          <div className={`flex flex-col flex-1 min-h-0 overflow-y-auto ${gap} px-2`}>
            {state.pending !== undefined && <Pending memory={memory} pending={state.pending} />}
            {shown.map((item) => (
              <Row key={item.id} memory={memory} item={item} />
            ))}
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
