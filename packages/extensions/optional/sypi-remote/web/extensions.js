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
]);

function record(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}

function text(value, fallback = "") {
  return typeof value === "string" && value.trim() !== "" ? value : fallback;
}

function list(value) {
  return Array.isArray(value) ? value : [];
}

function slug(value) {
  return text(value, "extension")
    .toLocaleLowerCase()
    .replaceAll(/[^a-z0-9_-]/g, "-");
}

function moduleId(extension, view, index) {
  return text(view.id, `${slug(extension.id)}-${view.kind}-${index}`);
}

function actionFor(extension, view) {
  const id = text(view.id);
  return list(extension.actions).find((candidate) => text(record(candidate).id) === id);
}

function metadataItems(metadata, id) {
  return list(record(metadata)[id]).flatMap((candidate) => {
    const item = record(candidate);
    const name = text(item.name, text(item.label));
    if (!name) return [];
    return [
      {
        label: name,
        description: text(item.description),
        source: text(item.source),
      },
    ];
  });
}

function viewData(extension, view) {
  const data = record(view.data);
  const id = text(view.id);
  if (id !== "commands" && id !== "tools") return data;
  const items = metadataItems(extension.metadata, id);
  return items.length === 0 ? data : { ...data, items };
}

function availableAction(action) {
  return action !== undefined && record(action).available !== false;
}

export function extensionInvocation(module, action, input) {
  const targetModule = text(module.extensionId);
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
      collapsed: new Set(list(preferences.collapsed).filter((item) => typeof item === "string")),
      pinned: new Set(list(preferences.pinned).filter((item) => typeof item === "string")),
      order: list(preferences.order).filter((item) => typeof item === "string"),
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
        collapsed: [...preferences.collapsed],
        pinned: [...preferences.pinned],
        order: preferences.order,
      }),
    );
  } catch {
    // Local preferences are optional: a full or unavailable store must not block the view.
  }
}

export function normalizeExtensionModules(manifest) {
  const source = record(manifest);
  const extensions = list(source.extensions ?? source.modules);
  return extensions
    .filter((candidate) => {
      const extension = record(candidate);
      return extension.enabled !== false && extension.available !== false;
    })
    .flatMap((candidate) => {
      const extension = record(candidate);
      const extensionId = text(extension.id, text(extension.name, "extension"));
      const label = text(extension.label, text(extension.name, extensionId));
      const declared = list(extension.capabilities ?? extension.views);
      const capabilities =
        declared.length === 0 ? [{ kind: "inspector", data: extension }] : declared;
      return capabilities
        .map((capability, index) => {
          const view = record(capability);
          if (view.enabled === false || view.available === false) return undefined;
          const kind = text(view.kind, "inspector").toLocaleLowerCase();
          const action = actionFor(extension, view);
          return {
            ...view,
            id: moduleId({ id: extensionId }, view, index),
            extensionId,
            extensionLabel: label,
            kind: VIEW_KINDS.has(kind) ? kind : "inspector",
            title: text(view.title, label),
            description: text(view.description),
            action,
            metadata: record(extension.metadata),
            data: viewData(extension, view),
          };
        })
        .filter((view) => view !== undefined);
    });
}

export function orderExtensionModules(modules, preferences) {
  const position = new Map(preferences.order.map((id, index) => [id, index]));
  return modules.toSorted((left, right) => {
    const pin = Number(preferences.pinned.has(right.id)) - Number(preferences.pinned.has(left.id));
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

function node(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = String(value);
  return element;
}

function detailsValue(value) {
  const details = node("details", "extension-inspector");
  const summary = node("summary", "extension-inspector-summary", "View data");
  const pre = node("pre", "extension-inspector-value");
  try {
    pre.textContent = JSON.stringify(value, null, 2);
  } catch {
    pre.textContent = "This extension supplied data that cannot be displayed.";
  }
  details.append(summary, pre);
  return details;
}

function actionButton(action, label, dispatch, className = "extension-action") {
  const button = node("button", className, label);
  button.type = "button";
  if (!availableAction(action)) {
    button.disabled = true;
    button.title = "This action is unavailable on the connected host";
  } else {
    button.addEventListener("click", () => dispatch(action));
  }
  return button;
}

function submitButton(action, label) {
  const button = node("button", "extension-action primary", label);
  button.type = "submit";
  if (!availableAction(action)) {
    button.disabled = true;
    button.title = "This action is unavailable on the connected host";
  }
  return button;
}

function dispatchAction(module, action, dispatch, input) {
  const invocation = extensionInvocation(module, action, input);
  if (invocation !== undefined) dispatch(invocation);
}

function renderBody(module, dispatch) {
  const body = node("div", "extension-module-body");
  const data = record(module.data);
  if (module.kind === "status") {
    body.append(
      node(
        "p",
        "extension-status",
        text(data.message, text(module.message, "No status reported.")),
      ),
    );
  } else if (module.kind === "list") {
    const items = list(data.items ?? module.items);
    if (items.length === 0)
      body.append(node("p", "extension-empty", text(data.empty, "Nothing to show.")));
    else {
      const rows = node("ul", "extension-list");
      for (const item of items) {
        const row = record(item);
        const line = node("li", "extension-list-row");
        line.append(node("strong", "", text(row.label, text(row.title, "Untitled item"))));
        if (text(row.description)) line.append(node("span", "", text(row.description)));
        if (text(row.source)) line.append(node("span", "extension-item-source", text(row.source)));
        if (row.action !== undefined)
          line.append(
            actionButton(row.action, text(row.actionLabel, "Open"), (action) =>
              dispatchAction(module, action, dispatch),
            ),
          );
        rows.append(line);
      }
      body.append(rows);
    }
  } else if (module.kind === "detail") {
    body.append(detailsValue(data.value ?? module.value ?? data));
  } else if (module.kind === "command") {
    const commandAction = record(module.action);
    const properties = record(record(commandAction.input).properties);
    if ("name" in properties && "args" in properties) {
      const form = document.createElement("form");
      form.className = "extension-form extension-command-form";
      for (const field of ["name", "args"]) {
        const label = document.createElement("label");
        label.textContent = field === "name" ? "Command" : "Arguments";
        const input = document.createElement("input");
        input.name = field;
        input.type = "text";
        input.required = field === "name";
        input.autocomplete = "off";
        input.spellcheck = false;
        label.append(input);
        form.append(label);
      }
      form.append(submitButton(module.action, text(module.actionLabel, "Run command")));
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        dispatchAction(
          module,
          module.action,
          dispatch,
          Object.fromEntries(new FormData(form).entries()),
        );
      });
      body.append(form);
    } else {
      body.append(
        actionButton(
          module.action,
          text(module.actionLabel, "Run command"),
          (action) => dispatchAction(module, action, dispatch),
          "extension-action primary",
        ),
      );
    }
  } else if (module.kind === "approval") {
    body.append(
      node("p", "extension-status", text(data.prompt, text(module.prompt, "Approval requested."))),
    );
    const choices = list(data.choices ?? module.choices);
    const actions = node("div", "extension-actions");
    for (const choice of choices) {
      const option = record(choice);
      actions.append(
        actionButton(option.action, text(option.label, "Respond"), (action) =>
          dispatchAction(module, action, dispatch),
        ),
      );
    }
    body.append(actions);
  } else if (module.kind === "progress") {
    const value = Math.max(0, Math.min(100, Number(data.value ?? module.value) || 0));
    const progress = document.createElement("progress");
    progress.className = "extension-progress";
    progress.max = 100;
    progress.value = value;
    progress.setAttribute("aria-label", text(data.label, `${module.title} progress`));
    body.append(
      progress,
      node("p", "extension-status", text(data.message, `${Math.round(value)}% complete`)),
    );
  } else if (module.kind === "artifact") {
    body.append(
      node("p", "extension-status", text(data.name, text(module.name, "Artifact ready."))),
    );
    body.append(
      actionButton(module.action, text(module.actionLabel, "Open artifact"), (action) =>
        dispatchAction(module, action, dispatch),
      ),
    );
  } else if (module.kind === "form") {
    const form = document.createElement("form");
    form.className = "extension-form";
    for (const field of list(data.fields ?? module.fields)) {
      const config = record(field);
      const label = document.createElement("label");
      label.textContent = text(config.label, text(config.name, "Field"));
      const input = document.createElement("input");
      input.name = text(config.name, "value");
      input.type = ["email", "number", "password", "text"].includes(text(config.type))
        ? config.type
        : "text";
      input.required = config.required === true;
      input.value = text(config.value);
      label.append(input);
      form.append(label);
    }
    form.append(submitButton(module.action, text(module.actionLabel, "Submit")));
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      dispatchAction(
        module,
        module.action,
        dispatch,
        Object.fromEntries(new FormData(form).entries()),
      );
    });
    body.append(form);
  } else if (module.kind === "stream") {
    body.append(
      node("pre", "extension-stream", text(data.text, text(module.text, "Waiting for updates…"))),
    );
  } else {
    body.append(detailsValue(module.data ?? module));
  }
  return body;
}

export function createExtensionViews(options) {
  const mount = options?.mount;
  if (!(mount instanceof Element)) throw new TypeError("extension views require a mount element");
  const storage = storageFor(options?.storage);
  const storageKey = text(options?.storageKey, "sypi.remote.extension-views.v1");
  const preferences = readPreferences(storage, storageKey);
  const dispatch = (action) => options?.onAction?.(action);
  let modules = [];

  function render() {
    mount.replaceChildren();
    const ordered = orderExtensionModules(modules, preferences);
    if (ordered.length === 0) {
      mount.append(
        node("p", "extension-empty", "No enabled extensions are available on this host."),
      );
      return;
    }
    for (const module of ordered) {
      const card = node("section", "extension-module");
      card.dataset.extensionId = module.extensionId;
      card.dataset.moduleId = module.id;
      const heading = node("div", "extension-module-heading");
      const title = node("div", "extension-module-title");
      title.append(
        node("p", "extension-module-source", module.extensionLabel),
        node("h3", "", module.title),
      );
      if (module.description)
        title.append(node("p", "extension-module-description", module.description));
      const controls = node("div", "extension-module-controls");
      const move = (direction, label) => {
        const button = actionButton(undefined, label, () => {});
        button.disabled = false;
        button.title = `Move module ${direction < 0 ? "earlier" : "later"}`;
        button.addEventListener("click", () => {
          const current = preferences.order.indexOf(module.id);
          const next = current + direction;
          if (current < 0 || next < 0 || next >= preferences.order.length) return;
          [preferences.order[current], preferences.order[next]] = [
            preferences.order[next],
            preferences.order[current],
          ];
          savePreferences(storage, storageKey, preferences);
          render();
        });
        return button;
      };
      const pin = actionButton(
        undefined,
        preferences.pinned.has(module.id) ? "Unpin" : "Pin",
        () => {},
      );
      pin.disabled = false;
      pin.title = preferences.pinned.has(module.id) ? "Unpin module" : "Pin module";
      pin.addEventListener("click", () => {
        if (preferences.pinned.has(module.id)) preferences.pinned.delete(module.id);
        else preferences.pinned.add(module.id);
        savePreferences(storage, storageKey, preferences);
        render();
      });
      const collapse = actionButton(
        undefined,
        preferences.collapsed.has(module.id) ? "Expand" : "Collapse",
        () => {},
      );
      collapse.disabled = false;
      collapse.setAttribute("aria-expanded", String(!preferences.collapsed.has(module.id)));
      collapse.addEventListener("click", () => {
        if (preferences.collapsed.has(module.id)) preferences.collapsed.delete(module.id);
        else preferences.collapsed.add(module.id);
        savePreferences(storage, storageKey, preferences);
        render();
      });
      controls.append(move(-1, "Earlier"), move(1, "Later"), pin, collapse);
      heading.append(title, controls);
      card.append(heading);
      if (!preferences.collapsed.has(module.id)) card.append(renderBody(module, dispatch));
      mount.append(card);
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
      render();
    },
    destroy() {
      mount.replaceChildren();
    },
  };
}
