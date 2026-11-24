import { useState, type ReactElement } from "react";
import { Dialog, DiffView, Modal, ModalOverlay } from "sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { asPatch, DIFF_CLASSES } from "./diff-body.tsx";

/** Added and removed lines of a diff, headers (`+++`, `---`) not counted. */
export function countChanges(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
  }
  return { added, removed };
}

/** What an edit card shows for a diff over `diff.modalLines`: its size and a button for the full-screen view. */
export function LargeDiff({ diff }: { readonly diff: string }): ReactElement {
  const { config, theme } = useEnvironment();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState(config.tools.diffMode);
  const { added, removed } = countChanges(diff);
  const { gap } = theme.spacing[config.density];
  const labels = config.diff;
  const choice = (value: "unified" | "split", label: string): ReactElement => (
    <button
      className={`px-2 ${theme.radius.control} ${mode === value ? "bg-accent text-on-accent" : "bg-raised text-ink"}`}
      onClick={() => setMode(value)}
    >
      {label}
    </button>
  );
  return (
    <div className={`flex flex-row items-center ${gap} ${theme.typography.chrome}`}>
      <span className="text-subtle">
        {labels.summary.replace("{added}", String(added)).replace("{removed}", String(removed))}
      </span>
      <button className="text-accent" onClick={() => setOpen(true)}>
        {labels.openLabel}
      </button>
      <ModalOverlay isOpen={open} onOpenChange={setOpen}>
        <Modal className="w-full h-full bg-canvas">
          <Dialog aria-label={labels.openLabel} className="flex flex-col h-full w-full">
            <div className={`flex flex-row items-center ${gap} px-2 bg-surface`}>
              {choice("unified", labels.unifiedLabel)}
              {choice("split", labels.splitLabel)}
              <div className="flex-1" />
              <button
                className={`px-2 bg-raised text-ink ${theme.radius.control}`}
                onClick={() => setOpen(false)}
              >
                {labels.closeLabel}
              </button>
            </div>
            <div className="flex flex-col flex-1 min-h-0 overflow-y-auto">
              <DiffView
                patch={asPatch(diff)}
                mode={mode}
                context={config.tools.diffContext}
                classes={DIFF_CLASSES}
              />
            </div>
          </Dialog>
        </Modal>
      </ModalOverlay>
    </div>
  );
}
