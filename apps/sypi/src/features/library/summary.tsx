import type { ReactElement } from "react";
import { fill } from "../../text/template.ts";
import { Chip } from "../../ui/surfaces.tsx";

const SCOPE = "{scope}";

/**
 * The line under the library's search, from its template. The scope name in it is a chip that
 * switches the scope on a click, as the scope key does; a template without `{scope}` has none.
 */
export function Summary({
  template,
  values,
  className,
  onScope,
}: {
  readonly template: string;
  readonly values: Readonly<Record<string, string | number>> & { readonly scope: string };
  readonly className: string;
  readonly onScope: () => void;
}): ReactElement {
  const at = template.indexOf(SCOPE);
  if (at < 0) return <span className={`truncate ${className}`}>{fill(template, values)}</span>;
  const before = fill(template.slice(0, at), values);
  const after = fill(template.slice(at + SCOPE.length), values);
  return (
    <div className={`flex flex-row items-center min-w-0 ${className}`}>
      {before !== "" && <span className="min-w-0 truncate whitespace-pre">{before}</span>}
      <Chip text={values.scope} onPress={onScope} />
      {after !== "" && <span className="min-w-0 truncate whitespace-pre">{after}</span>}
    </div>
  );
}
