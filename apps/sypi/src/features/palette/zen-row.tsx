import type { ReactElement } from "react";
import { ListBoxItem } from "sytui";
import type { Theme } from "../../theme/tokens.ts";
import { typeAhead } from "../../ui/type-ahead.ts";
import type { Result } from "./results.ts";

/** Zen's row as the mock draws it: the caret on the chosen row, the name, the shortcut at the end. */
export const zenRow = ({ key, testId, item }: Result, icons: Theme["icons"]): ReactElement => (
  <ListBoxItem
    key={key}
    id={key}
    textValue={item.label}
    aria-label={item.label}
    data-testid={testId}
    onHoverStart={() => typeAhead.release()}
    {...(item.isDisabled === true ? { isDisabled: true } : {})}
    className="flex flex-row -mx-col-1 px-col-1 whitespace-pre text-ink data-[focus-visible]:bg-selected data-[disabled]:text-subtle"
  >
    {({ isFocusVisible }) => (
      <>
        <span className="w-[2ch] shrink-0 text-accent">{isFocusVisible ? icons.tool : ""}</span>
        {item.current === undefined ? null : (
          <span className="w-[2ch] shrink-0 text-accent">{item.current ? icons.provider : ""}</span>
        )}
        <div className="flex flex-1 min-w-0 flex-row gap-col-2 truncate">
          <span className={item.current === true ? "text-accent" : ""}>{item.label}</span>
          {item.description === undefined ? null : (
            <span className="text-subtle">{item.description}</span>
          )}
        </div>
        {item.shortcut === undefined ? null : (
          <span className="shrink-0 text-subtle">{item.shortcut}</span>
        )}
      </>
    )}
  </ListBoxItem>
);
