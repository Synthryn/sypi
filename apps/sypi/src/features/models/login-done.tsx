import type { ReactElement } from "react";
import { ListBox, ListBoxItem } from "sytui";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { Rounded } from "../../ui/rounded.tsx";
import { Icon } from "../../ui/icon.tsx";
import type { Login } from "./login.ts";

/** A finished sign-in: its confirmation and the models a new key listed, to start on one. */
export function LoginDone({
  login,
  message,
}: {
  readonly login: Login;
  readonly message: string;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.models;
  const { gap } = theme.spacing[config.density];
  const listed = useStore(login.state, (s) => s.listed);
  const picked = useStore(login.state, (s) => s.picked);
  const narrowed = useStore(login.state, (s) => s.narrowed);
  return (
    <div className={`flex flex-col flex-1 min-h-0 items-center ${gap}`}>
      <Rounded
        fill="bg-success-soft"
        radius="rounded-card"
        pad=""
        cellPad=""
        frame="w-[10ch]"
        className="flex flex-row items-center justify-center"
        style={{ height: "3rem" }}
      >
        <Icon name="success" className={`text-success ${theme.typography.title}`} />
      </Rounded>
      <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
        {message}
      </span>
      {listed.length > 0 && (
        <div className="flex flex-col flex-1 min-h-0 self-stretch">
          <span className={theme.typography.footnote}>{text.startModelLabel}</span>
          {narrowed !== undefined && (
            <span data-testid="login-narrowed" className={theme.typography.footnote}>
              {narrowed}
            </span>
          )}
          <ListBox
            aria-label={text.startModelLabel}
            data-testid="login-listed"
            shouldFocusOnHover
            className="flex flex-col flex-1 min-h-0 overflow-y-auto"
            onAction={(key) => void login.useListed(String(key))}
          >
            {listed.map((model) => (
              <ListBoxItem
                key={model.key}
                id={model.key}
                textValue={model.name}
                aria-label={model.name}
                data-testid={`login-listed-${model.model}`}
                className="flex flex-row gap-2 px-2 rounded-row text-ink data-[focus-visible]:bg-selected"
              >
                <div className="flex flex-row w-[2ch] shrink-0 justify-center text-success">
                  {picked === model.key ? <Icon name="success" /> : null}
                </div>
                <span className="flex-1 min-w-0 truncate">{model.name}</span>
                {model.name === model.model ? null : (
                  <span className={`shrink-0 truncate ${theme.typography.footnote}`}>
                    {model.model}
                  </span>
                )}
              </ListBoxItem>
            ))}
          </ListBox>
        </div>
      )}
      <div className={`flex flex-row shrink-0 ${gap}`}>
        <Button
          testId="login-continue"
          label={text.continueButton}
          variant="primary"
          iconOnly={false}
          autoFocus={listed.length === 0}
          onPress={() => login.proceed()}
        />
      </div>
    </div>
  );
}
