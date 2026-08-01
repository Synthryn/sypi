const DETECTORS = [
  [
    "iso-date",
    "high",
    /\b\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b/g,
    "an ISO date changes at least daily",
  ],
  [
    "clock-time",
    "high",
    /\b\d{1,2}:[0-5]\d(?::[0-5]\d|\s?[AaPp][Mm]|\s?(?:UTC|GMT|Z|[ECMP][SD]T))\b/g,
    "a wall-clock time changes every request",
  ],
  [
    "unix-timestamp",
    "high",
    /\b1[6-9]\d{8}(?:\d{3})?\b/g,
    "a unix timestamp changes every request",
  ],
  [
    "uuid",
    "high",
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    "a UUID is a per-session/request id",
  ],
  [
    "mode",
    "high",
    /\bmode\s*[:=]\s*["']?(?:tui|json|headless|interactive|rpc|print|stream|plan|acceptedits|bypasspermissions|default|dontask|auto)\b/gi,
    "a run mode or permission flag flips between runs",
  ],
  [
    "mode",
    "high",
    /\bthinking[ _-]?(?:level|budget|effort)\s*[:=]/gi,
    "a thinking level flips between runs",
  ],
  [
    "email",
    "advisory",
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    "an email address fragments cache across users",
  ],
  [
    "identity",
    "advisory",
    /(?:\/Users\/|\/home\/)[A-Za-z0-9._-]+/g,
    "an absolute home path embeds a per-machine username",
  ],
  [
    "identity",
    "advisory",
    /\b(?:username|user['’]s\s+(?:name|email|login))\b/gi,
    "a username token is per-user identity",
  ],
  ["hex-token", "advisory", /\b[0-9a-f]{32,}\b/gi, "a long hex token may be a session id"],
];
const SEVERITY_RANK = { high: 0, medium: 1, advisory: 2 };

export function scanText(text) {
  const hits = [];
  for (const [kind, severity, pattern, why] of DETECTORS) {
    pattern.lastIndex = 0;
    let count = 0;
    let match = pattern.exec(text);
    while (match !== null && count < 25) {
      const snippet = match[0];
      hits.push({
        kind,
        severity,
        snippet: snippet.length > 80 ? `${snippet.slice(0, 80)}…` : snippet,
        index: match.index,
        why,
      });
      count += 1;
      if (snippet.length === 0) pattern.lastIndex += 1;
      match = pattern.exec(text);
    }
  }
  return hits;
}

export function isCanonicalOrder(names) {
  const sorted = [...names].toSorted((left, right) => left.localeCompare(right));
  return names.every((name, index) => name === sorted[index]);
}

export function canonicalizeJson(value) {
  if (Array.isArray(value)) return value.map(canonicalizeJson);
  if (typeof value === "object" && value !== null) {
    const output = {};
    for (const key of Object.keys(value).toSorted((left, right) => left.localeCompare(right)))
      output[key] = canonicalizeJson(value[key]);
    return output;
  }
  return value;
}

export function isCanonicalJson(value) {
  try {
    return JSON.stringify(value) === JSON.stringify(canonicalizeJson(value));
  } catch {
    return true;
  }
}

function describeRegion(region) {
  if (region.kind === "system") return "the system prompt";
  if (region.kind === "tools") return "the tool list";
  if (region.kind === "tool") return `the "${region.label}" tool definition`;
  return `prefix message ${region.label}`;
}

function recommendation(kind, region) {
  if (kind === "tool-order")
    return "Emit tools in stable canonical order so the serialized tool block is byte-identical across runs.";
  if (kind === "json-key-order")
    return "Serialize this schema with sorted key order so insertion-order changes cannot void the cached prefix.";
  return `Move this out of ${describeRegion(region)} into the live turn tail, where re-sending it costs nothing.`;
}

function textFindings(text, region) {
  return scanText(text).map((hit) => ({
    ...hit,
    region,
    recommendation: recommendation(hit.kind, region),
  }));
}

export function auditPrefix(input) {
  const findings = [];
  findings.push(...textFindings(input.systemPrompt, { kind: "system", label: "system prompt" }));
  const names = input.tools.map((tool) => tool.name);
  if (names.length > 1 && !isCanonicalOrder(names)) {
    const region = { kind: "tools", label: "tool list" };
    findings.push({
      kind: "tool-order",
      severity: "advisory",
      region,
      snippet: `${names.length} tools not in canonical order`,
      recommendation: recommendation("tool-order", region),
    });
  }
  for (const tool of input.tools) {
    const region = { kind: "tool", label: tool.name };
    findings.push(
      ...textFindings([tool.description, ...tool.guidelines].filter(Boolean).join("\n"), region),
    );
    if (
      typeof tool.parameters === "object" &&
      tool.parameters !== null &&
      Object.keys(tool.parameters).length > 1 &&
      !isCanonicalJson(tool.parameters)
    ) {
      findings.push({
        kind: "json-key-order",
        severity: "advisory",
        region,
        snippet: "parameters schema key order is not canonical",
        recommendation: recommendation("json-key-order", region),
      });
    }
  }
  input.prefixMessages.forEach((message, index) =>
    findings.push(
      ...textFindings(message.text, { kind: "message", label: `#${index} ${message.role}` }),
    ),
  );
  findings.sort((left, right) => SEVERITY_RANK[left.severity] - SEVERITY_RANK[right.severity]);
  return {
    findings,
    scanned: {
      systemPromptChars: input.systemPrompt.length,
      toolCount: input.tools.length,
      prefixMessageCount: input.prefixMessages.length,
    },
  };
}

export function isClean(report) {
  return report.findings.length === 0;
}
export function hasHighPrefixVolatility(report) {
  return report.findings.some((finding) => finding.severity === "high");
}

export function renderReport(report) {
  const { systemPromptChars, toolCount, prefixMessageCount } = report.scanned;
  const scanned = `Scanned: system prompt (${systemPromptChars} chars), ${toolCount} tools, ${prefixMessageCount} prefix messages.`;
  if (isClean(report))
    return `## Cache prefix audit\n\n${scanned}\n\nClean - no volatile content in stable prefix. Cache breakpoints are byte-stable.`;
  const counts = { high: 0, medium: 0, advisory: 0 };
  for (const finding of report.findings) counts[finding.severity] += 1;
  const lines = [
    "## Cache prefix audit",
    "",
    scanned,
    `Found ${counts.high} high, ${counts.medium} medium, ${counts.advisory} advisory risk(s) in stable prefix.`,
    "",
  ];
  for (const finding of report.findings.slice(0, 15)) {
    lines.push(
      `- [${finding.severity}] ${describeRegion(finding.region)} - ${finding.kind}: "${finding.snippet}"`,
    );
    lines.push(`  ${finding.recommendation}`);
  }
  if (report.findings.length > 15) lines.push(`- ...and ${report.findings.length - 15} more.`);
  return lines.join("\n");
}

export function passiveNotice(report) {
  const highs = report.findings.filter((finding) => finding.severity === "high");
  if (highs.length === 0) return undefined;
  const first = highs[0];
  return `cache-audit: ${highs.length} high-severity volatile item(s) in stable prefix are voiding prompt-cache breakpoints, e.g. ${describeRegion(first.region)} ("${first.snippet}"). Run /cacheaudit for full report.`;
}

export function readCacheauditConfig(ctx) {
  const raw = ctx.readScopedSettings("cacheaudit");
  const settings = typeof raw === "object" && raw !== null ? raw : {};
  return { auto: settings.auto === true };
}

function messageText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) =>
      typeof part === "object" && part !== null && typeof part.text === "string" ? part.text : "",
    )
    .join("\n");
}

function adaptMessages(raw) {
  return raw.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    return [
      {
        role: typeof entry.role === "string" ? entry.role : "message",
        text: messageText(entry.content),
      },
    ];
  });
}

function adaptTools(raw) {
  return raw.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null || typeof entry.name !== "string") return [];
    return [
      {
        name: entry.name,
        description: typeof entry.description === "string" ? entry.description : "",
        guidelines: Array.isArray(entry.promptGuidelines)
          ? entry.promptGuidelines.filter((item) => typeof item === "string")
          : [],
        parameters: entry.parameters,
      },
    ];
  });
}

export function createCacheauditExtension(pi, options = {}) {
  let prefixMessages = [];
  let passiveDone = false;
  const readConfig = options.readConfig ?? readCacheauditConfig;
  pi.on("context", (event, ctx) => {
    const messages = adaptMessages(event.messages);
    prefixMessages = messages.length > 0 ? messages.slice(0, -1) : [];
    if (!passiveDone && readConfig(ctx).auto) {
      passiveDone = true;
      const report = auditPrefix({
        systemPrompt: ctx.getSystemPrompt(),
        tools: adaptTools(pi.getAllTools()),
        prefixMessages: [],
      });
      const notice = passiveNotice(report);
      if (notice !== undefined) ctx.ui.notify(notice, "warning");
    }
  });
  pi.registerCommand("cacheaudit", {
    description: "Audit prompt-cache stable prefix for volatile content",
    handler: (_args, ctx) => {
      ctx.ui.notify(
        renderReport(
          auditPrefix({
            systemPrompt: ctx.getSystemPrompt(),
            tools: adaptTools(pi.getAllTools()),
            prefixMessages,
          }),
        ),
        "info",
      );
    },
  });
}

export default function cacheaudit(pi) {
  createCacheauditExtension(pi);
}
