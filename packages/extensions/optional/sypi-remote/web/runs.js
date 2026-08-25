const MAX_RENDERED_RUNS = 80;
const SUMMARY_LIMIT = 180;
const STATUS_ORDER = new Map([
  ["running", 0],
  ["needs-approval", 1],
  ["idle", 2],
  ["done", 3],
  ["failed", 4],
  ["canceled", 5],
]);
const controllers = new WeakMap();

function record(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}

function list(value) {
  return Array.isArray(value) ? value : [];
}

function text(value, fallback = "") {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
}

function number(value, fallback = 0) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function integer(value, fallback = 0) {
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function cssEscape(value) {
  const css = globalThis.CSS;
  if (css && typeof css.escape === "function") return css.escape(value);
  return String(value).replaceAll(/[^a-zA-Z0-9_-]/gu, "\\$&");
}

function normalizeStatus(value) {
  const status = text(value, "idle").toLocaleLowerCase().replaceAll("_", "-");
  if (["running", "active", "working", "starting", "queued"].includes(status)) return "running";
  if (["needs-approval", "blocked", "waiting", "approval"].includes(status))
    return "needs-approval";
  if (["done", "complete", "completed", "success", "succeeded"].includes(status)) return "done";
  if (["failed", "failure", "error"].includes(status)) return "failed";
  if (["cancelled", "canceled", "aborted"].includes(status)) return "canceled";
  return "idle";
}

export function statusLabel(value) {
  const labels = {
    running: "Running",
    "needs-approval": "Needs approval",
    done: "Done",
    failed: "Failed",
    canceled: "Canceled",
    idle: "Idle",
  };
  return labels[normalizeStatus(value)];
}

export function formatElapsed(startedAt, now = Date.now(), finishedAt) {
  const started = number(startedAt);
  if (started <= 0) return "—";
  const reportedEnd = number(finishedAt);
  const end = reportedEnd > 0 ? reportedEnd : number(now, Date.now());
  const elapsed = Math.max(0, end - started);
  const seconds = Math.floor(elapsed / 1_000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${String(hours % 24).padStart(2, "0")}h`;
}

function compactText(value, fallback) {
  const result = text(value, fallback ?? "").replaceAll(/\s+/gu, " ");
  return result.length > SUMMARY_LIMIT ? `${result.slice(0, SUMMARY_LIMIT - 1)}…` : result;
}

function stableId(value, index) {
  const id = text(value.id);
  if (id) return id;
  const name = text(value.name, "agent");
  const task = text(value.task);
  return `${name}:${task || index}`;
}

function modelLabel(value) {
  const model = record(value.model);
  if (typeof value.model === "string") return value.model;
  if (typeof value.modelId === "string") return value.modelId;
  if (typeof value.modelName === "string") return value.modelName;
  if (typeof model.name === "string") return model.name;
  if (typeof model.id === "string") return model.id;
  if (typeof value.provider === "string" && typeof value.model === "string")
    return `${value.provider}/${value.model}`;
  return "Model not reported";
}

function latestSummary(value) {
  const tail = list(value.tail);
  return compactText(
    value.summary ?? value.latestActivity ?? tail.at(-1) ?? value.result ?? value.task,
    "No recent activity",
  );
}

export function normalizeRunRecord(value, index = 0, now = Date.now()) {
  const source = record(value);
  const status = normalizeStatus(source.status);
  const unread = integer(
    source.unread ?? source.unreadCount ?? source.unreadMessages,
    status === "needs-approval" ? 1 : 0,
  );
  const startedAt = number(source.startedAt);
  const finishedAt = number(source.finishedAt);
  return {
    id: stableId(source, index),
    name: compactText(source.name, "Unnamed agent"),
    task: compactText(source.task, "No task description"),
    status,
    statusLabel: statusLabel(status),
    model: compactText(modelLabel(source), "Model not reported"),
    elapsed: formatElapsed(startedAt, now, finishedAt),
    startedAt,
    finishedAt,
    summary: latestSummary(source),
    unread,
    toolCalls: integer(source.toolCalls),
    worktree: compactText(source.worktree, "Workspace not reported"),
    ticket: compactText(source.ticket),
    result: compactText(source.result),
    tail: list(source.tail)
      .map((entry) => compactText(entry))
      .filter(Boolean)
      .slice(-4),
    isolated: source.isolated === true,
    displayOrder: number(source.displayOrder, index),
  };
}

function capabilityState(snapshot) {
  const source = record(snapshot);
  const capabilities = record(source.capabilities);
  const direct = capabilities.multiAgent ?? capabilities["multi-agent"];
  if (typeof direct === "boolean") return { enabled: direct };
  const manifests = [capabilities.manifest, capabilities, source.manifest];
  for (const candidate of manifests) {
    const module = list(record(candidate).modules).find(
      (entry) => text(record(entry).id) === "multi-agent",
    );
    if (module !== undefined) {
      const value = record(module);
      return {
        enabled:
          value.enabled !== false && value.available !== false && value.status !== "unavailable",
        reason: text(value.reason),
      };
    }
  }
  return { enabled: true };
}

function sessionAgentSnapshot(snapshot) {
  const source = record(snapshot);
  const agents = list(source.agents);
  const sessionId = text(record(source.session).id);
  const matching = agents.find((candidate) => text(record(candidate).sessionId) === sessionId);
  if (matching !== undefined) return record(matching);
  const first = agents.find((candidate) => Array.isArray(record(candidate).records));
  return first === undefined ? {} : record(first);
}

function orderedRecords(records, now) {
  return records
    .map((value, index) => normalizeRunRecord(value, index, now))
    .toSorted(
      (left, right) =>
        (STATUS_ORDER.get(left.status) ?? 9) - (STATUS_ORDER.get(right.status) ?? 9) ||
        left.displayOrder - right.displayOrder ||
        left.id.localeCompare(right.id),
    );
}

export function normalizeRunsSnapshot(snapshot, now = Date.now()) {
  const source = record(snapshot);
  const capability = capabilityState(source);
  const session = sessionAgentSnapshot(source);
  const availableAgents = list(session.availableAgents ?? source.availableAgents)
    .map((value) => text(value))
    .filter(Boolean);
  const records = orderedRecords(list(session.records), now);
  return {
    enabled: capability.enabled,
    reason: capability.reason || "multi-agent support is not enabled on this host",
    availableAgents,
    records,
    total: records.length,
    active: records.filter((candidate) => candidate.status === "running").length,
    attention: records.filter((candidate) => candidate.status === "needs-approval").length,
  };
}

function actionButton(label, action, agentId, className = "secondary", disabled = false) {
  return `<button class="${className}" type="button" data-run-action="${action}" data-agent-id="${escapeHtml(agentId)}"${disabled ? " disabled" : ""}>${label}</button>`;
}

function launchMarkup(model, draft = {}) {
  if (model.availableAgents.length === 0) return "";
  const options = model.availableAgents
    .map(
      (name) =>
        `<option value="${escapeHtml(name)}"${name === draft.name ? " selected" : ""}>${escapeHtml(name)}</option>`,
    )
    .join("");
  return `<form class="runs-launch" data-run-launch><label><span>Agent</span><select name="name" aria-label="Agent role">${options}</select></label><label class="runs-launch-task"><span>Task</span><input name="task" type="text" maxlength="4000" required placeholder="What should this run own?" value="${escapeHtml(draft.task ?? "")}" /></label><label class="runs-worktree"><input name="worktree" type="checkbox"${draft.worktree === false ? "" : " checked"} /> <span>Isolated workspace</span></label><button class="primary" type="submit">Start run</button></form>`;
}

function cardMarkup(run, expanded, steering, pending, steerDraft = "") {
  const active = run.status === "running" || run.status === "needs-approval";
  const metadata = [
    run.model,
    run.elapsed,
    `${run.toolCalls} ${run.toolCalls === 1 ? "tool" : "tools"}`,
  ];
  const unread = run.unread > 0 ? `<span class="runs-unread">${run.unread} unread</span>` : "";
  const tail =
    run.tail.length > 0
      ? `<ul class="runs-tail">${run.tail.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>`
      : "";
  const detail = `<div class="runs-detail"${expanded ? "" : " hidden"}><dl class="runs-facts"><div><dt>Task</dt><dd>${escapeHtml(run.task)}</dd></div><div><dt>Workspace</dt><dd>${escapeHtml(run.worktree)}</dd></div>${run.ticket ? `<div><dt>Ticket</dt><dd>${escapeHtml(run.ticket)}</dd></div>` : ""}</dl>${run.result ? `<p class="runs-result"><strong>Result</strong>${escapeHtml(run.result)}</p>` : ""}${tail}${steering ? `<form class="runs-steer" data-run-steer><label for="steer-${escapeHtml(run.id)}">Message ${escapeHtml(run.name)}</label><textarea id="steer-${escapeHtml(run.id)}" name="text" rows="2" maxlength="4000" required placeholder="Give this run a focused update">${escapeHtml(steerDraft)}</textarea><div class="runs-steer-actions"><button class="secondary" type="button" data-run-action="close-steer" data-agent-id="${escapeHtml(run.id)}">Close</button><button class="primary" type="submit"${pending ? " disabled" : ""}>Send update</button></div></form>` : ""}</div>`;
  return `<article class="runs-card status-${run.status}" data-run-id="${escapeHtml(run.id)}"><div class="runs-status-mark" aria-hidden="true"></div><div class="runs-card-main"><header class="runs-card-head"><div class="runs-card-title"><h2>${escapeHtml(run.name)}</h2><span class="runs-status">${escapeHtml(run.statusLabel)}</span></div>${unread}</header><p class="runs-summary">${escapeHtml(run.summary)}</p><p class="runs-meta">${metadata.map((item) => `<span>${escapeHtml(item)}</span>`).join("")}</p><div class="runs-actions"><button class="secondary" type="button" data-run-action="inspect" data-agent-id="${escapeHtml(run.id)}" aria-expanded="${expanded ? "true" : "false"}">${expanded ? "Hide details" : "Inspect"}</button>${actionButton("Open", "open", run.id)}${active ? actionButton("Steer", "steer", run.id) : ""}${active ? actionButton("Cancel", "cancel", run.id, "danger", pending) : ""}</div>${detail}</div></article>`;
}

export function renderRunsMarkup(model, options = {}) {
  if (!model.enabled) {
    return `<section class="runs-view" data-runs-view><section class="runs-unavailable" role="status"><h1>Runs</h1><p>Multi-agent support is unavailable on this host.</p><p class="subtle">${escapeHtml(model.reason)}</p></section></section>`;
  }
  const search = text(options.search);
  const filter = text(options.filter, "all");
  const normalizedSearch = search.toLocaleLowerCase();
  const filtered = model.records.filter((run) => {
    if (filter === "active" && !["running", "needs-approval"].includes(run.status)) return false;
    if (filter === "attention" && run.status !== "needs-approval") return false;
    if (filter === "finished" && !["done", "failed", "canceled"].includes(run.status)) return false;
    if (!normalizedSearch) return true;
    return [run.name, run.task, run.summary, run.model].some((value) =>
      value.toLocaleLowerCase().includes(normalizedSearch),
    );
  });
  const visible = filtered.slice(0, MAX_RENDERED_RUNS);
  const expanded = options.expanded instanceof Set ? options.expanded : new Set();
  const steering = options.steering instanceof Set ? options.steering : new Set();
  const pending = options.pending instanceof Set ? options.pending : new Set();
  const steerDrafts = options.steerDrafts instanceof Map ? options.steerDrafts : new Map();
  const listMarkup = visible.length
    ? `<div class="runs-list" role="list">${visible.map((run) => cardMarkup(run, expanded.has(run.id), steering.has(run.id), pending.has(`cancel:${run.id}`) || pending.has(`send:${run.id}`), steerDrafts.get(run.id) ?? "")).join("")}</div>`
    : `<section class="runs-empty" role="status"><h2>${model.total === 0 ? "No delegated runs" : "No matching runs"}</h2><p>${model.total === 0 ? "Start a run when you have a focused task to hand off." : "Try a different search or filter."}</p></section>`;
  const capped =
    filtered.length > visible.length
      ? `<p class="runs-boundary">Showing ${visible.length} of ${filtered.length} matching runs. Search to reach another run.</p>`
      : "";
  const filterCount =
    filtered.length > visible.length
      ? `${visible.length} of ${filtered.length}`
      : `${filtered.length}`;
  return `<section class="runs-view" data-runs-view><header class="runs-head"><div><h1>Runs</h1><p class="runs-lede">${model.total === 0 ? "No delegated work is in flight." : `${model.active} active · ${model.attention} need your attention · ${model.total} total`}</p></div><div class="runs-head-actions"><span class="runs-count" aria-label="Run count">${model.total}</span><button class="quiet" type="button" data-run-action="refresh">Refresh</button></div></header>${launchMarkup(model, options.launchDraft)}<div class="runs-toolbar"><label class="runs-search"><span class="sr-only">Search runs</span><input data-run-search type="search" value="${escapeHtml(search)}" placeholder="Search runs" autocomplete="off" /></label><label class="runs-filter"><span class="sr-only">Filter runs</span><select data-run-filter aria-label="Filter runs"><option value="all"${filter === "all" ? " selected" : ""}>All runs</option><option value="active"${filter === "active" ? " selected" : ""}>Active</option><option value="attention"${filter === "attention" ? " selected" : ""}>Needs attention</option><option value="finished"${filter === "finished" ? " selected" : ""}>Finished</option></select></label><span class="runs-filter-count">${filterCount} shown</span></div>${listMarkup}${capped}</section>`;
}

function capabilityUnavailable(context, reason) {
  const documentValue = context.root?.ownerDocument ?? globalThis.document;
  if (!documentValue) return "";
  const element = documentValue.createElement("section");
  element.className = "runs-unavailable";
  element.setAttribute("role", "status");
  element.innerHTML = `<h1>Runs</h1><p>Multi-agent support is unavailable on this host.</p><p class="subtle">${escapeHtml(reason || "Enable the multi-agent extension, then reconnect this device.")}</p>`;
  return element;
}

function contextSnapshot(context) {
  const stateSnapshot = record(context.state).snapshot;
  const snapshot = context.snapshot ?? stateSnapshot ?? {};
  if (context.capabilities === undefined || record(snapshot).capabilities !== undefined)
    return snapshot;
  return { ...record(snapshot), capabilities: context.capabilities };
}

function requestError(value) {
  if (value instanceof Error) return value.message;
  const source = record(value);
  return text(source.error ?? source.reason, "The run command was not accepted.");
}

function controllerFor(context) {
  return context.root && typeof context.root === "object"
    ? controllers.get(context.root)
    : undefined;
}

async function refreshContext(controller) {
  const context = controller.context;
  if (typeof context.refresh === "function") {
    await context.refresh("runs");
    return;
  }
  if (typeof context.request !== "function") return;
  const snapshot = await context.request("api/snapshot");
  if (record(context.state)) context.state.snapshot = snapshot;
  context.snapshot = snapshot;
  controller.update(context);
}

async function sendCommand(controller, command, successMessage) {
  const context = controller.context;
  if (typeof context.request !== "function") {
    controller.toast("The connected host does not expose run controls");
    return false;
  }
  const key = `${command.op}:${command.agentId ?? command.name ?? "launch"}`;
  if (controller.pending.has(key)) return false;
  controller.pending.add(key);
  controller.render();
  try {
    const response = await context.request("api/agents", { method: "POST", body: command });
    if (record(response).ok === false) throw new Error(requestError(response));
    if (successMessage) controller.toast(successMessage);
    await refreshContext(controller);
    return true;
  } catch (error) {
    controller.toast(requestError(error));
    return false;
  } finally {
    controller.pending.delete(key);
    controller.render();
  }
}

function dispatchOpen(controller, run) {
  const context = controller.context;
  if (typeof context.openAgent === "function") {
    void context.openAgent(run.id, run);
    return;
  }
  const EventConstructor = globalThis.CustomEvent;
  if (typeof EventConstructor === "function")
    controller.view.dispatchEvent(
      new EventConstructor("sypi:runs-open", { bubbles: true, detail: run }),
    );
  controller.expanded.add(run.id);
  controller.render();
}

function focusAfterRender(controller, selector) {
  if (!selector) return;
  const target = controller.view.querySelector(selector);
  if (target && typeof target.focus === "function") target.focus({ preventScroll: true });
}

function wireController(controller) {
  const view = controller.view;
  view.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest("[data-run-action]");
    if (!(button instanceof HTMLButtonElement)) return;
    const action = button.dataset.runAction;
    const agentId = button.dataset.agentId;
    const run = controller.model.records.find((candidate) => candidate.id === agentId);
    if (action === "refresh") {
      void refreshContext(controller).catch((error) => controller.toast(requestError(error)));
      return;
    }
    if (action === "inspect" && run) {
      if (controller.expanded.has(run.id)) controller.expanded.delete(run.id);
      else controller.expanded.add(run.id);
      controller.render(`button[data-run-action="inspect"][data-agent-id="${cssEscape(run.id)}"]`);
      return;
    }
    if (action === "open" && run) {
      dispatchOpen(controller, run);
      return;
    }
    if (action === "steer" && run) {
      controller.expanded.add(run.id);
      controller.steering.add(run.id);
      controller.render();
      focusAfterRender(controller, `textarea[id="steer-${cssEscape(run.id)}"]`);
      return;
    }
    if (action === "close-steer" && run) {
      controller.steering.delete(run.id);
      controller.steerDrafts.delete(run.id);
      controller.render();
      return;
    }
    if (action === "cancel" && run) {
      void sendCommand(
        controller,
        { op: "cancel", agentId: run.id },
        `${run.name} cancellation requested`,
      );
    }
  });
  view.addEventListener("submit", (event) => {
    if (!(event.target instanceof HTMLFormElement)) return;
    event.preventDefault();
    if (event.target.matches("[data-run-launch]")) {
      const data = new FormData(event.target);
      const name = text(data.get("name"));
      const task = text(data.get("task"));
      if (!name || !task) return;
      controller.launchDraft = { name, task, worktree: data.get("worktree") === "on" };
      void sendCommand(
        controller,
        { op: "spawn", ...controller.launchDraft },
        `${name} started`,
      ).then((accepted) => {
        if (accepted) controller.launchDraft = {};
        controller.render();
        return undefined;
      });
      return;
    }
    if (!event.target.matches("[data-run-steer]")) return;
    const card = event.target.closest("[data-run-id]");
    const agentId = card?.getAttribute("data-run-id");
    const data = new FormData(event.target);
    const message = text(data.get("text"));
    if (!agentId || !message) return;
    const run = controller.model.records.find((candidate) => candidate.id === agentId);
    void sendCommand(
      controller,
      { op: "send", agentId, text: message },
      run ? `${run.name} updated` : "Run updated",
    ).then((accepted) => {
      if (!accepted) return undefined;
      controller.steerDrafts.delete(agentId);
      controller.steering.delete(agentId);
      controller.render();
      return undefined;
    });
  });
  view.addEventListener("input", (event) => {
    if (event.target instanceof HTMLInputElement && event.target.matches("[data-run-search]")) {
      controller.search = event.target.value;
      controller.render(
        "input[data-run-search]",
        event.target.selectionStart,
        event.target.selectionEnd,
      );
      return;
    }
    if (
      event.target instanceof HTMLTextAreaElement &&
      event.target.matches("[data-run-steer] textarea")
    ) {
      const card = event.target.closest("[data-run-id]");
      const agentId = card?.getAttribute("data-run-id");
      if (agentId) controller.steerDrafts.set(agentId, event.target.value);
    }
  });
  view.addEventListener("change", (event) => {
    if (!(event.target instanceof HTMLSelectElement) || !event.target.matches("[data-run-filter]"))
      return;
    controller.filter = event.target.value;
    controller.render("select[data-run-filter]");
  });
}

export function createRunsView(options = {}) {
  const documentValue = options.document ?? globalThis.document;
  if (!documentValue) throw new Error("runs view needs a document");
  const view = documentValue.createElement("section");
  view.className = "runs-view-host";
  const controller = {
    context: {},
    model: normalizeRunsSnapshot({}),
    view,
    search: "",
    filter: "all",
    expanded: new Set(),
    steering: new Set(),
    steerDrafts: new Map(),
    pending: new Set(),
    launchDraft: {},
    toast: typeof options.toast === "function" ? options.toast : () => {},
    update(context) {
      this.context = context;
      if (typeof context.toast === "function") this.toast = context.toast;
      this.model = normalizeRunsSnapshot(contextSnapshot(context));
      this.render();
    },
    render(focusSelector, selectionStart, selectionEnd) {
      this.view.innerHTML = renderRunsMarkup(this.model, {
        search: this.search,
        filter: this.filter,
        expanded: this.expanded,
        steering: this.steering,
        pending: this.pending,
        steerDrafts: this.steerDrafts,
        launchDraft: this.launchDraft,
      });
      focusAfterRender(this, focusSelector);
      if (this.search && focusSelector === "input[data-run-search]") {
        const input = this.view.querySelector("input[data-run-search]");
        if (input instanceof HTMLInputElement)
          input.setSelectionRange(
            selectionStart ?? this.search.length,
            selectionEnd ?? this.search.length,
          );
      }
    },
    destroy() {
      this.view.replaceChildren();
      this.context = {};
    },
  };
  wireController(controller);
  return controller;
}

function mountRuns(context) {
  const controller = createRunsView({
    document: context.root?.ownerDocument,
    toast: context.toast,
  });
  controllers.set(context.root, controller);
  context.root.replaceChildren(controller.view);
  controller.update(context);
  return () => {
    controller.destroy();
    controllers.delete(context.root);
  };
}

async function updateRuns(context) {
  let controller = controllerFor(context);
  if (!controller) {
    mountRuns(context);
    controller = controllerFor(context);
  }
  if (typeof controller?.update === "function") controller.update(context);
}

function unavailableRuns(context, reason) {
  return capabilityUnavailable(context, reason);
}

export const modules = [
  {
    id: "runs",
    route: "runs",
    capability: "multiAgent",
    mount: mountRuns,
    update: updateRuns,
    fallback: unavailableRuns,
  },
];

export { MAX_RENDERED_RUNS };
