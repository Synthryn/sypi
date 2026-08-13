import type {
  SettingsContentComponent,
  SettingsContentHost,
} from "../tui/settings-contributions.ts";

interface GuardedSettingsContentOptions {
  readonly create: () => SettingsContentComponent;
  readonly host: SettingsContentHost;
  readonly report: (event: string, error: unknown) => void;
}

function unavailableContent(host: SettingsContentHost): SettingsContentComponent {
  return {
    render: () => [host.foreground("warning", "settings: extension content unavailable")],
    invalidate: () => {},
  };
}

/** Keep extension-owned Settings components behind the host's error boundary. */
export function createGuardedSettingsContent(
  options: GuardedSettingsContentOptions,
): SettingsContentComponent {
  let content: SettingsContentComponent;
  try {
    content = options.create();
  } catch (error: unknown) {
    options.report("settings content create", error);
    return unavailableContent(options.host);
  }

  let failed = false;
  const fail = (event: string, error: unknown): void => {
    if (!failed) options.report(event, error);
    failed = true;
  };
  return {
    render: (width, context) => {
      if (failed) return unavailableContent(options.host).render(width, context);
      try {
        return content.render(width, context);
      } catch (error: unknown) {
        fail("settings content render", error);
        return unavailableContent(options.host).render(width, context);
      }
    },
    invalidate: () => {
      if (failed) return;
      try {
        content.invalidate();
      } catch (error: unknown) {
        fail("settings content invalidate", error);
      }
    },
    ...(content.handleInput === undefined
      ? {}
      : {
          handleInput: (data: string): void => {
            if (failed) return;
            try {
              content.handleInput?.(data);
            } catch (error: unknown) {
              fail("settings content input", error);
            }
          },
        }),
    ...(content.setViewportRows === undefined
      ? {}
      : {
          setViewportRows: (rows: number): void => {
            if (failed) return;
            try {
              content.setViewportRows?.(rows);
            } catch (error: unknown) {
              fail("settings content viewport", error);
            }
          },
        }),
    ...(content.dispose === undefined
      ? {}
      : {
          dispose: (): void => {
            try {
              content.dispose?.();
            } catch (error: unknown) {
              options.report("settings content dispose", error);
            }
          },
        }),
  };
}
