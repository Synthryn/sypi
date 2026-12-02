import { useContext, type ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { Refocus } from "../../ui/page-focus.ts";

/** The two panes of the Profiles page: the runtime's profiles (primary) and how client settings inherit. */
export function Tabs({
  current,
  onSelect,
}: {
  readonly current: "runtime" | "client";
  readonly onSelect: (tab: "runtime" | "client") => void;
}): ReactElement {
  const { config } = useEnvironment();
  const text = config.profileEditor;
  const refocus = useContext(Refocus);
  const one = (tab: "runtime" | "client", label: string): ReactElement => (
    <Button
      variant={current === tab ? "secondary" : "quiet"}
      tabStop={false}
      label={label}
      onPress={() => {
        onSelect(tab);
        refocus();
      }}
    />
  );
  return (
    <>
      {one("runtime", text.tabRuntime)}
      {one("client", text.tabClient)}
    </>
  );
}
