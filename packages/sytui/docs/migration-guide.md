# Migrating an existing terminal UI

SyTUI is designed for applications that already have a state model, command
catalogue, or terminal renderer. Migration does not require moving domain
logic into components. Keep the application state and I/O in the application,
then replace one view and one interaction path at a time.

## Why migrate

SyTUI combines several properties that are usually separate:

- **A single public boundary.** Application code imports `sytui` and
  `sytui/ui`; parser, writer, signal, and terminal-mode details stay behind the
  facade.
- **Keyboard and pointer parity.** Commands are represented once and can feed
  keys, mouse routes, command palettes, and keyboard legends.
- **Semantic frames.** Every render produces a cell frame plus an accessibility
  projection, so tests can assert names, roles, focus, and values without
  scraping escape sequences.
- **Bounded behavior.** Text, paste, virtualized rows, diagnostics, links,
  Markdown, code, and diff input have explicit limits and visible fallback
  states rather than silent truncation.
- **Terminal-first styling.** Typed utility classes and semantic recipes work
  across ANSI16, ANSI256, truecolor, ASCII, and `NO_COLOR` profiles without a
  browser or CSS runtime.
- **Deterministic tests.** The same public render and user-event paths can run
  headlessly, from packed tarballs, or through a PTY when a physical route is
  available.

These are useful for keyboard-heavy tools, dashboards, file browsers, source
reviewers, operations consoles, chat clients, and coding-agent interfaces.

## Migration sequence

### 1. Keep your state model

Wrap the existing state and render function in `createAppSource`. The source is
caller-owned and can continue to call your existing services.

```tsx
/** @jsxImportSource sytui */

import { createAppSource, runApp } from "sytui";
import { Panel, Text } from "sytui/ui";

type State = { branch: string; dirty: boolean };

const source = createAppSource<State>({
  initialState: { branch: "main", dirty: false },
  render: (state) => (
    <Panel label="repository">
      <Text>
        {state.dirty ? "* " : "  "}
        {state.branch}
      </Text>
    </Panel>
  ),
});

await runApp({ source });
```

Use `source.setState(next)` for replacement and `source.updateState(fn)` for a
functional update. Keep network clients, file watchers, and caches outside the
scene. Dispose them from the caller-owned source when the app closes.

### 2. Move commands into bindings

Replace a large `switch` in the terminal loop with stable command IDs. The
same ID can be used by a button, a key, a pointer route, and a palette item.

```tsx
import { Button, CommandPalette, Panel, Text } from "sytui/ui";

const bindings = {
  save: {
    keys: ["ctrl+s"],
    run: () => state.save(),
  },
  openPalette: {
    keys: ["ctrl+p"],
    run: () => state.setPaletteOpen(true),
  },
};

export function View() {
  return (
    <Panel label="workspace" bindings={bindings}>
      <Text className="fg-muted">{state.status}</Text>
      <Button commandId="save">Save</Button>
      <CommandPalette
        open={state.paletteOpen}
        items={[{ id: "save", label: "Save", commandId: "save" }]}
      />
    </Panel>
  );
}
```

Keep application actions independent from visual placement. A later layout
change should not require changing the command implementation.

### 3. Replace focus plumbing with controllers

Use a controller for stateful surfaces and let the catalogue own focus,
semantic state, and action bindings.

```tsx
import { List, ListController } from "sytui/ui";

const sessions = new ListController({
  items: [
    { id: "one", label: "one" },
    { id: "two", label: "two" },
  ],
});

export function SessionList() {
  return (
    <List
      controller={sessions}
      label="sessions"
      onActivate={(item) => state.openSession(item.id)}
    />
  );
}
```

The controller can be tested without a terminal. The rendered list exposes a
single composite focus target and preserves an active row at narrow widths.
The same action can be exercised by `userEvent.keyboard`, a pointer event, or
the semantic action registry.

### 4. Adopt bounded content surfaces

Streaming output should not rebuild an entire string on every byte. Use the
bounded controllers for append/update/trim and render the public content
components.

```tsx
import { Markdown, MarkdownController, Transcript } from "sytui/ui";

const markdown = new MarkdownController();
markdown.append("# Result\n\n");
markdown.append("The answer is arriving one chunk at a time.");

const transcript = new TranscriptController({ maxEntries: 10_000 });
transcript.append({
  id: "tool-1",
  kind: "tool",
  role: "tool",
  content: "running tests",
  status: "running",
});

export function Output() {
  return (
    <Panel label="output" className="col gap-1 overflow-scroll">
      <Markdown controller={markdown} />
      <Transcript controller={transcript} />
    </Panel>
  );
}
```

On an admitted limit, the component emits a visible truncation marker and a
bounded diagnostic. It never pretends that omitted content was rendered in
full.

### 5. Replace ad-hoc tables and logs

Use `DataGrid` when users need columns, headers, sorting, filtering, selection,
or keyboard navigation. Use `VirtualizedList` or `LogViewer` for large feeds.

```tsx
import { DataGrid } from "sytui/ui";

<DataGrid
  label="processes"
  columns={[
    { id: "name", label: "name", width: 20, sortable: true },
    { id: "cpu", label: "cpu", width: 8, align: "right", sortable: true },
  ]}
  rows={processes.map((process) => ({
    id: process.pid.toString(),
    cells: { name: process.name, cpu: `${process.cpu}%` },
  }))}
  sort={{ columnId: "cpu", direction: "descending" }}
  onSortChange={setSort}
  onActivate={(row) => inspect(row.id)}
/>;
```

The narrow layout switches to readable records instead of simply clipping
columns. Tests should assert the required labels and actions at 20, 40, 80,
and 120 columns.

### 6. Replace colors with semantic utilities

`className` is a typed, bounded terminal utility string. It is intentionally
Tailwind-like, but it compiles to terminal layout/paint data rather than CSS.

```tsx
<Panel
  label="changes"
  className="col gap-1 p-1 bg-surface border-border focus-within:border-accent"
>
  <Text className="fg-muted dim">unstaged files</Text>
  <Text className="fg-success bold">3 added</Text>
  <Text className="fg-danger">1 deleted</Text>
</Panel>
```

Use semantic tokens (`fg-accent`, `bg-surface`, `border-danger`) instead of
hard-coded color numbers. Recipes and aliases can be declared with
`defineTheme`; capability variants lower gracefully when a terminal cannot
provide the requested color depth. ASCII and `NO_COLOR` remain readable because
meaning is also conveyed through labels, layout, and emphasis.

### 7. Add deterministic tests before enabling a PTY

The migration is complete for a workflow when it has a public-path test for:

1. initial, loading, empty, error, disabled, and narrow states;
2. keyboard and pointer activation of the same command;
3. semantic role/name/value/focus assertions;
4. Unicode, ASCII, no-color, and resize behavior;
5. controller disposal and a rejected action;
6. a packed consumer import when the workflow crosses a package boundary.

```ts
const screen = render(<SessionList />);
expect(screen.getByRole("list", { name: "sessions" })).toBeTruthy();

await screen.user.keyboard("ArrowDown");
await screen.user.keyboard("Enter");
expect(openedSession).toBe("two");
```

Run the same scenario through a PTY only after the deterministic test is
green. The PTY adds terminal ownership evidence; it should not be the only
place where application behavior is tested.

## Migration checklist

- [ ] State and resources remain caller-owned.
- [ ] No scene IDs or parser/writer classes appear in application code.
- [ ] Commands have one registry entry and one failure policy.
- [ ] Focus belongs to a controller/composite, not a hand-maintained index.
- [ ] Large content uses bounded controllers and visible overflow semantics.
- [ ] Tables, trees, and lists keep active content visible after resize/scroll.
- [ ] Styling uses semantic utilities, aliases, and state variants.
- [ ] Keyboard, pointer, semantic, and frame tests cover the same action.
- [ ] Packed install and PTY checks are separate, explicit evidence.
- [ ] Physical route and dedicated performance claims remain disabled until
      externally observed receipts exist.
