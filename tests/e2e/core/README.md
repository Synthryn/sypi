# SyPi core E2E

A real-terminal harness for SyPi itself (core only, no plugins). It runs the **built** client in a PTY,
drives it with keys, paste, mouse clicks, hover and wheel events, resizes it, and asserts on what is on
the screen: text, highlight/focus (cell colours and attributes), the cursor, and process state. It is
separate from every other test runner: nothing here is named `*.test.*`, no CI tier, hook or glob
(`scripts/test*.mjs`, vitest configs, `affected-tests`) picks it up, and it never runs unless you ask.

```sh
node scripts/build.mjs                      # once, and after product changes
node tests/e2e/core/run.mjs --list                     # scenarios
node tests/e2e/core/run.mjs                            # all scenarios
node tests/e2e/core/run.mjs launch composer            # areas and/or scenario ids
node tests/e2e/core/run.mjs resize.cycle --size 80x24  # default terminal size for scenarios that do not pin one
node tests/e2e/core/run.mjs --coverage                 # coverage.json vs scenarios; exit 1 while a core feature has none
node tests/e2e/core/run.mjs --backend kitty --screenshots composer   # real Kitty window, a real screenshot of every passing scenario
node tests/e2e/core/run.mjs --jobs 3 --fail-fast       # parallel workers (own home each; one Kitty window each), stop at the first failure
node tests/e2e/core/run.mjs --selfcheck                # the inspect-channel parser against its fixture (no product needed)
```

Options: `--backend kitty|pyte|auto` (default `auto`: Kitty when kitty is installed and the macOS screen is unlocked,
otherwise pyte; the run prints which one and why, and `results.json` records it), `--graphics cells|native` (Kitty backend, see below),
`--screenshots` (a `final.png` of the last session of passing scenarios too), `--jobs N` (default 1), `--fail-fast`, `--out DIR` (artifacts, default `/private/tmp/sypi-e2e`), `--timeout SEC` (per scenario, default 120),
`--keep` (keep the scenario homes of passing scenarios too). Exit code 1 if any scenario fails.
Use Node 22 (`mise` one) and the repo's `dist/`.

On failure the runner writes `<out>/<run>/<scenario>/`: `error.txt` (failing step + message + screen),
`session-N.png` (rasterized screen; cells only, Kitty images are not drawn), `session-N.screen.txt`
(text, cursor, mouse modes), `session-N.output-tail.txt` (the client's last raw output) and `model.log.txt`
(what the fake model was asked). The failed scenario's home is kept under `<out>/homes/<run>/<scenario>`.
`results.json` lists every result.

## Backends

- **kitty** (real terminal): one Kitty OS window per run (per `--jobs` worker), `kitty --single-instance=no -o allow_remote_control=yes
  --listen-on unix:<sock> --title sypi-e2e` with `--config=NONE`, so it looks the same on every machine. A scenario's client starts as a
  fresh overlay window inside it (fresh home), and the overlay closes when the scenario ends. The OS window is resized per scenario
  (`kitty @ resize-os-window`, exact cell grid; `app.resize()` does the same). Screenshots are macOS
  `screencapture -x -l <platform_window_id>` of that window: what Kitty really drew, never emulated. Inside the overlay runs
  `driver.py --mirror`: the same PTY driver, but the client's output is also written to the real terminal, the real terminal answers
  the probes and sets the size, and the JSON control lines go over a unix socket. Input is written to the client's PTY through the
  driver (SGR mouse and bracketed paste bytes included). On failure `session-N.kitty.txt` holds `kitty @ get-text` of the window,
  next to `session-N.screen.txt` (the driver's screen).
- **pyte**: the baseline: the driver forks the client in a PTY, answers the probes itself, keeps the screen in pyte, and
  `session-N.png` is rasterized from cells. Used with `auto` when the screen is locked (macOS cannot capture a window then) or Kitty is missing.

`--graphics cells` (default): Kitty graphics commands are withheld from the window, so SyTUI stays on its cell route (the one the text
assertions read) and the screenshot is that route drawn by real Kitty. `--graphics native`: Kitty answers the graphics probes and SyTUI draws
its raster UI (what a user sees); the cells then hold only the fallback, so only test ids, process state and screenshots can assert. `--backend kitty --graphics native` against ids-based scenarios is how to see and
check the real UI.

Memory: before each scenario starts the runner waits until `memory_pressure` reports at least 30% free. The 16 GB Mac ran out once.

## Test ids (inspect channel)

Test ids are the primary selector; text is for content checks. The product (with `SYPI_E2E_INSPECT=<file>`, set per session by the
fixture) appends one JSON line per committed frame: `{seq, cols, rows, focused, nodes: [{testId, role, name, bounds:{col,row,width,height}, state}]}`
(only nodes with a `data-testid`). `lib/inspect.mjs` tails it and keeps the newest frame.

| call                                            | what                                                                                                                               |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `app.inspectAvailable()` / `app.inspectFrame()` | whether the product writes frames at all / the newest frame                                                                        |
| `app.waitId(id)` / `app.waitIdGone(id)`         | the node `{testId, role, name, bounds, state}` once present / until absent. A miss fails naming the id and listing the ids present |
| `app.clickId(id, {button})` / `app.hoverId(id)` | at the centre of the node's real bounds, once the bounds held still for 200 ms                                                     |
| `app.waitIdPrefix(prefix)`                      | the one id starting with `prefix` (rows keyed by data the scenario does not know: a grant, a catalog entry); several matches fail  |
| `app.expectFocused(id)`                         | the frame's `focused` becomes `id`                                                                                                 |
| `app.stateOf(id)` / `app.boundsOf(id)`          | `{focused, selected, disabled, expanded, pressed, checked, hovered}` / `{col,row,width,height}`                                    |

An id that occurs twice in one frame is an error (the contract says unique). Scenarios click, hover and focus-check interactive
elements by id and keep text only for content checks.

## Isolation

Every scenario (core and plugin) runs with its own `HOME` and `XDG_*` dirs (`<scenario root>-os`, `lib/osenv.mjs`), for the seeding
runtime and the client alike, so nothing reads the real `~/.claude`, `~/.ssh/config` or caches. The core runner fails a scenario whose
final screen shows the real home path; plugin smoke fails a view that does. Network listeners (port-manager) are machine-wide and not isolated.

## How it works

- `lib/kitty.mjs` the Kitty instance (start, fit, launch overlay, screencapture, lock detection, `--backend` resolution);
  `lib/inspect.mjs` + `lib/inspect.check.mjs` the inspect channel and its fixture self-check.
- `lib/driver.py` (Python + `pyte`, from the virtual-kitty-shot venv) forks the client in a PTY, answers terminal
  probes like Kitty (same answers as `scripts/perf/pty-host.py`; cursor reports come from the live screen),
  keeps the screen model, a frame history (a frame is settled when output pauses or a synchronized update
  ends) and speaks JSON lines. `--cells-only` (the default) stays silent to Kitty graphics queries.
- `lib/session.mjs` is the Node API. `lib/fixture.mjs` makes a fresh home per scenario.
- Fixture: `SYPI_HOME`, state dir and workspace under `<out>/homes/<run>/<scenario>`; the fake OpenAI-compatible
  model of `scripts/qualify/fake-model.mjs` is signed in over RPC (a short-lived seeding runtime, `lib/signin.mjs`),
  `settings.toml` marks onboarding done. Seeds: `onboarded` (default), `signed-in` (onboarding still to do),
  `first-run` (empty home). Never touches `~/.sypi` or `~/sypi-review`. No plugin is installed.
- The default fake reply is `Fake model reply.` (`DEFAULT_REPLY`). A scenario passes `fixture: { scripts: { "<prompt text>": {...} } }`
  using the fake model's script format (tool calls, `loop`, `error`).

## API (`t` in a scenario, `app = t.launch({ cols, rows })`)

| call                                                                                            | what                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app.type(text)` / `app.press("Enter", "Shift+Tab", "Ctrl+X", "Alt+Left", "Esc", ...)`          | keys as a terminal sends them (Shift+Enter is `CSI 13;2u`)                                                                                                                                                                                    |
| `app.paste(text)`                                                                               | bracketed paste                                                                                                                                                                                                                               |
| `app.click(target, {button})` / `app.hover(target)` / `app.scroll(target, "up"\|"down", n)`     | SGR mouse at the centre of the located text: motion, then press, a beat, release. Throws if the app has not enabled SGR mouse reporting                                                                                                       |
| `app.resize(cols, rows)`                                                                        | TIOCSWINSZ + SIGWINCH                                                                                                                                                                                                                         |
| `app.screen({cells})`                                                                           | `{text[], cursor, mouse[], cols, rows, seq, cells?}`; cells are runs `[x, len, fg, bg, attrs, text]`                                                                                                                                          |
| `app.find(target)` / `app.locate(target)`                                                       | matches `{row, col, width, text}` (0-based cells); `locate` waits for one                                                                                                                                                                     |
| `app.waitFor(target\|fn)` / `app.waitGone(...)` / `app.expectStable([target], {ms})`            | wait on screen state (fn gets the screen with cells); `expectStable()` waits for the screen to stop changing                                                                                                                                  |
| `app.mark()` / `app.seen(target, {since})` / `app.expectNever(target, action)`                  | search settled frames, so a one-frame flash ("queued") is caught between polls                                                                                                                                                                |
| `app.styleOf(target)` / `app.cellsOf(target)` / `app.styleAt(col,row)` / `app.cursorOn(target)` | cell colours and attributes, cursor location                                                                                                                                                                                                  |
| `app.tap(target)`                                                                               | `click` once the target has stayed on screen unchanged for 400 ms (a click into a still-settling layout is not what a user does)                                                                                                              |
| `app.clipboard()`                                                                               | decoded OSC 52 writes the client emitted (what "copy" put on the clipboard), oldest first                                                                                                                                                     |
| `app.waitToastGone(text)`                                                                       | `waitGone` with the toast auto-dismiss timeout (30 s)                                                                                                                                                                                         |
| `app.shot(path)` / `app.tail()`                                                                 | PNG / raw output tail                                                                                                                                                                                                                         |
| `app.quit()`                                                                                    | Ctrl+C; client must exit by itself; no stray process of this home may remain (the detached runtime and the plugin hosts it owns may outlive the client by design: `runtimeLingers` is reported; `quit({runtimeStops:true})` demands it stops) |
| `t.launch()` twice                                                                              | relaunch on the same state (reattach)                                                                                                                                                                                                         |
| `t.step(name, fn)`                                                                              | names the step shown on failure                                                                                                                                                                                                               |
| `t.note(text)`                                                                                  | report an observation that is not a failure                                                                                                                                                                                                   |

A **target** is a string, a RegExp, or `{text|pattern, nth, last, row, region: {top,bottom,left,right}}`. Matching is per
screen row. Never hard-code coordinates.

`lib/expect.mjs`: `expect`, `inkOf` (blank-screen detector), `highlightedRows` (rows of a list whose background
differs: selection/hover), `rowBackground`, `expectInside`, `expectNoOverlap`.

## Adding a scenario

1. Add it to `scenarios/<area>.mjs` (default export is an array): `{ id: "<area>.<name>", area, title, fixture?, timeoutMs?, async run(t) {...} }`.
2. Put its id in the `scenarios` of every feature it covers in `coverage.json` (add a feature row if it is a new core feature).
3. `node tests/e2e/core/run.mjs <id>` then `node tests/e2e/core/run.mjs --coverage`.

`scenarios/kit.js` (not `.mjs`, so the loader skips it) holds helpers that are specific to scenario files: `ready`, `send`, `sendAndWait`, `command`, `approval`, the fake-model step builders. Generic helpers (`tap`, `clipboard`, `waitToastGone`) live on the session (`lib/session.mjs`).

**Keys.** `press("Alt+<char>")` is sent the way a terminal without the Kitty keyboard protocol sends it (`driver.py` answers `CSI ? u` with `0`): ESC + char, `CSI n;3~` for Alt+PageDown/Delete etc., and `CSI code;mods u` only for the chars where ESC+char would read as another sequence (`O` is SS3, `[`, `P`, `]`, `X`, `^`, `_`). A capital letter, or `Shift+<letter>`, is Alt+Shift (`Alt+O` = `CSI 111;4u`, use `Alt+o` for plain Alt+o).

`press("Esc")` waits 120 ms after the byte, so what is typed next is not read as Alt+<key> (SyTUI's escape window is 50 ms).

**Fake model scripts.** A script key matches when it occurs anywhere in the newest user prompt (`QUALIFY_SCRIPTS`, `scripts/qualify/fake-model.mjs`); when several match, the one ending last wins, then the longest. Prompts therefore need not end with the key (`please run echo and then stop` works).

## Robustness rules

- No fixed sleeps for correctness: wait on screen state (`waitFor`, `expectStable`); timeouts are generous (15 s default).
- Assert meaning (visible text, highlight via cell attributes, cursor, process state) and relations (inside, not overlapping,
  one highlighted row), not pixels or absolute columns. Locate before acting; re-locate after layout changes.
- Wait for the screen to settle (`expectStable`) before measuring anything that depends on a re-layout (a growing composer).
- One run, no retries; the fake model is scripted. Do not rely on clocks.
- Each scenario owns a fresh home, so order does not matter. Process-group cleanup and a leftover sweep (by home path) always run.

## Plugin E2E (`--plugins`)

Separate from the core scenarios: `tests/e2e/plugins/`, run with `node tests/e2e/core/run.mjs --plugins [filter ...]`. It is not in `tests/e2e/core/scenarios`, so the default run, `--list` and `--coverage` never see it. It is headless (a real runtime and the plugin client over RPC, no terminal, no Kitty), so `--backend`, `--graphics`, `--size` and `--screenshots` do not apply; `--jobs`, `--timeout`, `--out`, `--fail-fast` and `--list` do. Each scenario gets a fresh private home under `/private/tmp/pe-*` (removed afterwards), never `~/.sypi`. Needs `node scripts/build.mjs` and the catalog artifacts (`node scripts/catalog.mjs`, `.cache/catalog`; `plugins/<id>/*.tgz` is the fallback).

- **Tier 1, `smoke.<plugin>`** (generated, one per `catalog/packages.json` entry): review and approve the artifact, the package is `active`/enabled, its process reports memory use, every contribution is `eligible`, no error/warning notice, every declared command is invoked and the view it presents shows no crash signature (a "not connected / not installed" view is fine and printed as a note; a command that presents no view is a note, not a failure), then uninstall (`removed`, not listed, commands and process gone). Capability approvals are denied; a seeded git workspace is the cwd.
- **Tier 2, `deep.<plugin>`** (`deep.mjs`): git, goal, plan, task-runner, code-intelligence, cost-guard, notifications, search-fetch. The scripted fake model (`scripts/qualify/fake-model.mjs`) drives real turns; assertions are on tool results, the transcript, plugin panels and the files/git state. They port the checks of `scripts/qualify/{cost-guard,plan,task-runner,code-intel}` and add the rest. Approvals are allowed once; notifications use the terminal channel only.
- A filter is a scenario id, a tier (`smoke`, `deep`) or a plugin id (`git` runs `smoke.git` and `deep.git`). `results.json` lands in `<out>/plugins-<run>/`, and a failure also leaves `<scenario>/error.txt`.

## `coverage.json`

Every core feature (client features, slash commands and aliases, palette actions, Settings tabs, onboarding steps,
status line, sessions/library, profiles, approvals, themes, keys, notification centre, resize, quit, runtime) maps to scenario
ids. `kind: "plugin"` rows are excluded with a `reason` (what package provides them). `--coverage` fails while a core feature is
unmapped or a scenario is referenced by no feature: the unmapped list is the work list.
