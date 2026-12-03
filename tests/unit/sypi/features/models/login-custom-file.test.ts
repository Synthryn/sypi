import { describe, expect, it } from "vitest";
import { providerSources } from "../../../../../apps/sypi/src/features/models/login-sources.ts";
import { createLogin } from "../../../../../apps/sypi/src/features/models/login.ts";
import type {
  CustomFileResult,
  CustomFileState,
  ModelsSource,
} from "../../../../../apps/sypi/src/runtime/models.ts";

const text = {
  groupCustomFile: "Your providers file",
  customFileStatus: "file: {count} loaded",
  customFileProblem: "Skipped: {problem}",
  customFileReload: "Reload",
  customFileReloadHint: "again",
  customFileOpen: "Open",
  customFileOpened: "Ready: {path}",
  customFileFailed: "File: {reason}",
  groupSignedIn: "Signed in",
  groupProviders: "Providers",
} as never;

const file = (over: Partial<CustomFileState> = {}): CustomFileState => ({
  enabled: true,
  path: "/home/me/providers.json",
  loaded: ["lab"],
  problems: [],
  ...over,
});

function setup(listed: CustomFileState | undefined, answers: CustomFileResult[]) {
  const asked: string[] = [];
  const source = {
    providers: async () => ({
      ok: true,
      providers: [],
      storageWarning: undefined,
      ...(listed === undefined ? {} : { customFile: listed }),
    }),
    customFile: async (operation: string) => {
      asked.push(operation);
      return answers.shift() ?? { ok: false, reason: "none" };
    },
  } as unknown as ModelsSource;
  const login = createLogin({ source, config: () => text });
  return { login, asked };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const labels = (
  view: ReturnType<ReturnType<typeof setup>["login"]["customFile"]["state"]["get"]>,
) =>
  (
    providerSources([], text, view).find((source) => source.id === "customFile")?.items as
      | readonly { id: string }[]
      | undefined
  )?.map((item) => item.id);

describe("providers file in the provider list", () => {
  it("shows the state the list carried without asking again, and lists problems calmly", async () => {
    const { login, asked } = setup(
      file({ loaded: ["lab", "b"], problems: ["entry 3: no url"] }),
      [],
    );
    await login.open();
    await settled();
    expect(asked).toEqual([]);
    const view = login.customFile.state.get();
    expect(view.file?.loaded).toEqual(["lab", "b"]);
    expect(labels(view)).toEqual(["status", "problem:0", "reload", "open"]);
  });

  it("puts the file group first only while it has a problem", async () => {
    const view = (problems: string[]) => ({
      file: file({ problems }),
      error: undefined,
      note: undefined,
      busy: false,
    });
    expect(providerSources([], text, view(["x"]))[0]?.id).toBe("customFile");
    expect(providerSources([], text, view([])).at(-1)?.id).toBe("customFile");
  });

  it("shows nothing and asks nothing while the file is off", async () => {
    const { login, asked } = setup(file({ enabled: false, loaded: [] }), []);
    await login.open();
    await settled();
    expect(asked).toEqual([]);
    expect(labels(login.customFile.state.get())).toBeUndefined();
  });

  it("reload replaces the problems, open names the path", async () => {
    const { login, asked } = setup(file({ problems: ["old"] }), [
      { ok: true, state: file({ problems: [] }) },
      { ok: true, state: file() },
    ]);
    await login.open();
    await login.customFile.reload();
    expect(login.customFile.state.get().file?.problems).toEqual([]);
    await login.customFile.open();
    expect(asked).toEqual(["reload", "open"]);
    expect(login.customFile.state.get().note).toBe("Ready: /home/me/providers.json");
  });

  it("ignores an answer that arrives after the list was opened again", async () => {
    const held: { release?: (result: CustomFileResult) => void } = {};
    const source = {
      providers: async () => ({
        ok: true,
        providers: [],
        storageWarning: undefined,
        customFile: file(),
      }),
      customFile: () => new Promise<CustomFileResult>((resolve) => (held.release = resolve)),
    } as unknown as ModelsSource;
    const login = createLogin({ source, config: () => text });
    await login.open();
    const pending = login.customFile.reload();
    await login.open();
    held.release?.({ ok: true, state: file({ loaded: ["stale"] }) });
    await pending;
    expect(login.customFile.state.get().file?.loaded).toEqual(["lab"]);
    expect(login.customFile.state.get().busy).toBe(false);
  });

  it("reports a refused reload and keeps the last known state", async () => {
    const { login } = setup(file(), [{ ok: false, reason: "Turn on providers.customFile first" }]);
    await login.open();
    await login.customFile.reload();
    const view = login.customFile.state.get();
    expect(view.error).toBe("File: Turn on providers.customFile first");
    expect(view.file?.loaded).toEqual(["lab"]);
    expect(labels(view)?.[0]).toBe("error");
  });
});
