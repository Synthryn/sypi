// `metric` is the key a scenario reports; every limit is an upper bound.
export const BUDGETS = [
  {
    metric: "startScriptKb",
    label: "JavaScript read before the first frame",
    limit: 3300,
    unit: "KB",
  },
  { metric: "coldStartMs", label: "cold start to composer", limit: 600, unit: "ms" },
  { metric: "warmStartMs", label: "warm start to composer", limit: 250, unit: "ms" },
  { metric: "echoIdleP50Ms", label: "keypress echo, idle p50", limit: 16, unit: "ms" },
  { metric: "echoIdleP95Ms", label: "keypress echo, idle p95", limit: 33, unit: "ms" },
  {
    metric: "echoStreamP95Ms",
    label: "keypress echo, streaming 100 tok/s p95",
    limit: 50,
    unit: "ms",
  },
  {
    metric: "streamFramesPerSecond",
    label: "frames per second while streaming (<= 1 per 16.7 ms)",
    limit: 60,
    unit: "fps",
  },
  { metric: "openTenKMs", label: "open 10,000 messages to tail painted", limit: 1000, unit: "ms" },
  { metric: "scrollP95Ms", label: "scroll 10,000 messages, p95 frame", limit: 33, unit: "ms" },
  { metric: "idleCpuPercent", label: "idle CPU (client + runtime)", limit: 1, unit: "%" },
  { metric: "idleHeldMb", label: "memory held at idle (client + runtime)", limit: 240, unit: "MB" },
  { metric: "rss10kMb", label: "RSS with 10,000 messages", limit: 400, unit: "MB" },
  {
    metric: "paletteRank10kMs",
    label: "palette filter, 10,000 entries, p95",
    limit: 16,
    unit: "ms",
  },
  {
    metric: "paletteMessages10kMs",
    label: "palette message scope, 10,000 messages, p95",
    limit: 16,
    unit: "ms",
  },
  {
    metric: "hotReloadApplyMs",
    label: "config hot reload apply after detection",
    limit: 16.7,
    unit: "ms",
  },
];

/** Reported with the table but not budgeted: detection latency and the end-to-end repaint. */
export const INFO = [
  {
    metric: "hotReloadDetectMs",
    label: "config hot reload detection (file write to observer)",
    unit: "ms",
  },
  {
    metric: "hotReloadPaintMs",
    label: "config hot reload, file write to repaint (PTY)",
    unit: "ms",
  },
  { metric: "paletteOpenMs", label: "palette: key to settled frame", unit: "ms" },
  { metric: "escCloseMs", label: "Esc closes the palette: key to settled frame", unit: "ms" },
  { metric: "settingsOpenMs", label: "settings: key to settled frame", unit: "ms" },
  { metric: "settingsPageMs", label: "settings page switch: key to settled frame", unit: "ms" },
  { metric: "sessionsOpenMs", label: "sessions: key to settled frame", unit: "ms" },
  { metric: "modelOpenMs", label: "model picker: Enter to settled frame", unit: "ms" },
  { metric: "permissionAllowMs", label: "permission dialog: allow key to first frame", unit: "ms" },
  {
    metric: "typingBurstLastMs",
    label: "typing burst (30 keys, 10 ms apart): last key echo",
    unit: "ms",
  },
  { metric: "typingBurstTotalMs", label: "typing burst: first key to last echo", unit: "ms" },
  {
    metric: "echoToolStreamP95Ms",
    label: "keypress echo while a tool card streams, p95",
    unit: "ms",
  },
  { metric: "echoToolCardsP95Ms", label: "keypress echo with tool cards in view, p95", unit: "ms" },
];
