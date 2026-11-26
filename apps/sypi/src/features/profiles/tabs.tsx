import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";

/** The two panes of the Profiles page: the runtime's profiles (primary) and how client settings inherit. */
export function Tabs({
  current,
  onSelect,
}: {
  readonly current: "runtime" | "client";
  readonly onSelect: (tab: "runtime" | "client") => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.profileEditor;
  const one = (tab: "runtime" | "client", label: string): ReactElement => (
    <button
      className={`px-3 ${theme.radius.control} ${current === tab ? "bg-accent text-on-accent" : "bg-raised text-ink"}`}
      tabIndex={-1}
      onClick={() => onSelect(tab)}
    >
      {label}
    </button>
  );
  return (
    <>
      {one("runtime", text.tabRuntime)}
      {one("client", text.tabClient)}
    </>
  );
}
