const VIEW_KINDS = new Set([
  "status",
  "list",
  "detail",
  "command",
  "approval",
  "progress",
  "artifact",
  "form",
  "stream",
  "inspector",
]);

const MODULE_KINDS = new Set(["core", "extension"]);
const STATUSES = new Set(["available", "degraded", "unavailable"]);
const MAX_VISIBLE_ACTIONS = 12;
const MAX_VISIBLE_RESOURCES = 12;
const MAX_VISIBLE_VIEWS = 12;
const MAX_SAFE_MODULES = 64;
const MAX_SAFE_DEPTH = 4;
const MAX_SAFE_ITEMS = 24;
const MAX_SAFE_PREFERENCES = 64;
const SENSITIVE_KEY = /pass(word)?|secret|token|key(?:$|[-_A-Z])|credential|authorization|cookie/i;

function record(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}

function text(value, fallback = "") {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
}

function list(value) {
  return Array.isArray(value) ? value : [];
}

function boundedCollection(value, limit) {
  const values = list(value);
  return {
    items: values.slice(0, limit),
    total: values.length,
    truncated: values.length > limit,
  };
}

function boundedList(value, limit = MAX_SAFE_ITEMS) {
  return list(value).slice(0, limit);
}

function boundedStrings(value, limit = MAX_SAFE_PREFERENCES) {
  if (!Array.isArray(value) && !(value instanceof Set)) return [];
  const values = [];
  for (const item of value) {
    if (values.length >= limit) break;
    if (typeof item === "string") values.push(item);
  }
  return values;
}

function withCollectionMeta(items, total, truncated = total > items.length) {
  Object.defineProperties(items, {
    total: { configurable: false, enumerable: false, value: total },
    truncated: { configurable: false, enumerable: false, value: truncated },
  });
  return items;
}

function slug(value) {
  return text(value, "module")
    .toLocaleLowerCase()
    .replaceAll(/[^a-z0-9_-]/g, "-")
    .replaceAll(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 72);
}

function humanize(value, fallback = "Action") {
  const source = text(value, fallback).replaceAll(/[_:.-]+/g, " ");
  return source.replace(/\b\w/g, (character) => character.toLocaleUpperCase());
}

function moduleId(candidate, index) {
  const explicit = text(candidate.id);
  return explicit || `${slug(text(candidate.name, text(candidate.label, "module")))}-${index + 1}`;
}

function safeValue(value, depth = 0) {
  if (depth > MAX_SAFE_DEPTH) return "…";
  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") return value.length > 320 ? `${value.slice(0, 317)}…` : value;
  if (Array.isArray(value))
    return value.slice(0, MAX_SAFE_ITEMS).map((item) => safeValue(item, depth + 1));
  if (typeof value !== "object") return undefined;
  const output = {};
  let count = 0;
  for (const key in value) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    if (count >= MAX_SAFE_ITEMS) break;
    count += 1;
    const item = value[key];
    output[key] = SENSITIVE_KEY.test(key) ? "[redacted]" : safeValue(item, depth + 1);
  }
  return output;
}

function safeJson(value) {
  try {
    return JSON.stringify(safeValue(value), null, 2);
  } catch {
    return "This extension supplied data that cannot be displayed.";
  }
}

function moduleStatus(candidate) {
  const explicit = text(candidate.status).toLocaleLowerCase();
  if (!candidate.enabled || candidate.available === false || explicit === "unavailable")
    return "unavailable";
  if (STATUSES.has(explicit)) return explicit;
  return "available";
}

function moduleReason(candidate, status) {
  const explicit = text(candidate.reason);
  if (explicit) return explicit;
  if (candidate.enabled === false) return "This extension is disabled on the connected host.";
  if (candidate.available === false || status === "unavailable")
    return "This capability is unavailable on the connected host.";
  if (status === "degraded") return "Some capabilities are unavailable on the connected host.";
  return "";
}

function actionAvailable(action, module) {
  return module.enabled && module.available && action.available !== false;
}

function actionReason(action, module) {
  if (!module.enabled) return module.reason || "The extension is disabled on the connected host.";
  if (!module.available)
    return module.reason || "The extension is unavailable on the connected host.";
  return text(action.reason, "This action is unavailable on the connected host.");
}

function normalizeAction(candidate, index, module) {
  const action = record(candidate);
  const id = text(action.id, `action-${index + 1}`);
  const input = safeValue(action.input);
  return {
    id,
    label: text(action.label, humanize(id)),
    method: text(action.method).toLocaleUpperCase(),
    description: text(action.description, "No description supplied by this extension."),
    available: actionAvailable(action, module),
    reason: actionReason(action, module),
    ...(input === undefined ? {} : { input }),
  };
}

function normalizeView(candidate, index, module) {
  const view = record(candidate);
  const kind = text(view.kind, "inspector").toLocaleLowerCase();
  const id = text(view.id, `${module.id}-view-${index + 1}`);
  const data = safeValue(view.data);
  return {
    id,
    kind: VIEW_KINDS.has(kind) ? kind : "inspector",
    title: text(view.title, humanize(id)),
    description: text(view.description, "No description supplied by this extension."),
    enabled: module.enabled && view.enabled !== false,
    available: module.available && view.available !== false,
    reason: module.available
      ? text(
          view.reason,
          view.available === false ? "This view is unavailable on the connected host." : "",
        )
      : module.reason,
    data: record(data),
  };
}

function metadataItems(module, kind) {
  const candidates = boundedCollection(record(module.metadata)[kind], MAX_SAFE_ITEMS);
  const items = candidates.items.flatMap((candidate, index) => {
    const item = record(candidate);
    const name = text(item.name, text(item.label, text(item.title)));
    if (!name) return [];
    return [
      {
        id: `${module.id}-${kind}-${index + 1}`,
        name,
        description: text(item.description, "No description supplied by this extension."),
        source: text(item.source),
        kind,
      },
    ];
  });
  return withCollectionMeta(items, candidates.total, candidates.truncated);
}

function normalizeModule(candidate, index) {
  const source = record(candidate);
  const id = moduleId(source, index);
  const hasId = text(source.id) !== "";
  const status = hasId
    ? moduleStatus({
        available: source.available,
        enabled: source.enabled !== false,
        status: source.status,
      })
    : "unavailable";
  const module = {
    id,
    extensionId: id,
    extensionLabel: text(source.label, text(source.name, humanize(id))),
    title: text(source.label, text(source.name, humanize(id))),
    description: text(source.description, "No description supplied by this capability."),
    kind: MODULE_KINDS.has(text(source.kind).toLocaleLowerCase())
      ? text(source.kind).toLocaleLowerCase()
      : "extension",
    status,
    enabled: hasId && source.enabled !== false,
    available: hasId && source.available !== false && status !== "unavailable",
    reason: hasId
      ? moduleReason(source, status)
      : "The host returned a capability without an identifier.",
    features: boundedList(source.features, MAX_SAFE_ITEMS).filter(
      (item) => typeof item === "string",
    ),
    metadata: record(safeValue(source.metadata)),
  };
  const actionCandidates = boundedCollection(source.actions, MAX_SAFE_ITEMS);
  const actions = withCollectionMeta(
    actionCandidates.items.map((action, actionIndex) =>
      normalizeAction(action, actionIndex, module),
    ),
    actionCandidates.total,
    actionCandidates.truncated,
  );
  const declaredViews = Array.isArray(source.views) ? source.views : list(source.capabilities);
  const viewCandidates = boundedCollection(declaredViews, MAX_SAFE_ITEMS);
  const views = withCollectionMeta(
    viewCandidates.items.map((view, viewIndex) => normalizeView(view, viewIndex, module)),
    viewCandidates.total,
    viewCandidates.truncated,
  );
  const commands = metadataItems(module, "commands");
  const tools = metadataItems(module, "tools");
  const resources = withCollectionMeta(
    [...commands, ...tools],
    commands.total + tools.total,
    commands.truncated || tools.truncated,
  );
  return {
    id: module.id,
    extensionId: module.extensionId,
    extensionLabel: module.extensionLabel,
    title: module.title,
    description: module.description,
    kind: module.kind,
    status: module.status,
    enabled: module.enabled,
    available: module.available,
    reason: module.reason,
    features: module.features,
    metadata: module.metadata,
    actions,
    views,
    resources,
  };
}

export function normalizeExtensionModules(manifest) {
  const source = record(manifest);
  const declared = Array.isArray(source.modules) ? source.modules : list(source.extensions);
  const candidates = boundedCollection(declared, MAX_SAFE_MODULES);
  return withCollectionMeta(
    candidates.items.map((candidate, index) => normalizeModule(candidate, index)),
    candidates.total,
    candidates.truncated,
  );
}

export function orderExtensionModules(modules, preferences = {}) {
  const boundedModules = boundedList(modules, MAX_SAFE_MODULES);
  const pinned = new Set(boundedStrings(preferences.pinned));
  const order = boundedStrings(preferences.order);
  const position = new Map(order.map((id, index) => [id, index]));
  return boundedModules.toSorted((left, right) => {
    const pin = Number(pinned.has(right.id)) - Number(pinned.has(left.id));
    if (pin !== 0) return pin;
    const leftPosition = position.get(left.id) ?? Number.MAX_SAFE_INTEGER;
    const rightPosition = position.get(right.id) ?? Number.MAX_SAFE_INTEGER;
    return (
      leftPosition - rightPosition ||
      left.title.localeCompare(right.title) ||
      left.id.localeCompare(right.id)
    );
  });
}

function availableAction(action) {
  return action !== undefined && action.available === true;
}

export function extensionInvocation(module, action, input) {
  const targetModule = text(module?.extensionId, text(module?.id));
  const actionId = text(record(action).id, text(action));
  if (!targetModule || !actionId || !availableAction(action)) return undefined;
  return input === undefined
    ? { module: targetModule, action: actionId }
    : { module: targetModule, action: actionId, input };
}

function storageFor(candidate) {
  if (
    candidate &&
    typeof candidate.getItem === "function" &&
    typeof candidate.setItem === "function"
  ) {
    return candidate;
  }
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function readPreferences(storage, key) {
  try {
    const value = storage?.getItem(key);
    const parsed = value === null || value === undefined ? {} : JSON.parse(value);
    const preferences = record(parsed);
    return {
      collapsed: new Set(boundedStrings(preferences.collapsed)),
      pinned: new Set(boundedStrings(preferences.pinned)),
      order: boundedStrings(preferences.order),
    };
  } catch {
    return { collapsed: new Set(), pinned: new Set(), order: [] };
  }
}

function savePreferences(storage, key, preferences) {
  try {
    storage?.setItem(
      key,
      JSON.stringify({
        collapsed: boundedStrings(preferences.collapsed),
        pinned: boundedStrings(preferences.pinned),
        order: boundedStrings(preferences.order),
      }),
    );
  } catch {
    return false;
  }
  return true;
}

function node(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = String(value);
  return element;
}

function labelled(tag, className, label, value) {
  const element = node(tag, className, value);
  element.setAttribute("aria-label", label);
  return element;
}

function statusChip(status) {
  return node("span", `extension-status-chip extension-status-${status}`, humanize(status));
}

function safeDetails(value, label = "View supplied data") {
  const details = node("details", "extension-inspector");
  const summary = node("summary", "extension-inspector-summary", label);
  const pre = node("pre", "extension-inspector-value", safeJson(value));
  details.append(summary, pre);
  return details;
}

function actionFor(module, id) {
  return module.actions.find((action) => action.id === id);
}

function actionButton(action, label, dispatch, options = {}) {
  const button = node("button", options.className ?? "extension-action", label);
  button.type = "button";
  const available = options.available ?? availableAction(action);
  if (!available) {
    button.textContent = "Unavailable";
    button.disabled = true;
    button.title =
      options.reason ?? text(action?.reason, "This action is unavailable on the connected host.");
  } else {
    button.addEventListener("click", () => dispatch(action, options.input));
  }
  return button;
}

function dispatchInvocation(module, action, dispatch, input) {
  const invocation = extensionInvocation(module, action, input);
  if (invocation !== undefined) dispatch(invocation);
}

function actionInputFields(action) {
  const properties = record(record(action?.input).properties);
  return Object.entries(properties)
    .filter(([, value]) => record(value).type !== "object" && record(value).type !== "array")
    .slice(0, 4)
    .map(([name, value]) => ({
      name,
      label: humanize(name),
      sensitive: SENSITIVE_KEY.test(name),
      type: ["email", "number", "password", "text"].includes(text(record(value).type))
        ? text(record(value).type)
        : "text",
      maxLength: 512,
      required: name === "name" || record(value).required === true,
    }));
}

function formValues(form, fields) {
  const values = Object.fromEntries(new FormData(form).entries());
  return Object.fromEntries(
    fields.map((field) => {
      const value = values[field.name];
      return [field.name, typeof value === "string" ? value.slice(0, field.maxLength) : value];
    }),
  );
}

function renderActionControl(module, action, dispatch) {
  const fields = actionInputFields(action);
  if (fields.length === 0)
    return actionButton(action, "Run", (selected) =>
      dispatchInvocation(module, selected, dispatch),
    );
  const form = document.createElement("form");
  form.className = "extension-action-form";
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    dispatchInvocation(module, action, dispatch, formValues(form, fields));
  });
  for (const field of fields) {
    const label = document.createElement("label");
    label.className = "extension-action-field";
    label.textContent = field.label;
    const input = document.createElement("input");
    input.name = field.name;
    input.type = field.type;
    if (field.sensitive) input.type = "password";
    input.maxLength = field.maxLength;
    input.required = field.required;
    input.autocomplete = field.sensitive ? "new-password" : "off";
    input.spellcheck = false;
    label.append(input);
    form.append(label);
  }
  form.append(
    actionButton(action, "Run", (selected) => dispatchInvocation(module, selected, dispatch), {
      className: "extension-action primary",
    }),
  );
  return form;
}

function renderActionRow(module, action, dispatch) {
  const row = node("li", "extension-action-row");
  const copy = node("div", "extension-action-copy");
  const title = node("strong", "extension-action-title", action.label);
  const meta = node(
    "span",
    "extension-action-meta",
    [action.method, action.available ? "Ready" : "Unavailable"].filter(Boolean).join(" · "),
  );
  const description = node("span", "extension-action-description", action.description);
  copy.append(title, meta, description);
  row.append(copy, renderActionControl(module, action, dispatch));
  return row;
}

function renderResourceRow(module, resource, commandAction, dispatch) {
  const row = node("li", "extension-resource-row");
  const copy = node("div", "extension-resource-copy");
  copy.append(
    node("strong", "extension-resource-name", resource.name),
    node("span", "extension-resource-kind", resource.kind === "commands" ? "Command" : "Tool"),
    node("span", "extension-resource-description", resource.description),
  );
  if (resource.source) copy.append(node("span", "extension-item-source", resource.source));
  if (resource.kind === "commands") {
    const input = { name: resource.name, args: "" };
    row.append(
      copy,
      actionButton(commandAction, "Run", (action) =>
        dispatchInvocation(module, action, dispatch, input),
      ),
    );
  } else {
    row.append(copy, node("span", "extension-resource-state", "Listed"));
  }
  return row;
}

function renderViewRow(module, view) {
  const row = node("li", "extension-view-row");
  const copy = node("div", "extension-view-copy");
  copy.append(
    node("strong", "extension-view-title", view.title),
    node("span", "extension-view-description", view.description),
  );
  row.append(
    copy,
    statusChip(view.available ? (view.enabled ? "available" : "degraded") : "unavailable"),
  );
  return row;
}

function renderViewData(view) {
  const data = record(view.data);
  if (view.kind === "status" || view.kind === "stream") {
    return node(
      "p",
      "extension-status",
      text(data.message, text(data.text, "No status reported.")),
    );
  }
  if (view.kind === "progress") {
    const value = Math.max(0, Math.min(100, Number(data.value) || 0));
    const progress = document.createElement("progress");
    progress.className = "extension-progress";
    progress.max = 100;
    progress.value = value;
    progress.setAttribute("aria-label", text(data.label, `${view.title} progress`));
    const progressWrap = node("div", "extension-progress-wrap");
    progressWrap.append(
      progress,
      node("span", "extension-progress-label", `${Math.round(value)}%`),
    );
    return progressWrap;
  }
  if (view.kind === "detail" || view.kind === "inspector") return safeDetails(data.value ?? data);
  if (view.kind === "list") {
    const items = boundedList(data.items);
    if (items.length === 0)
      return node("p", "extension-empty", text(data.empty, "Nothing to show."));
    const listNode = node("ul", "extension-view-items");
    for (const item of items) {
      const row = record(item);
      const line = node(
        "li",
        "extension-view-item",
        text(row.label, text(row.title, "Untitled item")),
      );
      if (text(row.description))
        line.append(node("span", "extension-view-item-description", row.description));
      listNode.append(line);
    }
    return listNode;
  }
  return undefined;
}

function matchesText(values, query) {
  return values.filter(Boolean).join(" ").toLocaleLowerCase().includes(query);
}

function moduleMatchesQuery(module, query) {
  if (!query) return true;
  return matchesText(
    [
      module.title,
      module.description,
      module.extensionLabel,
      ...module.features,
      ...module.actions.flatMap((action) => [action.id, action.label, action.description]),
      ...module.resources.flatMap((resource) => [
        resource.name,
        resource.description,
        resource.source,
      ]),
      ...module.views.flatMap((view) => [view.id, view.title, view.description]),
    ],
    query,
  );
}

function moduleHeaderMatchesQuery(module, query) {
  if (!query) return true;
  return matchesText(
    [module.title, module.description, module.extensionLabel, ...module.features],
    query,
  );
}

function filterModule(module, query, filter) {
  const normalizedQuery = query.toLocaleLowerCase();
  if (filter === "available" && !module.available) return false;
  if (filter === "unavailable" && module.available) return false;
  return !normalizedQuery || moduleMatchesQuery(module, normalizedQuery);
}

function filterCollection(items, predicate) {
  const filtered = items.filter(predicate);
  return withCollectionMeta(filtered, items.total ?? filtered.length, items.truncated === true);
}

function sectionCount(items, visibleLimit) {
  const total = items.total ?? items.length;
  const shown = Math.min(items.length, visibleLimit);
  if (items.truncated === true) return `showing ${shown} loaded of ${total} reported`;
  if (total > visibleLimit) return `showing ${shown} of ${total}`;
  return String(total);
}

function moreMessage(items, visibleLimit, noun) {
  const total = items.total ?? items.length;
  if (items.truncated === true)
    return `Showing ${visibleLimit} loaded of ${total} reported ${noun}. Refine the search to inspect loaded items.`;
  return `Search to find the other ${total - visibleLimit} ${noun}.`;
}

function groupLabel(kind) {
  if (kind === "core") return "SyPi capabilities";
  if (kind === "extension") return "Optional extensions";
  return "Other capabilities";
}

function createGroup(kind, modules, renderModules) {
  const group = node("section", "extension-group");
  const heading = node("div", "extension-group-heading");
  heading.append(
    node("h3", "extension-group-title", groupLabel(kind)),
    node("span", "extension-group-count", String(modules.length)),
  );
  group.append(heading, ...modules.map(renderModules));
  return group;
}

function createModuleCard(module, preferences, dispatch, render, query) {
  const card = node("article", "extension-module");
  card.dataset.extensionId = module.extensionId;
  card.dataset.moduleId = module.id;
  card.dataset.status = module.status;
  if (!module.available) card.classList.add("is-unavailable");

  const heading = node("header", "extension-module-heading");
  const title = node("div", "extension-module-title");
  const meta = node("div", "extension-module-meta");
  meta.append(
    node("span", "extension-kind", module.kind === "core" ? "Core" : "Optional"),
    statusChip(module.status),
  );
  title.append(
    meta,
    node("h4", "", module.title),
    node("p", "extension-module-description", module.description),
  );
  if (module.reason) title.append(node("p", "extension-module-reason", module.reason));
  const controls = node("div", "extension-module-controls");
  const pin = labelled(
    "button",
    "extension-module-control",
    "Pin extension",
    preferences.pinned.has(module.id) ? "Pinned" : "Pin",
  );
  pin.type = "button";
  pin.setAttribute("aria-pressed", String(preferences.pinned.has(module.id)));
  pin.addEventListener("click", () => {
    if (preferences.pinned.has(module.id)) preferences.pinned.delete(module.id);
    else preferences.pinned.add(module.id);
    savePreferences(preferences.storage, preferences.storageKey, preferences);
    render();
  });
  const collapsed = !query && preferences.collapsed.has(module.id);
  const toggle = labelled(
    "button",
    "extension-module-control",
    collapsed ? "Show extension details" : "Hide extension details",
    collapsed ? "Show" : "Hide",
  );
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", String(!collapsed));
  toggle.addEventListener("click", () => {
    if (preferences.collapsed.has(module.id)) preferences.collapsed.delete(module.id);
    else preferences.collapsed.add(module.id);
    savePreferences(preferences.storage, preferences.storageKey, preferences);
    render();
  });
  controls.append(pin, toggle);
  heading.append(title, controls);
  card.append(heading);
  if (collapsed) return card;

  const body = node("div", "extension-module-body");
  const moduleMatch = moduleHeaderMatchesQuery(module, query);
  const resources = moduleMatch
    ? module.resources
    : filterCollection(module.resources, (resource) =>
        matchesText([resource.name, resource.description, resource.source], query),
      );
  const actions = moduleMatch
    ? module.actions
    : filterCollection(module.actions, (action) =>
        matchesText([action.id, action.label, action.description], query),
      );
  const views = moduleMatch
    ? module.views
    : filterCollection(module.views, (view) =>
        matchesText([view.id, view.title, view.description], query),
      );
  if (!module.available) {
    const unavailable = node("div", "extension-unavailable");
    unavailable.append(
      node("strong", "", "Unavailable"),
      node("span", "", module.reason || "This capability is unavailable on the connected host."),
    );
    body.append(unavailable);
  }

  const resourceSection = node("section", "extension-resource-section");
  const commandAction = actionFor(module, "command");
  if (resources.length > 0) {
    const resourceHeading = node("div", "extension-section-heading");
    resourceHeading.append(
      node("h5", "", "Commands and tools"),
      node("span", "extension-section-count", sectionCount(resources, MAX_VISIBLE_RESOURCES)),
    );
    resourceSection.append(resourceHeading);
    const resourceList = node("ul", "extension-resource-list");
    for (const resource of resources.slice(0, MAX_VISIBLE_RESOURCES))
      resourceList.append(renderResourceRow(module, resource, commandAction, dispatch));
    if (resources.length > MAX_VISIBLE_RESOURCES)
      resourceList.append(
        node("li", "extension-more", moreMessage(resources, MAX_VISIBLE_RESOURCES, "items")),
      );
    resourceSection.append(resourceList);
    body.append(resourceSection);
  }

  if (actions.length > 0) {
    const actionSection = node("section", "extension-action-section");
    const actionHeading = node("div", "extension-section-heading");
    actionHeading.append(
      node("h5", "", "Actions"),
      node("span", "extension-section-count", sectionCount(actions, MAX_VISIBLE_ACTIONS)),
    );
    actionSection.append(actionHeading);
    const actionList = node("ul", "extension-action-list");
    for (const action of actions.slice(0, MAX_VISIBLE_ACTIONS))
      actionList.append(renderActionRow(module, action, dispatch));
    if (actions.length > MAX_VISIBLE_ACTIONS)
      actionList.append(
        node("li", "extension-more", moreMessage(actions, MAX_VISIBLE_ACTIONS, "actions")),
      );
    actionSection.append(actionList);
    body.append(actionSection);
  }

  if (views.length > 0) {
    const viewDetails = node("details", "extension-capability-details");
    const summary = node(
      "summary",
      "extension-inspector-summary",
      `Capabilities (${sectionCount(views, MAX_VISIBLE_VIEWS)})`,
    );
    const viewList = node("ul", "extension-view-list");
    for (const view of views.slice(0, MAX_VISIBLE_VIEWS)) {
      const row = renderViewRow(module, view);
      const data = renderViewData(view);
      if (data !== undefined) row.append(data);
      viewList.append(row);
    }
    if (views.length > MAX_VISIBLE_VIEWS)
      viewList.append(
        node("li", "extension-more", moreMessage(views, MAX_VISIBLE_VIEWS, "capabilities")),
      );
    viewDetails.append(summary, viewList);
    body.append(viewDetails);
  }

  if (actions.length === 0 && resources.length === 0 && views.length === 0) {
    body.append(
      node("p", "extension-empty", "This extension did not report any actions or views."),
    );
  }
  card.append(body);
  return card;
}

export function createExtensionViews(options) {
  const mount = options?.mount;
  if (!(mount instanceof Element)) throw new TypeError("extension views require a mount element");
  const storage = storageFor(options?.storage);
  const storageKey = text(options?.storageKey, "sypi.remote.extension-views.v1");
  const preferences = readPreferences(storage, storageKey);
  preferences.storage = storage;
  preferences.storageKey = storageKey;
  const dispatch = typeof options?.onAction === "function" ? options.onAction : () => {};
  let modules = [];
  let query = "";
  let filter = "all";

  mount.classList.add("extension-views");

  function render() {
    mount.replaceChildren();
    const ordered = orderExtensionModules(modules, preferences);
    const visible = ordered.filter((module) => filterModule(module, query, filter));
    const header = node("header", "extension-views-header");
    const heading = node("div", "extension-views-title");
    heading.append(
      node("h3", "", "Extensions"),
      node(
        "p",
        "extension-views-summary",
        `${modules.filter((module) => module.available).length} available · ${
          modules.truncated === true
            ? `${modules.length} of ${modules.total} reported`
            : `${modules.length} reported`
        }`,
      ),
    );
    const search = document.createElement("input");
    search.className = "extension-search";
    search.type = "search";
    search.placeholder = "Search extensions and actions";
    search.setAttribute("aria-label", "Search extensions and actions");
    search.value = query;
    search.addEventListener("input", () => {
      query = search.value;
      render();
      const next = mount.querySelector(".extension-search");
      if (next instanceof HTMLInputElement) {
        next.focus();
        next.setSelectionRange(query.length, query.length);
      }
    });
    const filters = node("div", "extension-filters");
    for (const option of ["all", "available", "unavailable"]) {
      const button = node(
        "button",
        `extension-filter${filter === option ? " is-active" : ""}`,
        humanize(option),
      );
      button.type = "button";
      button.setAttribute("aria-pressed", String(filter === option));
      button.addEventListener("click", () => {
        filter = option;
        render();
      });
      filters.append(button);
    }
    heading.append(search, filters);
    header.append(heading);
    mount.append(header);

    if (modules.length === 0) {
      mount.append(
        node("p", "extension-empty", "No extension capabilities were reported by this host."),
      );
      return;
    }
    if (visible.length === 0) {
      mount.append(
        node(
          "p",
          "extension-empty",
          query ? "No capabilities match this search." : "No capabilities match this filter.",
        ),
      );
      return;
    }

    const groups = new Map();
    for (const module of visible) {
      const kind = MODULE_KINDS.has(module.kind) ? module.kind : "other";
      const group = groups.get(kind) ?? [];
      group.push(module);
      groups.set(kind, group);
    }
    for (const kind of ["extension", "core", "other"]) {
      const group = groups.get(kind);
      if (group?.length)
        mount.append(
          createGroup(kind, group, (module) =>
            createModuleCard(module, preferences, dispatch, render, query),
          ),
        );
    }
  }

  return {
    update(manifest) {
      modules = normalizeExtensionModules(manifest);
      const ids = new Set(modules.map((module) => module.id));
      preferences.order = [
        ...preferences.order.filter((id) => ids.has(id)),
        ...modules.map((module) => module.id).filter((id) => !preferences.order.includes(id)),
      ];
      preferences.pinned = new Set([...preferences.pinned].filter((id) => ids.has(id)));
      preferences.collapsed = new Set([...preferences.collapsed].filter((id) => ids.has(id)));
      render();
    },
    destroy() {
      mount.classList.remove("extension-views");
      mount.replaceChildren();
    },
  };
}
