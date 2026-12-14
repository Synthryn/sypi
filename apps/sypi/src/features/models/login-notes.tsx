import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";

/** What a form tells before the choice: where a key is kept, and the provider's own notes. */
export function LoginNotes({
  notes,
  storageWarning,
}: {
  readonly notes: readonly string[];
  readonly storageWarning: string | undefined;
}): ReactElement {
  const { config } = useEnvironment();
  return (
    <>
      {storageWarning !== undefined && (
        <span className="text-warning">
          {fill(config.models.storageWarning, { warning: storageWarning })}
        </span>
      )}
      {notes.map((note, index) => (
        // A provider may list the same note twice; position keeps each row distinct.
        <span
          key={`${index}:${note}`}
          className={note.startsWith("WARNING:") ? "text-warning" : "text-subtle"}
        >
          {note}
        </span>
      ))}
    </>
  );
}
