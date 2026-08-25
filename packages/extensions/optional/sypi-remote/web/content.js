const MAX_DOCUMENT_BYTES = 1_000_000;
const CHUNK_SIZE = 180;

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export function safeUrl(value, image = false) {
  const input = String(value).trim();
  if (input === "" || input.startsWith("#")) return input;
  try {
    const url = new URL(input, globalThis.document?.baseURI ?? "https://sypi.invalid/");
    if (["http:", "https:"].includes(url.protocol)) return url.href;
    if (!image && url.protocol === "mailto:") return url.href;
  } catch {
    if (/^(?:\.\.?\/|\/)(?!\/)/.test(input)) return input;
  }
  return undefined;
}

export function boundedText(value) {
  const source = String(value ?? "");
  if (new TextEncoder().encode(source).byteLength <= MAX_DOCUMENT_BYTES) return source;
  let end = Math.floor(
    source.length * (MAX_DOCUMENT_BYTES / new TextEncoder().encode(source).byteLength),
  );
  while (new TextEncoder().encode(source.slice(0, end)).byteLength > MAX_DOCUMENT_BYTES) end -= 1;
  return `${source.slice(0, end)}\n\n[document truncated at 1 MB]`;
}

function contentRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}

function contentSource(value) {
  if (typeof value === "string") return value;
  const record = contentRecord(value);
  if (!record) return "";
  if (typeof record.content === "string") return record.content;
  if (typeof record.source === "string") return record.source;
  if (typeof record.text === "string") return record.text;
  return "";
}

export function viewerKeyAction(key, modifiers, findFocused) {
  if (modifiers && key.toLowerCase() === "f") return "find";
  if (key === "Escape" && findFocused) return "clear-find";
  return undefined;
}

function slug(value, seen) {
  const base =
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "section";
  const next = (seen.get(base) ?? 0) + 1;
  seen.set(base, next);
  return next === 1 ? base : `${base}-${next}`;
}

function inline(value) {
  const text = escapeHtml(value);
  return text
    .replace(
      /!\[([^\]]*)\]\(([^\s)]+)(?:\s+&quot;([^&]*)&quot;)?\)/g,
      (_all, alt, source, title) => {
        const url = safeUrl(source, true);
        return url
          ? `<img src="${escapeHtml(url)}" alt="${alt}"${title ? ` title="${title}"` : ""} loading="lazy" />`
          : escapeHtml(_all);
      },
    )
    .replace(/\[([^\]]+)\]\(([^\s)]+)\)/g, (_all, label, source) => {
      const url = safeUrl(source);
      return url
        ? `<a href="${escapeHtml(url)}"${url.startsWith("http") ? ' target="_blank" rel="noreferrer"' : ""}>${label}</a>`
        : escapeHtml(_all);
    })
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>")
    .replace(/\[\^([^\]]+)\]/g, '<sup class="content-citation">$1</sup>');
}

function tableRow(line) {
  return line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());
}

export function renderMarkdown(value) {
  const source = boundedText(value).replaceAll("\r\n", "\n");
  const lines = source.split("\n");
  const output = [];
  const outline = [];
  const seen = new Map();
  let inCode = false;
  let code = [];
  let list;
  const closeList = () => {
    if (list) output.push(`</${list}>`);
    list = undefined;
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.startsWith("```")) {
      closeList();
      if (inCode)
        output.push(
          `<section class="content-code" data-content-language="${escapeHtml(code.language || "")}"><div><span>${escapeHtml(code.language || "code")}</span><button type="button" data-content-copy>Copy</button><button type="button" data-content-wrap>Wrap</button></div><pre><code>${escapeHtml(code.join("\n"))}</code></pre></section>`,
        );
      inCode = !inCode;
      code = [];
      code.language = line.slice(3).trim();
      continue;
    }
    if (inCode) {
      code.push(line);
      continue;
    }
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      closeList();
      const level = heading[1].length;
      const title = heading[2];
      const id = slug(title, seen);
      outline.push({ id, level, title });
      output.push(
        `<h${level} id="${id}" tabindex="-1"><a href="#${id}" aria-label="Link to ${escapeHtml(title)}">${inline(title)}</a></h${level}>`,
      );
      continue;
    }
    if (/^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(lines[index + 1] ?? "")) {
      closeList();
      const headers = tableRow(line);
      const rows = [];
      index += 1;
      while ((lines[index + 1] ?? "").includes("|")) rows.push(tableRow(lines[(index += 1)]));
      output.push(
        `<div class="content-table-scroll"><table><thead><tr>${headers.map((cell) => `<th>${inline(cell)}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${headers.map((_cell, column) => `<td>${inline(row[column] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`,
      );
      continue;
    }
    const task = /^\s*[-*]\s+\[([ xX])\]\s+(.+)$/.exec(line);
    const bullet = /^\s*[-*]\s+(.+)$/.exec(line);
    const ordered = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    if (task || bullet || ordered) {
      const kind = ordered ? "ol" : "ul";
      if (kind !== list) {
        closeList();
        list = kind;
        output.push(`<${kind}${task ? ' class="content-task-list"' : ""}>`);
      }
      output.push(
        task
          ? `<li><input type="checkbox" disabled${task[1].toLowerCase() === "x" ? " checked" : ""} /> ${inline(task[2])}</li>`
          : `<li>${inline((bullet ?? ordered)[1])}</li>`,
      );
      continue;
    }
    closeList();
    if (line.trim() === "") continue;
    if (line.startsWith("> ")) output.push(`<blockquote>${inline(line.slice(2))}</blockquote>`);
    else output.push(`<p>${inline(line)}</p>`);
  }
  closeList();
  if (inCode)
    output.push(
      `<section class="content-code"><pre><code>${escapeHtml(code.join("\n"))}</code></pre></section>`,
    );
  return { html: output.join("\n"), outline };
}

function stateMarkup(kind, message) {
  return `<section class="content-state" role="${kind === "error" ? "alert" : "status"}"><h2>${kind}</h2><p>${escapeHtml(message)}</p></section>`;
}

export function mountContentViewer(target, options = {}) {
  if (!(target instanceof HTMLElement))
    throw new TypeError("content viewer needs an element target");
  const root = document.createElement("section");
  root.className = "content-viewer";
  const projectName = escapeHtml(options.projectName ?? "Project");
  const title = escapeHtml(options.title ?? "Output");
  root.innerHTML = `<header class="content-tools"><nav class="content-breadcrumb" aria-label="Project output"><span>${projectName}</span><span aria-hidden="true">/</span><strong>${title}</strong></nav><label>Find <input type="search" data-content-find placeholder="Find in document" /></label><div class="content-view-toggle" role="group" aria-label="Output view"><button type="button" data-content-mode aria-pressed="true">Rendered</button></div><button type="button" data-content-density>Compact</button><button type="button" data-content-width>Wide</button><button type="button" data-content-export>Export</button><button type="button" data-content-copy-all>Copy</button></header><div class="content-layout"><nav class="content-outline" aria-label="Document outline"></nav><article class="content-body" tabindex="0"></article></div>`;
  target.replaceChildren(root);
  const body = root.querySelector(".content-body");
  const outline = root.querySelector(".content-outline");
  const find = root.querySelector("[data-content-find]");
  let source = "";
  let rendered = true;
  let compact = false;
  let wide = false;
  let renderRevision = 0;
  const insertRendered = (html) => {
    const blocks = html.split("\n");
    if (blocks.length <= CHUNK_SIZE) {
      body.innerHTML = html;
      return;
    }
    const revision = renderRevision;
    let cursor = 0;
    body.replaceChildren();
    const append = () => {
      if (revision !== renderRevision) return;
      body.insertAdjacentHTML("beforeend", blocks.slice(cursor, cursor + CHUNK_SIZE).join("\n"));
      cursor += CHUNK_SIZE;
      if (cursor < blocks.length) requestAnimationFrame(append);
      else restoreAnchor();
    };
    append();
  };
  const setText = (value, kind) => {
    renderRevision += 1;
    const record = contentRecord(value);
    source = boundedText(contentSource(value));
    const unavailable =
      record?.state === "unavailable" ||
      record?.available === false ||
      record?.status === "unavailable";
    root.dataset.state = kind ?? (unavailable ? "unavailable" : "ready");
    if (root.dataset.state === "unavailable") {
      body.innerHTML = stateMarkup(
        "unavailable",
        record?.reason || "The host did not expose project output for this workspace.",
      );
      outline.replaceChildren();
      return;
    }
    if (source.includes("\0")) {
      body.innerHTML = stateMarkup(
        "binary",
        "This artifact is binary and cannot be displayed safely.",
      );
      outline.replaceChildren();
      return;
    }
    const result = renderMarkdown(source);
    if (rendered) insertRendered(result.html);
    else body.innerHTML = `<pre class="content-raw"></pre>`;
    if (!rendered) body.querySelector("pre").textContent = source;
    if (rendered && typeof options.renderInlineDiff === "function") {
      body.querySelectorAll('[data-content-language="diff"]').forEach((section) => {
        const replacement = options.renderInlineDiff(
          section.querySelector("code")?.textContent ?? "",
        );
        if (replacement instanceof Node) section.replaceWith(replacement);
      });
    }
    outline.innerHTML = result.outline
      .map(
        (item) =>
          `<a href="#${item.id}" data-outline-level="${item.level}">${escapeHtml(item.title)}</a>`,
      )
      .join("");
    restoreAnchor();
  };
  const restoreAnchor = () => {
    const id = decodeURIComponent(location.hash.slice(1));
    if (id)
      root.querySelectorAll("[id]").forEach((node) => {
        if (node.id === id) node.scrollIntoView({ block: "start" });
      });
  };
  root.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest("button");
    if (!button) return;
    if (button.hasAttribute("data-content-copy"))
      void navigator.clipboard?.writeText(
        button.closest(".content-code")?.querySelector("code")?.textContent ?? "",
      );
    if (button.hasAttribute("data-content-wrap"))
      button.closest(".content-code")?.classList.toggle("is-wrapped");
    if (button.hasAttribute("data-content-mode")) {
      rendered = !rendered;
      button.textContent = rendered ? "Source" : "Rendered";
      button.setAttribute("aria-pressed", String(rendered));
      setText(source);
    }
    if (button.hasAttribute("data-content-density")) {
      compact = !compact;
      root.classList.toggle("is-compact", compact);
      button.textContent = compact ? "Comfortable" : "Compact";
    }
    if (button.hasAttribute("data-content-width")) {
      wide = !wide;
      root.classList.toggle("is-wide", wide);
      button.textContent = wide ? "Reading width" : "Wide";
    }
    if (button.hasAttribute("data-content-copy-all")) void navigator.clipboard?.writeText(source);
    if (button.hasAttribute("data-content-export"))
      options.onExport?.(source, options.title ?? "artifact.md");
  });
  find.addEventListener("input", () => {
    const query = find.value.trim().toLowerCase();
    body
      .querySelectorAll("p, li, blockquote, td, th, h1, h2, h3, h4, h5, h6")
      .forEach((node) =>
        node.classList.toggle(
          "content-match",
          query !== "" && node.textContent.toLowerCase().includes(query),
        ),
      );
  });
  root.addEventListener("keydown", (event) => {
    const action = viewerKeyAction(
      event.key,
      event.metaKey || event.ctrlKey,
      document.activeElement === find,
    );
    if (action === "find") {
      event.preventDefault();
      find.focus();
    }
    if (action === "clear-find") {
      find.value = "";
      find.dispatchEvent(new Event("input"));
      body.focus();
    }
  });
  const api = {
    element: root,
    setContent(value) {
      setText(value);
    },
    setLoading(message = "Loading artifact") {
      root.dataset.state = "loading";
      body.innerHTML = stateMarkup("loading", message);
    },
    setError(message = "Unable to display artifact") {
      root.dataset.state = "error";
      body.innerHTML = stateMarkup("error", message);
    },
    destroy() {
      root.remove();
    },
  };
  if (options.content !== undefined) api.setContent(options.content);
  else api.setLoading();
  return api;
}

globalThis.SyPiContentViewer = { mount: mountContentViewer, renderMarkdown, safeUrl };
