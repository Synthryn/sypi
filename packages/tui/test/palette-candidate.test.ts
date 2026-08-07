import assert from "node:assert";
import { describe, it } from "node:test";
import {
  type AutocompleteProvider,
  type AutocompleteSuggestions,
  CombinedAutocompleteProvider,
  type PaletteCandidate,
  type PaletteCandidateKind,
} from "../src/autocomplete.ts";
import { Editor } from "../src/components/editor.ts";
import { TUI } from "../src/tui.ts";
import { defaultEditorTheme } from "./test-themes.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

function createEditor(): Editor {
  return new Editor(new TUI(new VirtualTerminal(20, 12)), defaultEditorTheme);
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
}

function candidate<TKind extends PaletteCandidateKind>(
  kind: TKind,
  invocationText: string,
  extra?: Omit<Partial<Extract<PaletteCandidate, { readonly kind: TKind }>>, "kind">,
): Extract<PaletteCandidate, { readonly kind: TKind }> {
  return {
    kind,
    id: `${kind}:${invocationText}`,
    displayLabel: invocationText,
    invocationText,
    source: "test",
    ...extra,
  } as Extract<PaletteCandidate, { readonly kind: TKind }>;
}

const applyCompletion: AutocompleteProvider["applyCompletion"] = (
  lines,
  cursorLine,
  cursorCol,
  item,
  prefix,
) => {
  const line = lines[cursorLine] ?? "";
  const before = line.slice(0, cursorCol - prefix.length);
  const after = line.slice(cursorCol);
  const next = [...lines];
  next[cursorLine] = before + item.value + after;
  return { lines: next, cursorLine, cursorCol: before.length + item.value.length };
};

void describe("typed palette candidates", () => {
  void it("passes a frozen draft snapshot and ignores an aborted late result", async () => {
    const editor = createEditor();
    let firstSignal: AbortSignal | undefined;
    let firstSnapshotFrozen = false;
    let resolveFirst: ((value: AutocompleteSuggestions | null) => void) | undefined;
    let calls = 0;
    const provider: AutocompleteProvider = {
      getSuggestions: async (_lines, _line, _col, options) => {
        calls += 1;
        if (calls > 1) return null;
        firstSignal = options.signal;
        firstSnapshotFrozen =
          options.snapshot !== undefined &&
          Object.isFrozen(options.snapshot) &&
          Object.isFrozen(options.snapshot.lines);
        return await new Promise((resolve) => {
          resolveFirst = resolve;
        });
      },
      applyCompletion,
    };
    editor.setAutocompleteProvider(provider);
    editor.handleInput("/");
    await flush();
    editor.handleInput("h");
    resolveFirst?.({
      items: [{ value: "help", label: "help", candidate: candidate("command", "help") }],
      prefix: "/",
    });
    await flush();

    assert.strictEqual(firstSignal?.aborted, true);
    assert.strictEqual(firstSnapshotFrozen, true);
    assert.strictEqual(editor.getText(), "/h");
    assert.strictEqual(editor.isShowingAutocomplete(), false);
  });

  void it("submits only an Enter-accepted command and never submits Tab acceptance", async () => {
    const submitted: string[] = [];
    const provider = new CombinedAutocompleteProvider(
      [
        {
          candidate: candidate("command", "help", { argumentHint: "[topic]" }),
        },
      ],
      process.cwd(),
    );
    const enterEditor = createEditor();
    enterEditor.onSubmit = (text) => submitted.push(text);
    enterEditor.setAutocompleteProvider(provider);
    enterEditor.handleInput("/");
    enterEditor.handleInput("h");
    await flush();
    enterEditor.handleInput("\r");
    assert.deepStrictEqual(submitted, ["/help"]);
    assert.strictEqual(enterEditor.getText(), "");

    const tabEditor = createEditor();
    tabEditor.onSubmit = (text) => submitted.push(text);
    tabEditor.setAutocompleteProvider(provider);
    tabEditor.handleInput("/");
    tabEditor.handleInput("h");
    await flush();
    tabEditor.handleInput("\t");
    assert.deepStrictEqual(submitted, ["/help"]);
    assert.strictEqual(tabEditor.getText(), "/help ");
  });

  void it("replaces only an argument token and leaves disabled candidates inert", async () => {
    const editor = createEditor();
    let submitted = false;
    editor.onSubmit = () => {
      submitted = true;
    };
    const provider: AutocompleteProvider = {
      getSuggestions: async (lines, _line, col) => {
        const line = lines[0] ?? "";
        if (line.slice(0, col).endsWith(" se")) {
          return {
            items: [
              { value: "second", label: "second", candidate: candidate("argument", "second") },
            ],
            prefix: "se",
          };
        }
        return {
          items: [
            {
              value: "locked",
              label: "locked",
              candidate: candidate("extension", "locked", {
                disabled: true,
                disabledRemedy: "enable it in profile",
              }),
            },
          ],
          prefix: "/l",
        };
      },
      applyCompletion,
    };
    editor.setAutocompleteProvider(provider);
    editor.setText("/cmd first se tail");
    for (let index = 0; index < " tail".length; index += 1) editor.handleInput("\x1b[D");
    editor.handleInput("\x7f");
    editor.handleInput("e");
    await flush();
    editor.handleInput("\r");
    assert.strictEqual(editor.getText(), "/cmd first second tail");
    assert.strictEqual(submitted, false);

    editor.setText("/");
    editor.handleInput("l");
    await flush();
    editor.handleInput("\r");
    assert.strictEqual(editor.getText(), "/l");
    assert.strictEqual(submitted, false);
  });
});
