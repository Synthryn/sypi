import { setExternalStyle } from "./dynamic-style.js";

const DEFAULT_OPTIONS = Object.freeze({
  collapseUnchanged: true,
  contextLines: 3,
  lineNumbers: true,
  mode: "auto",
  renderChunk: 160,
  showWhitespace: false,
  wrap: true,
  virtualizeAfter: 240,
});

const ROW_HEIGHT = 24;
const SPLIT_MIN_WIDTH = 840;
const MAX_DIFF_BYTES = 4_000_000;
const DIFF_TRUNCATION_MARKER = "[diff truncated at 4 MB]";
const PATH_PREFIXES = ["a/", "b/"];
const STATUS_LABELS = Object.freeze({
  added: "added",
  deleted: "deleted",
  modified: "modified",
  renamed: "renamed",
});
const DIFF_SCOPES = Object.freeze(["working", "unstaged", "staged"]);
const DIFF_SCOPE_LABELS = Object.freeze({
  working: "Working tree",
  unstaged: "Unstaged",
  staged: "Staged",
});

/**
 * Keep a host-provided patch bounded before parsing it. This protects both the
 * parser and the DOM when a repository contains a generated file or a very
 * large vendored change.
 */
export function boundedDiffText(value, maxBytes = MAX_DIFF_BYTES) {
  const source = String(value ?? "");
  const encoded = new TextEncoder().encode(source);
  const limit = clampInteger(
    maxBytes,
    DIFF_TRUNCATION_MARKER.length + 2,
    50_000_000,
    MAX_DIFF_BYTES,
  );
  if (encoded.byteLength <= limit) return source;
  const marker = `\n\n${DIFF_TRUNCATION_MARKER}`;
  const budget = Math.max(0, limit - new TextEncoder().encode(marker).byteLength);
  let end = Math.min(source.length, budget);
  while (end > 0 && new TextEncoder().encode(source.slice(0, end)).byteLength > budget) end -= 1;
  const prefix = source.slice(0, end);
  const lineEnd = prefix.lastIndexOf("\n");
  const safePrefix = lineEnd > 0 ? prefix.slice(0, lineEnd) : prefix;
  return `${safePrefix}${marker}`;
}

/**
 * Parse a git-style unified diff without creating DOM nodes.
 *
 * The returned document can be passed directly to `createDiffViewer`, or
 * inspected by a host before mounting. `input` may also be an array of file
 * records from an API; records are normalized to the same shape.
 */
export function parseDiff(input) {
  if (Array.isArray(input)) return normalizeFiles(input);
  if (input && typeof input === "object") {
    if (hasDiffScopes(input)) return parseScopedDiff(input);
    if (Array.isArray(input.files)) return normalizeFiles(input.files);
    if (typeof input.diff === "string") return parseUnifiedDiffSource(input.diff, input);
  }
  return parseUnifiedDiffSource(typeof input === "string" ? input : "");
}

export const parseUnifiedDiff = parseDiff;

/**
 * Build a compact, renderer-friendly row list. Unchanged context is folded
 * only when the complete lines are present, so a patch never promises an
 * expansion for omitted context that cannot be fetched.
 */
export function buildDiffRows(file, options = {}) {
  const contextLines = clampInteger(options.contextLines, 0, 100, 3);
  const collapseUnchanged = options.collapseUnchanged !== false;
  const rows = [];
  const lines = [];
  const hunks = Array.isArray(file.hunks) ? file.hunks : [];
  let previousHunk;
  for (const [hunkIndex, hunk] of hunks.entries()) {
    const oldGap = previousHunk
      ? hunk.oldStart - (previousHunk.oldStart + previousHunk.oldCount)
      : hunk.oldStart - 1;
    const newGap = previousHunk
      ? hunk.newStart - (previousHunk.newStart + previousHunk.newCount)
      : hunk.newStart - 1;
    const omitted = Math.max(0, Math.min(oldGap, newGap));
    if (collapseUnchanged && omitted > 0) {
      lines.push({
        kind: "collapse",
        count: omitted,
        lines: [],
        oldLine: previousHunk
          ? previousHunk.oldStart + previousHunk.oldCount
          : hunk.oldStart - omitted,
        newLine: previousHunk
          ? previousHunk.newStart + previousHunk.newCount
          : hunk.newStart - omitted,
        expandable: false,
      });
    }
    lines.push(
      {
        kind: "hunk",
        text: hunk.header,
        raw: hunk.header,
        oldLine: hunk.oldStart,
        newLine: hunk.newStart,
        hunkIndex,
      },
      ...hunk.lines,
    );
    previousHunk = hunk;
  }
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.kind !== "context" || !collapseUnchanged) {
      rows.push(line);
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < lines.length && lines[end].kind === "context") end += 1;
    const run = lines.slice(index, end);
    const hiddenStart = contextLines;
    const hiddenEnd = run.length - contextLines;
    if (hiddenEnd > hiddenStart && run.length > contextLines * 2) {
      rows.push(...run.slice(0, hiddenStart));
      rows.push({
        kind: "collapse",
        count: hiddenEnd - hiddenStart,
        lines: run.slice(hiddenStart, hiddenEnd),
        oldLine: run[hiddenStart]?.oldLine,
        newLine: run[hiddenStart]?.newLine,
        expandable: true,
      });
      rows.push(...run.slice(hiddenEnd));
    } else {
      rows.push(...run);
    }
    index = end;
  }
  return rows;
}

export function getRenderWindow(
  total,
  scrollTop = 0,
  viewportHeight = ROW_HEIGHT * 12,
  overscan = 160,
) {
  const rowCount = clampInteger(total, 0, 1_000_000_000, 0);
  const top = Math.min(
    rowCount * ROW_HEIGHT,
    Math.max(0, Number.isFinite(scrollTop) ? scrollTop : 0),
  );
  const height = Math.max(
    ROW_HEIGHT,
    Number.isFinite(viewportHeight) ? viewportHeight : ROW_HEIGHT,
  );
  const extra = clampInteger(overscan, 0, 100_000, 160);
  const start = Math.max(0, Math.floor(top / ROW_HEIGHT) - extra);
  const end = Math.min(rowCount, Math.ceil((top + height) / ROW_HEIGHT) + extra);
  return { start, end: Math.max(start, end) };
}

export function resolveDiffMode(preference = "auto", width = 0) {
  const mode = normalizeMode(preference);
  if (mode !== "auto") return mode;
  return Number.isFinite(width) && width >= SPLIT_MIN_WIDTH ? "split" : "unified";
}

/**
 * Create an embeddable viewer. The module has no app-level dependencies;
 * callers can mount it with `viewer.mount(element)` and update it with
 * `viewer.setDiff(nextDiff)`. The returned API also exposes `setOptions`,
 * `getDocument`, `getState`, `nextHunk`, `previousHunk`, `focusFile`,
 * `copyPath`, `copyHunk`, and `destroy`.
 */
export function createDiffViewer(options = {}) {
  const settings = { ...DEFAULT_OPTIONS, ...options };
  const parsed = parseDiff(options.diff ?? options.value ?? "");
  const state = {
    document: parsed,
    scopes: parsed.scopes ?? {},
    scope: normalizeScope(options.scope ?? parsed.scope),
    projectName: stringValue(options.projectName) || "Project",
    mode: normalizeMode(settings.mode),
    showWhitespace: settings.showWhitespace,
    lineNumbers: settings.lineNumbers,
    wrap: settings.wrap ?? true,
    selectedFile: 0,
    currentHunkIndex: -1,
    fileQuery: "",
    root: isElement(options.root) ? options.root : undefined,
    mounted: false,
    destroyed: false,
    fileRows: [],
    fileBodies: new Map(),
    renderCount: 0,
    resizeObserver: undefined,
    onKeydown: undefined,
  };

  const api = {
    mount,
    setDiff,
    setOptions,
    getDocument: () => state.document,
    getState,
    nextHunk: () => moveHunk(1),
    previousHunk: () => moveHunk(-1),
    nextFile: () => moveFile(1),
    previousFile: () => moveFile(-1),
    focusFile,
    copyPath,
    copyHunk,
    setScope,
    destroy,
  };

  if (state.root) mount(state.root);
  return api;

  function mount(target = state.root) {
    if (!isElement(target)) throw new TypeError("diff viewer mount target must be an element");
    if (state.destroyed) throw new Error("diff viewer has been destroyed");
    if (state.root && state.onKeydown) state.root.removeEventListener("keydown", state.onKeydown);
    state.root = target;
    state.mounted = true;
    state.onKeydown = (event) => {
      if (
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement ||
        event.target instanceof HTMLSelectElement ||
        (event.target instanceof HTMLElement && event.target.isContentEditable)
      )
        return;
      if (event.altKey && event.key === "ArrowLeft") {
        if (moveFile(-1)) event.preventDefault();
      } else if (event.altKey && event.key === "ArrowRight") {
        if (moveFile(1)) event.preventDefault();
      } else if (event.key === "[") {
        if (moveHunk(-1)) event.preventDefault();
      } else if (event.key === "]") {
        if (moveHunk(1)) event.preventDefault();
      }
    };
    state.root.addEventListener("keydown", state.onKeydown);
    render();
    return api;
  }

  function setDiff(input) {
    const nextDocument = parseDiff(input);
    state.scopes = nextDocument.scopes ?? {};
    state.scope = normalizeScope(nextDocument.scope);
    state.document = state.scopes[state.scope] ?? nextDocument;
    state.selectedFile = 0;
    state.currentHunkIndex = -1;
    state.fileBodies.clear();
    state.renderCount = 0;
    if (state.mounted) render();
    return api;
  }

  function setOptions(next = {}) {
    if (next.mode !== undefined) state.mode = normalizeMode(next.mode);
    if (next.showWhitespace !== undefined) state.showWhitespace = next.showWhitespace === true;
    if (next.lineNumbers !== undefined) state.lineNumbers = next.lineNumbers !== false;
    if (next.wrap !== undefined) state.wrap = next.wrap !== false;
    if (next.scope !== undefined) setScope(next.scope);
    if (next.projectName !== undefined)
      state.projectName = stringValue(next.projectName) || "Project";
    Object.assign(settings, next);
    if (state.mounted) render();
    return api;
  }

  function setScope(scope) {
    const next = normalizeScope(scope);
    const document = state.scopes[next];
    if (!document) return false;
    state.scope = next;
    state.document = document;
    state.selectedFile = 0;
    state.currentHunkIndex = -1;
    state.fileBodies.clear();
    if (state.mounted) render();
    return true;
  }

  function getState() {
    return {
      mode: effectiveMode(),
      modePreference: state.mode,
      showWhitespace: state.showWhitespace,
      lineNumbers: state.lineNumbers,
      files: state.document.files.length,
      scope: state.scope,
      availability: state.document.availability,
      truncated: state.document.truncated,
      selectedFile: state.selectedFile,
      currentHunkIndex: state.currentHunkIndex,
      fileQuery: state.fileQuery,
      renderCount: state.renderCount,
      renderedRows: [...state.fileBodies.values()].reduce(
        (total, body) => total + body.renderedRows,
        0,
      ),
    };
  }

  function render() {
    if (!state.root) return;
    state.fileBodies.clear();
    state.root.replaceChildren();
    state.root.classList.add("sypi-diff-viewer");
    state.root.setAttribute("data-diff-mode", effectiveMode());
    state.root.setAttribute("data-whitespace", state.showWhitespace ? "visible" : "hidden");
    state.root.setAttribute("data-diff-state", state.document.availability);
    state.root.setAttribute("data-diff-scope", state.scope);

    if (state.document.availability === "unavailable") {
      state.root.append(
        createToolbar(),
        createEmptyState(
          "Changes unavailable",
          state.document.reason || "The host did not expose a project diff for this workspace.",
        ),
      );
      installResizeObserver();
      return;
    }

    if (state.document.files.length === 0) {
      state.root.append(
        createToolbar(),
        createEmptyState(
          "No changes",
          state.document.reason || `${DIFF_SCOPE_LABELS[state.scope]} has no text changes.`,
        ),
      );
      installResizeObserver();
      return;
    }

    state.selectedFile = clampInteger(state.selectedFile, 0, state.document.files.length - 1, 0);
    state.root.dataset.wrap = state.wrap ? "wrapped" : "nowrap";
    state.root.append(createToolbar(), createFileIndex(), createFileList());
    installResizeObserver();
    focusCurrentHunk();
  }

  function createToolbar() {
    const toolbar = document.createElement("header");
    toolbar.className = "sypi-diff-toolbar";
    const title = document.createElement("div");
    title.className = "sypi-diff-summary";
    const breadcrumb = document.createElement("span");
    breadcrumb.className = "sypi-diff-breadcrumb";
    breadcrumb.textContent = `${state.projectName} / Changes`;
    const heading = document.createElement("strong");
    heading.textContent =
      state.document.availability === "unavailable"
        ? "Host state"
        : `${state.document.stats.files} ${state.document.stats.files === 1 ? "file" : "files"} changed`;
    const counts = document.createElement("span");
    counts.className = "sypi-diff-counts";
    counts.textContent =
      state.document.availability === "unavailable"
        ? state.document.reason || "Unavailable"
        : `+${state.document.stats.additions} −${state.document.stats.deletions}`;
    const scope = document.createElement("span");
    scope.className = `sypi-diff-scope ${state.document.availability}`;
    scope.textContent = DIFF_SCOPE_LABELS[state.scope] ?? DIFF_SCOPE_LABELS.working;
    title.append(breadcrumb, heading, counts, scope);

    const controls = document.createElement("div");
    controls.className = "sypi-diff-controls";
    for (const availableScope of Object.keys(state.scopes)) {
      controls.append(createScopeControl(availableScope));
    }
    controls.append(
      createModeControl("auto", "Auto"),
      createModeControl("unified", "Unified"),
      createModeControl("split", "Split"),
      createToolbarButton("Previous file", "data-diff-previous-file", () => moveFile(-1)),
      createToolbarButton("Next file", "data-diff-next-file", () => moveFile(1)),
      createToolbarButton("Previous hunk", "data-diff-previous", () => moveHunk(-1)),
      createToolbarButton("Next hunk", "data-diff-next", () => moveHunk(1)),
    );
    const secondary = document.createElement("details");
    secondary.className = "sypi-diff-secondary";
    const summary = document.createElement("summary");
    summary.textContent = "View";
    const secondaryControls = document.createElement("div");
    secondaryControls.className = "sypi-diff-secondary-controls";
    secondaryControls.append(
      createToggle("Whitespace", state.showWhitespace, () => {
        state.showWhitespace = !state.showWhitespace;
        render();
      }),
      createToggle("Line numbers", state.lineNumbers, () => {
        state.lineNumbers = !state.lineNumbers;
        render();
      }),
      createToggle(state.wrap ? "Wrap on" : "No wrap", state.wrap, () => {
        state.wrap = !state.wrap;
        render();
      }),
    );
    secondary.append(summary, secondaryControls);
    toolbar.append(title, controls, secondary);
    const fileButtons = controls.querySelectorAll("[data-diff-action$='file']");
    fileButtons[0]?.toggleAttribute("disabled", state.selectedFile === 0);
    fileButtons[1]?.toggleAttribute(
      "disabled",
      state.selectedFile === state.document.files.length - 1,
    );
    const hunkCount = state.document.files[state.selectedFile]?.hunks.length ?? 0;
    controls
      .querySelector("[data-diff-action='previous']")
      ?.toggleAttribute("disabled", state.currentHunkIndex <= 0);
    controls
      .querySelector("[data-diff-action='next']")
      ?.toggleAttribute("disabled", hunkCount === 0 || state.currentHunkIndex >= hunkCount - 1);
    return toolbar;
  }

  function createScopeControl(scope) {
    const button = createButton(DIFF_SCOPE_LABELS[scope] ?? scope, () => setScope(scope));
    button.className = "sypi-diff-scope-control";
    button.dataset.diffScope = scope;
    button.setAttribute("aria-pressed", String(state.scope === scope));
    return button;
  }

  function createModeControl(mode, label) {
    const button = createButton(label, () => {
      state.mode = mode;
      render();
    });
    button.className = "sypi-diff-mode";
    button.setAttribute("aria-pressed", String(state.mode === mode));
    if (mode === "split" && (state.root?.clientWidth ?? 0) < SPLIT_MIN_WIDTH) {
      button.disabled = true;
      button.title = "Split view needs a wider screen";
    }
    button.dataset.diffMode = mode;
    return button;
  }

  function createToggle(label, pressed, onClick) {
    const button = createButton(label, onClick);
    button.className = "sypi-diff-toggle";
    button.setAttribute("aria-pressed", String(pressed));
    return button;
  }

  function createToolbarButton(label, attribute, onClick) {
    const button = createButton(label, onClick);
    button.dataset.diffAction = attribute.replace("data-diff-", "");
    return button;
  }

  function createFileIndex() {
    const nav = document.createElement("nav");
    nav.className = "sypi-diff-index";
    nav.setAttribute("aria-label", "Changed files");
    const search = document.createElement("input");
    search.className = "sypi-diff-search";
    search.type = "search";
    search.placeholder = "Filter files";
    search.value = state.fileQuery;
    search.setAttribute("aria-label", "Filter changed files");
    search.addEventListener("input", () => {
      state.fileQuery = search.value;
      const selectionStart = search.selectionStart ?? search.value.length;
      const selectionEnd = search.selectionEnd ?? selectionStart;
      render();
      const nextSearch = state.root?.querySelector(".sypi-diff-search");
      if (nextSearch instanceof HTMLInputElement) {
        nextSearch.focus();
        nextSearch.setSelectionRange(selectionStart, selectionEnd);
      }
    });
    nav.append(search);
    const list = document.createElement("div");
    list.className = "sypi-diff-index-list";
    const query = state.fileQuery.toLowerCase();
    for (const [index, file] of state.document.files.entries()) {
      if (
        query &&
        !file.path.toLowerCase().includes(query) &&
        !file.oldPath?.toLowerCase().includes(query)
      )
        continue;
      const link = document.createElement("button");
      link.className = "sypi-diff-index-item";
      link.type = "button";
      link.dataset.diffFile = String(index);
      link.setAttribute("aria-current", String(index === state.selectedFile));
      const path = document.createElement("code");
      path.textContent = file.path;
      const meta = document.createElement("span");
      meta.className = "sypi-diff-index-meta";
      meta.textContent = `+${file.additions} −${file.deletions}`;
      link.append(path, meta);
      link.addEventListener("click", (event) => {
        event.preventDefault();
        focusFile(file.path);
      });
      list.append(link);
    }
    if (!list.childElementCount)
      list.append(createEmptyState("No matching files", "Try a shorter path or clear the filter."));
    nav.append(list);
    return nav;
  }

  function createFileList() {
    const list = document.createElement("div");
    list.className = "sypi-diff-files";
    state.fileRows = [];
    const index = state.selectedFile;
    const file = state.document.files[index];
    if (file) {
      const section = document.createElement("section");
      section.className = "sypi-diff-file";
      section.id = `sypi-diff-${index}`;
      section.dataset.diffPath = file.path;
      const currentHunk =
        index === state.selectedFile ? file.hunks[state.currentHunkIndex] : undefined;
      if (currentHunk) section.dataset.diffCurrentHunk = currentHunk.id;
      section.append(createFileHeader(file));
      const body = createFileBody(file, index);
      section.append(body);
      list.append(section);
      state.fileRows.push({ file, section, body });
    }
    return list;
  }

  function createFileHeader(file) {
    const header = document.createElement("header");
    header.className = "sypi-diff-file-header";
    const identity = document.createElement("div");
    identity.className = "sypi-diff-file-identity";
    const path = document.createElement("code");
    path.className = "sypi-diff-file-path";
    path.textContent = file.path;
    const files = createButton("Files", () => {
      state.root?.querySelector(".sypi-diff-search")?.focus();
    });
    files.className = "sypi-diff-files-button";
    identity.append(files, path);
    if (file.oldPath && file.oldPath !== file.path) {
      const oldPath = document.createElement("span");
      oldPath.className = "sypi-diff-old-path";
      oldPath.textContent = `from ${file.oldPath}`;
      identity.append(oldPath);
    }

    const summary = document.createElement("div");
    summary.className = "sypi-diff-file-summary";
    const status = document.createElement("span");
    status.className = `sypi-diff-status ${file.status}`;
    status.textContent = file.binary ? "binary" : (STATUS_LABELS[file.status] ?? file.status);
    const stats = document.createElement("span");
    stats.className = "sypi-diff-file-counts";
    stats.textContent = file.binary ? "" : `+${file.additions} −${file.deletions}`;
    const copy = createButton("Copy path", () => void copyPath(file.path));
    copy.className = "sypi-diff-copy";
    summary.append(status, stats, copy);
    header.append(identity, summary);
    return header;
  }

  function createFileBody(file, index) {
    const body = document.createElement("div");
    body.className = "sypi-diff-body";
    if (file.binary) {
      body.append(createEmptyState("Binary file", "Binary content is not rendered as text."));
      return body;
    }
    if (file.status === "renamed" && file.hunks.length === 0) {
      body.append(createEmptyState("Renamed file", "The file path changed without text changes."));
      return body;
    }
    if (file.status === "deleted" && file.hunks.length === 0) {
      body.append(
        createEmptyState("Deleted file", "The file no longer exists in the working tree."),
      );
      return body;
    }
    if (file.hunks.length === 0) {
      body.append(createEmptyState("No text changes", "The file has no renderable diff hunks."));
      return body;
    }
    const rows = buildDiffRows(file, settings);
    const copy = createButton(
      "Copy hunk",
      () => void copyHunk(file.path, state.currentHunkIndex >= 0 ? state.currentHunkIndex : 0),
    );
    copy.className = "sypi-diff-copy-hunk";
    body.append(createBodyToolbar(file, copy), createVirtualLines(file, rows, index));
    return body;
  }

  function createVirtualLines(file, rows, fileIndex) {
    const lines = document.createElement("div");
    lines.className = "sypi-diff-lines";
    lines.dataset.diffRows = String(rows.length);
    lines.dataset.diffFileIndex = String(fileIndex);
    lines.dataset.diffVirtualized = String(
      rows.length >= clampInteger(settings.virtualizeAfter, 0, 1000000, 240),
    );
    const spacer = document.createElement("div");
    spacer.className = "sypi-diff-spacer";
    spacer.setAttribute("aria-hidden", "true");
    const window = document.createElement("div");
    window.className = "sypi-diff-window";
    lines.append(spacer, window);
    const record = {
      file,
      rows,
      lines,
      window,
      renderedRows: 0,
      start: -1,
      end: -1,
      onScroll: undefined,
    };
    state.fileBodies.set(fileIndex, record);
    lines.addEventListener("scroll", () => renderVirtualWindow(record));
    renderVirtualWindow(record);
    return lines;
  }

  function renderVirtualWindow(record) {
    const { lines, rows, window } = record;
    const virtualized = rows.length >= clampInteger(settings.virtualizeAfter, 0, 1000000, 240);
    const visible = virtualized
      ? visibleWindow(lines, rows.length)
      : { start: 0, end: rows.length };
    if (visible.start === record.start && visible.end === record.end) return;
    record.start = visible.start;
    record.end = visible.end;
    record.renderedRows = visible.end - visible.start;
    state.renderCount += 1;
    window.replaceChildren();
    setExternalStyle(
      window,
      "transform",
      virtualized ? `translateY(${visible.start * ROW_HEIGHT}px)` : undefined,
      `diff-window-${record.file.path.replace(/[^a-z0-9_-]/giu, "-").slice(0, 48)}`,
    );
    for (let index = visible.start; index < visible.end; index += 1) {
      const row = rows[index];
      if (row) window.append(createRow(row, index));
    }
    const spacer = lines.firstElementChild;
    if (spacer)
      setExternalStyle(
        spacer,
        "height",
        `${rows.length * ROW_HEIGHT}px`,
        `diff-spacer-${record.file.path.replace(/[^a-z0-9_-]/giu, "-").slice(0, 48)}`,
      );
  }

  function visibleWindow(lines, total) {
    const height = Math.max(lines.clientHeight, ROW_HEIGHT * 12);
    const overscan = clampInteger(settings.renderChunk, 24, 1000, 160);
    return getRenderWindow(total, lines.scrollTop, height, overscan);
  }

  function createRow(row, index) {
    if (row.kind === "collapse") return createCollapseRow(row, index);
    const wrapper = document.createElement("div");
    wrapper.className = `sypi-diff-row ${row.kind}`;
    wrapper.dataset.diffRow = String(index);
    if (row.hunkIndex !== undefined) wrapper.dataset.diffHunk = String(row.hunkIndex);
    if (row.oldLine !== undefined) wrapper.dataset.oldLine = String(row.oldLine);
    if (row.newLine !== undefined) wrapper.dataset.newLine = String(row.newLine);
    if (row.kind === "hunk" && row.hunkIndex === state.currentHunkIndex) {
      wrapper.dataset.diffCurrentHunkRow = "true";
    }
    const marker = document.createElement("span");
    marker.className = "sypi-diff-marker";
    marker.textContent =
      row.kind === "add" ? "+" : row.kind === "remove" ? "−" : row.kind === "meta" ? "" : " ";
    const old = document.createElement("span");
    old.className = "sypi-diff-line-number old";
    old.textContent = state.lineNumbers && row.oldLine !== undefined ? String(row.oldLine) : "";
    const next = document.createElement("span");
    next.className = "sypi-diff-line-number new";
    next.textContent = state.lineNumbers && row.newLine !== undefined ? String(row.newLine) : "";
    const text = document.createElement("code");
    text.className = "sypi-diff-text";
    text.textContent = displayWhitespace(row.text ?? "", state.showWhitespace);
    wrapper.append(marker, old, next, text);
    if (effectiveMode() === "split") {
      wrapper.classList.add("split");
      wrapper.replaceChildren(
        ...(row.kind === "hunk" ? [createSplitHunkCell(row)] : createSplitCells(row)),
      );
    }
    return wrapper;
  }

  function createSplitHunkCell(row) {
    const cell = document.createElement("span");
    cell.className = "sypi-diff-split-hunk";
    cell.textContent = displayWhitespace(row.text ?? "", state.showWhitespace);
    return cell;
  }

  function createSplitCells(row) {
    const left = createSplitCell(
      "old",
      row.kind === "add" ? undefined : row.oldLine,
      row.kind === "add" ? "" : (row.text ?? ""),
      row.kind === "remove" ? "remove" : row.kind === "context" ? "context" : "meta",
    );
    const right = createSplitCell(
      "new",
      row.kind === "remove" ? undefined : row.newLine,
      row.kind === "remove" ? "" : (row.text ?? ""),
      row.kind === "add" ? "add" : row.kind === "context" ? "context" : "meta",
    );
    return [left, right];
  }

  function createSplitCell(side, lineNumber, textValue, kind) {
    const cell = document.createElement("span");
    cell.className = `sypi-diff-split-cell ${side} ${kind}`;
    const number = document.createElement("span");
    number.className = "sypi-diff-line-number";
    number.textContent = state.lineNumbers && lineNumber !== undefined ? String(lineNumber) : "";
    const text = document.createElement("code");
    text.className = "sypi-diff-text";
    text.textContent = displayWhitespace(textValue, state.showWhitespace);
    cell.append(number, text);
    return cell;
  }

  function createCollapseRow(row, index) {
    const wrapper = document.createElement("div");
    wrapper.className = "sypi-diff-row collapse";
    wrapper.dataset.diffRow = String(index);
    const button = row.expandable
      ? createButton(`${row.count} unchanged lines`, () => {
          const body = state.fileBodies.get(findFileIndexForRows(row));
          if (!body) return;
          const position = body.rows.indexOf(row);
          if (position < 0) return;
          body.rows.splice(position, 1, ...row.lines);
          body.lines.dataset.diffRows = String(body.rows.length);
          body.start = -1;
          body.end = -1;
          renderVirtualWindow(body);
        })
      : document.createElement("span");
    button.className = "sypi-diff-expand";
    button.textContent = `${row.count} unchanged ${row.count === 1 ? "line" : "lines"}`;
    wrapper.append(button);
    return wrapper;
  }

  function findFileIndexForRows(row) {
    for (const [index, body] of state.fileBodies) {
      if (body.rows.includes(row)) return index;
    }
    return -1;
  }

  function effectiveMode() {
    if (state.mode !== "auto") return state.mode;
    const width = state.root?.clientWidth ?? 0;
    if (width > 0) return resolveDiffMode("auto", width);
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      return window.matchMedia(`(min-width: ${SPLIT_MIN_WIDTH}px)`).matches ? "split" : "unified";
    }
    return "unified";
  }

  function installResizeObserver() {
    state.resizeObserver?.disconnect();
    if (!state.root || state.mode !== "auto" || typeof ResizeObserver !== "function") return;
    state.resizeObserver = new ResizeObserver(() => {
      const mode = effectiveMode();
      if (state.root?.dataset.diffMode !== mode) render();
    });
    state.resizeObserver.observe(state.root);
  }

  function moveHunk(direction) {
    const selected = state.fileRows[0];
    const hunks = selected
      ? selected.file.hunks.map((hunk, hunkIndex) => ({ ...selected, hunk, hunkIndex }))
      : [];
    if (hunks.length === 0) return false;
    const nextIndex = state.currentHunkIndex + direction;
    if (nextIndex < 0 || nextIndex >= hunks.length) return false;
    const target = hunks[nextIndex];
    if (!target) return false;
    state.currentHunkIndex = nextIndex;
    render();
    return true;
  }

  function focusCurrentHunk() {
    if (state.currentHunkIndex < 0) return;
    const body = state.fileBodies.get(state.selectedFile);
    if (!body) return;
    const rowIndex = body.rows.findIndex(
      (row) => row.hunkIndex === state.currentHunkIndex && row.kind === "hunk",
    );
    if (rowIndex < 0) return;
    body.lines.scrollTop = rowIndex * ROW_HEIGHT;
    renderVirtualWindow(body);
    const row = body.window.querySelector(`[data-diff-row="${rowIndex}"]`);
    if (row instanceof HTMLElement) row.dataset.diffCurrentHunkRow = "true";
  }

  function moveFile(direction) {
    const next = state.selectedFile + direction;
    if (next < 0 || next >= state.document.files.length) return false;
    state.selectedFile = next;
    state.currentHunkIndex = -1;
    render();
    return true;
  }

  function focusFile(path) {
    const index = state.document.files.findIndex(
      (file) => file.path === path || file.oldPath === path,
    );
    if (index < 0) return false;
    state.selectedFile = index;
    state.currentHunkIndex = -1;
    if (state.mounted) render();
    return true;
  }

  async function copyPath(path) {
    return writeClipboard(path);
  }

  async function copyHunk(path, hunkIndex = 0) {
    const file = state.document.files.find(
      (entry) => entry.path === path || entry.oldPath === path,
    );
    const hunk = file?.hunks[hunkIndex];
    if (!hunk) return false;
    return writeClipboard(hunk.raw || hunk.lines.map((line) => line.raw).join("\n"));
  }

  function destroy() {
    state.resizeObserver?.disconnect();
    state.resizeObserver = undefined;
    state.fileBodies.clear();
    if (state.root && state.onKeydown) state.root.removeEventListener("keydown", state.onKeydown);
    state.onKeydown = undefined;
    if (state.root) state.root.replaceChildren();
    state.mounted = false;
    state.destroyed = true;
  }
}

function parseUnifiedDiffSource(source, metadata = {}) {
  const bounded = boundedDiffSource(source);
  const lines = normalizeInput(bounded.text);
  const files = [];
  let file;
  let hunk;
  let oldLine = 0;
  let newLine = 0;

  const ensureFile = () => {
    if (!file) {
      file = createFile("patch");
      files.push(file);
    }
    return file;
  };
  const finishHunk = () => {
    if (hunk && file) {
      hunk.raw = hunk.rawLines.join("\n");
      file.hunks.push(hunk);
    }
    hunk = undefined;
  };
  const finishFile = () => {
    finishHunk();
    if (file) finalizeFile(file);
    file = undefined;
  };

  for (const line of lines) {
    if (line === "") continue;
    if (line.startsWith("diff --git ")) {
      finishFile();
      const paths = parseGitHeader(line.slice("diff --git ".length));
      file = createFile(paths.newPath || paths.oldPath || "patch", paths.oldPath, paths.newPath);
      files.push(file);
      continue;
    }
    if (line.startsWith("diff --cc ") || line.startsWith("diff --combined ")) {
      finishFile();
      file = createFile(unquotePath(line.slice(line.indexOf(" ") + 1)));
      files.push(file);
      continue;
    }
    const current = ensureFile();
    if (line.startsWith("new file mode ")) {
      current.statusHint = "added";
      continue;
    }
    if (line.startsWith("deleted file mode ")) {
      current.statusHint = "deleted";
      continue;
    }
    if (line.startsWith("rename from ")) {
      current.oldPath = unquotePath(line.slice("rename from ".length));
      current.statusHint = "renamed";
      continue;
    }
    if (line.startsWith("rename to ")) {
      current.path = unquotePath(line.slice("rename to ".length));
      current.statusHint = "renamed";
      continue;
    }
    if (line.startsWith("Binary files ") || line === "GIT binary patch") {
      finishHunk();
      current.binary = true;
      continue;
    }
    if (line.startsWith("--- ")) {
      const oldPath = parsePatchPath(line.slice(4));
      current.oldPath = oldPath;
      if (oldPath === undefined) current.statusHint = "added";
      continue;
    }
    if (line.startsWith("+++ ")) {
      const newPath = parsePatchPath(line.slice(4));
      current.newPath = newPath;
      if (newPath === undefined) current.statusHint = "deleted";
      if (newPath !== undefined) current.path = newPath;
      continue;
    }
    const hunkMatch = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))?(?: @@ ?(.*))?$/u.exec(line);
    if (hunkMatch) {
      finishHunk();
      oldLine = Number(hunkMatch[1]);
      newLine = Number(hunkMatch[3]);
      hunk = {
        id: `${files.length - 1}-${current.hunks.length}`,
        header: line,
        section: hunkMatch[5] ?? "",
        oldStart: oldLine,
        oldCount: Number(hunkMatch[2] ?? 1),
        newStart: newLine,
        newCount: Number(hunkMatch[4] ?? 1),
        lines: [],
        rawLines: [line],
      };
      continue;
    }
    if (hunk) {
      const prefix = line[0] ?? "";
      if (prefix === " " || prefix === "+" || prefix === "-") {
        const kind = prefix === "+" ? "add" : prefix === "-" ? "remove" : "context";
        const parsed = {
          kind,
          text: line.slice(1),
          raw: line,
          oldLine: kind === "add" ? undefined : oldLine,
          newLine: kind === "remove" ? undefined : newLine,
          hunkIndex: current.hunks.length,
        };
        hunk.lines.push(parsed);
        hunk.rawLines.push(line);
        if (kind !== "add") oldLine += 1;
        if (kind !== "remove") newLine += 1;
      } else if (line.startsWith("\\ No newline at end of file")) {
        hunk.lines.push({ kind: "meta", text: line, raw: line, hunkIndex: current.hunks.length });
        hunk.rawLines.push(line);
      } else if (line !== "") {
        hunk.rawLines.push(line);
      }
      continue;
    }
  }
  finishFile();
  for (const entry of files) finalizeFile(entry);
  return createDiffDocument(files, metadata, bounded);
}

function boundedDiffSource(source) {
  const original = String(source ?? "");
  const bounded = boundedDiffText(original);
  return {
    text: bounded,
    originalBytes: new TextEncoder().encode(original).byteLength,
    bytes: new TextEncoder().encode(bounded).byteLength,
    truncated: bounded !== original,
  };
}

function createDiffDocument(files, metadata = {}, bounded) {
  const source = metadata && typeof metadata === "object" ? metadata : {};
  const availability = normalizeAvailability(source);
  const scope = normalizeScope(source.scope ?? source.kind);
  return {
    files,
    stats: summarizeDiff(files),
    scope,
    availability,
    reason: stringValue(source.reason ?? source.error),
    truncated: bounded?.truncated === true,
    sourceBytes: bounded?.originalBytes ?? 0,
    renderedBytes: bounded?.bytes ?? 0,
  };
}

function hasDiffScopes(value) {
  if (!value || typeof value !== "object") return false;
  const record = value;
  return (
    record.scopes !== undefined ||
    record.staged !== undefined ||
    record.unstaged !== undefined ||
    record.working !== undefined ||
    record.cached !== undefined
  );
}

function parseScopedDiff(input) {
  const source = input && typeof input === "object" ? input : {};
  const values = source.scopes && typeof source.scopes === "object" ? source.scopes : source;
  const scopes = {};
  for (const scope of DIFF_SCOPES) {
    const candidate = values[scope] ?? (scope === "staged" ? values.cached : undefined);
    if (candidate === undefined) continue;
    const entry = candidate && typeof candidate === "object" ? candidate : { diff: candidate };
    const diff = typeof entry.diff === "string" ? entry.diff : "";
    scopes[scope] = parseUnifiedDiffSource(diff, { ...source, ...entry, scope });
  }
  if (Object.keys(scopes).length === 0 && typeof source.diff === "string") {
    const fallback = parseUnifiedDiffSource(source.diff, source);
    return { ...fallback, scopes: { [fallback.scope]: fallback } };
  }
  const requested = normalizeScope(source.scope);
  const firstScope = Object.keys(scopes)[0];
  const selectedScope = scopes[requested]
    ? requested
    : scopes.unstaged
      ? "unstaged"
      : (firstScope ?? "working");
  const selected =
    scopes[selectedScope] ?? createDiffDocument([], { ...source, scope: selectedScope });
  return {
    ...selected,
    scopes,
    scope: selectedScope,
  };
}

function normalizeFiles(input, metadata = {}) {
  const files = input.map((value, index) => normalizeFile(value, index));
  return createDiffDocument(files, metadata);
}

function normalizeFile(value, index) {
  const record = value && typeof value === "object" ? value : {};
  if (typeof record.diff === "string") {
    const parsed = parseUnifiedDiffSource(record.diff);
    const first = parsed.files[0];
    if (first) {
      if (typeof record.path === "string") first.path = record.path;
      if (typeof record.status === "string") first.statusHint = normalizeStatus(record.status);
      finalizeFile(first);
      return first;
    }
  }
  const file = createFile(
    stringValue(record.path) || stringValue(record.name) || `file-${index + 1}`,
    stringValue(record.oldPath),
    stringValue(record.newPath),
  );
  file.statusHint = normalizeStatus(record.status);
  file.binary = record.binary === true || record.isBinary === true;
  const hunks = Array.isArray(record.hunks) ? record.hunks : [];
  for (const [hunkIndex, valueHunk] of hunks.entries()) {
    const hunkRecord = valueHunk && typeof valueHunk === "object" ? valueHunk : {};
    const lines = Array.isArray(hunkRecord.lines) ? hunkRecord.lines : [];
    const hunk = {
      id: stringValue(hunkRecord.id) || `${index}-${hunkIndex}`,
      header: stringValue(hunkRecord.header),
      section: stringValue(hunkRecord.section),
      oldStart: numberValue(hunkRecord.oldStart, 1),
      oldCount: numberValue(hunkRecord.oldCount, 0),
      newStart: numberValue(hunkRecord.newStart, 1),
      newCount: numberValue(hunkRecord.newCount, 0),
      lines: [],
      rawLines: [],
      raw: stringValue(hunkRecord.raw),
    };
    for (const valueLine of lines) {
      const lineRecord = valueLine && typeof valueLine === "object" ? valueLine : {};
      const kind = normalizeLineKind(lineRecord.kind);
      const text = stringValue(lineRecord.text);
      hunk.lines.push({
        kind,
        text,
        raw: stringValue(lineRecord.raw) || `${kindPrefix(kind)}${text}`,
        oldLine: optionalNumber(lineRecord.oldLine),
        newLine: optionalNumber(lineRecord.newLine),
        hunkIndex,
      });
    }
    hunk.rawLines = [hunk.header, ...hunk.lines.map((line) => line.raw)];
    if (!hunk.raw) hunk.raw = hunk.rawLines.join("\n");
    file.hunks.push(hunk);
  }
  finalizeFile(file);
  return file;
}

function createFile(path, oldPath, newPath) {
  return {
    path: path || newPath || oldPath || "patch",
    oldPath: oldPath || undefined,
    newPath: newPath || undefined,
    statusHint: undefined,
    status: "modified",
    binary: false,
    hunks: [],
    additions: 0,
    deletions: 0,
  };
}

function finalizeFile(file) {
  if (file.newPath && file.newPath !== "/dev/null") file.path = file.newPath;
  if (file.oldPath === "/dev/null") file.oldPath = undefined;
  if (file.path === "/dev/null") file.path = file.oldPath || "patch";
  if (
    file.statusHint === "renamed" ||
    (file.oldPath && file.oldPath !== file.path && file.hunks.length === 0)
  )
    file.status = "renamed";
  else if (file.statusHint === "added") file.status = "added";
  else if (file.statusHint === "deleted") file.status = "deleted";
  else if (file.oldPath === undefined && file.newPath === undefined && file.hunks.length > 0)
    file.status = "modified";
  else if (file.oldPath === undefined) file.status = "added";
  else if (file.newPath === undefined) file.status = "deleted";
  else file.status = "modified";
  file.additions = 0;
  file.deletions = 0;
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      if (line.kind === "add") file.additions += 1;
      if (line.kind === "remove") file.deletions += 1;
    }
  }
  return file;
}

function summarizeDiff(files) {
  return {
    files: files.length,
    additions: files.reduce((total, file) => total + file.additions, 0),
    deletions: files.reduce((total, file) => total + file.deletions, 0),
    binary: files.filter((file) => file.binary).length,
    renamed: files.filter((file) => file.status === "renamed").length,
    added: files.filter((file) => file.status === "added").length,
    deleted: files.filter((file) => file.status === "deleted").length,
  };
}

function parseGitHeader(value) {
  const tokens = splitPathTokens(value);
  return {
    oldPath: stripPrefix(tokens[0]),
    newPath: stripPrefix(tokens[1]),
  };
}

function parsePatchPath(value) {
  const token = splitPathTokens(value)[0];
  if (!token) return undefined;
  if (token === "/dev/null") return undefined;
  return stripPrefix(unquotePath(token));
}

function splitPathTokens(value) {
  const tokens = [];
  let token = "";
  let quoted = false;
  let escaped = false;
  for (const character of value.trim()) {
    if (escaped) {
      token += character;
      escaped = false;
      continue;
    }
    if (character === "\\" && quoted) {
      escaped = true;
      continue;
    }
    if (character === '"') {
      quoted = !quoted;
      continue;
    }
    if (/\s/u.test(character) && !quoted) {
      if (token) tokens.push(token);
      token = "";
    } else token += character;
  }
  if (token) tokens.push(token);
  return tokens;
}

function unquotePath(value) {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replaceAll('\\"', '"').replaceAll("\\\\", "\\");
  }
  return trimmed;
}

function stripPrefix(path) {
  if (!path) return undefined;
  const prefix = PATH_PREFIXES.find((value) => path.startsWith(value));
  return prefix ? path.slice(prefix.length) : path;
}

function normalizeInput(source) {
  return String(source).replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
}

function normalizeStatus(value) {
  if (value === "added" || value === "deleted" || value === "renamed" || value === "modified")
    return value;
  return undefined;
}

function normalizeScope(value) {
  return DIFF_SCOPES.includes(value) ? value : "working";
}

function normalizeAvailability(value) {
  if (!value || typeof value !== "object") return "available";
  if (value.available === false || value.status === "unavailable") return "unavailable";
  if (value.status === "empty") return "empty";
  return "available";
}

function normalizeLineKind(value) {
  return value === "add" || value === "remove" || value === "context" || value === "meta"
    ? value
    : "context";
}

function kindPrefix(kind) {
  return kind === "add" ? "+" : kind === "remove" ? "-" : kind === "meta" ? "" : " ";
}

function stringValue(value) {
  return typeof value === "string" ? value : "";
}

function numberValue(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback;
}

function optionalNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : undefined;
}

function clampInteger(value, minimum, maximum, fallback) {
  const number = typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback;
  return Math.min(maximum, Math.max(minimum, number));
}

function normalizeMode(value) {
  return value === "split" || value === "unified" ? value : "auto";
}

function displayWhitespace(value, visible) {
  if (!visible) return value;
  return value.replaceAll("\t", "→\t").replaceAll(" ", "·");
}

function createBodyToolbar(file, copy) {
  const toolbar = document.createElement("div");
  toolbar.className = "sypi-diff-body-toolbar";
  const label = document.createElement("span");
  label.textContent = `${file.hunks.length} ${file.hunks.length === 1 ? "hunk" : "hunks"}`;
  toolbar.append(label, copy);
  return toolbar;
}

async function writeClipboard(value) {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return true;
  }
  return false;
}

function createButton(label, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.addEventListener("click", onClick);
  return button;
}

function createEmptyState(title, copy) {
  const empty = document.createElement("div");
  empty.className = "sypi-diff-empty";
  const heading = document.createElement("strong");
  heading.textContent = title;
  const message = document.createElement("span");
  message.textContent = copy;
  empty.append(heading, message);
  return empty;
}

function isElement(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof value.append === "function" &&
    typeof value.replaceChildren === "function"
  );
}

export default { createDiffViewer, parseDiff, buildDiffRows, getRenderWindow, resolveDiffMode };
