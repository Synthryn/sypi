export type LocalizationLayer = "semantic" | "cell-layout" | "encoder-session";

export const LOCALIZATION_LAYERS: readonly LocalizationLayer[] = Object.freeze([
  "semantic",
  "cell-layout",
  "encoder-session",
]);

export interface LocalizationCase {
  readonly id: string;
  readonly layer: LocalizationLayer;
  readonly field: string;
  readonly defect: string;
  readonly claim: string;
}

export interface LocalizationEvidence {
  readonly semantic: Readonly<Record<string, string>>;
  readonly "cell-layout": Readonly<Record<string, string>>;
  readonly "encoder-session": Readonly<Record<string, string>>;
}

export interface LocalizationObservation {
  readonly id: string;
  readonly intendedLayer: LocalizationLayer;
  readonly firstFailureLayer: LocalizationLayer | null;
  readonly changedLayers: readonly LocalizationLayer[];
  readonly unrelatedGoldenChurn: boolean;
  readonly pass: boolean;
}

export interface LocalizationRun {
  readonly fixtureValid: boolean;
  readonly fixtureErrors: readonly string[];
  readonly total: number;
  readonly passed: number;
  readonly threshold: number;
  readonly baseline: LocalizationEvidence;
  readonly observations: readonly LocalizationObservation[];
  readonly counts: Readonly<Record<LocalizationLayer, number>>;
  readonly pass: boolean;
}

const BASELINE_EVIDENCE: LocalizationEvidence = Object.freeze({
  semantic: Object.freeze({
    revision: "1",
    focusNode: "main",
    actionId: "open-command-palette",
    selection: "none",
    errorCode: "none",
    cancellation: "none",
    generation: "1",
    portalOwner: "shell",
    accessibleText: "command palette",
    closeReason: "normal",
  }),
  "cell-layout": Object.freeze({
    viewportColumns: "80",
    viewportRows: "24",
    panelWidth: "60",
    panelHeight: "20",
    spanOwner: "main",
    clipRect: "0,0,80,24",
    styleId: "surface-1",
    hitOwner: "main",
    cursorIntent: "hidden",
    unicodeWidth: "1",
  }),
  "encoder-session": Object.freeze({
    route: "direct-pty",
    modeLease: "alternate-screen",
    transactionId: "1",
    writeOffset: "0",
    bytes: "frame-at-encoder-boundary",
    backpressure: "none",
    capability: "sgr",
    cleanup: "restored",
    boundary: "encoder-to-writer",
    writerOutcome: "accepted",
  }),
});

export function createLocalizationBaseline(): LocalizationEvidence {
  return cloneEvidence(BASELINE_EVIDENCE);
}

export function serializeLocalizationEvidence(evidence: LocalizationEvidence): string {
  return LOCALIZATION_LAYERS.map(
    (layer) => `${JSON.stringify(layer)}:${serializeRecord(evidence[layer])}`,
  ).join(",");
}

export function runLocalizationSuite(input: unknown): LocalizationRun {
  const parsed = parseCases(input);
  const baseline = createLocalizationBaseline();
  if (!parsed.ok) {
    return Object.freeze({
      fixtureValid: false,
      fixtureErrors: Object.freeze(parsed.errors),
      total: 0,
      passed: 0,
      threshold: 28,
      baseline,
      observations: Object.freeze([]),
      counts: Object.freeze({ semantic: 0, "cell-layout": 0, "encoder-session": 0 }),
      pass: false,
    });
  }

  const observations = parsed.cases.map((candidate) => observeCase(candidate, baseline));
  const passed = observations.filter((observation) => observation.pass).length;
  const counts = Object.freeze({
    semantic: countLayer(parsed.cases, "semantic"),
    "cell-layout": countLayer(parsed.cases, "cell-layout"),
    "encoder-session": countLayer(parsed.cases, "encoder-session"),
  });
  return Object.freeze({
    fixtureValid: true,
    fixtureErrors: Object.freeze([]),
    total: observations.length,
    passed,
    threshold: 28,
    baseline,
    observations: Object.freeze(observations),
    counts,
    pass: observations.length === 30 && passed >= 28,
  });
}

function observeCase(
  candidate: LocalizationCase,
  baseline: LocalizationEvidence,
): LocalizationObservation {
  const mutated = mutateEvidence(baseline, candidate);
  const changedLayers = LOCALIZATION_LAYERS.filter(
    (layer) => serializeRecord(baseline[layer]) !== serializeRecord(mutated[layer]),
  );
  const firstFailureLayer = changedLayers[0] ?? null;
  const unrelatedGoldenChurn = changedLayers.some((layer) => layer !== candidate.layer);
  return Object.freeze({
    id: candidate.id,
    intendedLayer: candidate.layer,
    firstFailureLayer,
    changedLayers: Object.freeze(changedLayers),
    unrelatedGoldenChurn,
    pass:
      firstFailureLayer === candidate.layer && changedLayers.length === 1 && !unrelatedGoldenChurn,
  });
}

function mutateEvidence(
  baseline: LocalizationEvidence,
  candidate: LocalizationCase,
): LocalizationEvidence {
  const layer = baseline[candidate.layer];
  if (!Object.prototype.hasOwnProperty.call(layer, candidate.field)) return baseline;
  const mutatedLayer = Object.freeze({
    ...layer,
    [candidate.field]: `${candidate.id}:${candidate.defect}`,
  });
  return Object.freeze({
    semantic: candidate.layer === "semantic" ? mutatedLayer : baseline.semantic,
    "cell-layout": candidate.layer === "cell-layout" ? mutatedLayer : baseline["cell-layout"],
    "encoder-session":
      candidate.layer === "encoder-session" ? mutatedLayer : baseline["encoder-session"],
  });
}

function cloneEvidence(evidence: LocalizationEvidence): LocalizationEvidence {
  return Object.freeze({
    semantic: Object.freeze({ ...evidence.semantic }),
    "cell-layout": Object.freeze({ ...evidence["cell-layout"] }),
    "encoder-session": Object.freeze({ ...evidence["encoder-session"] }),
  });
}

function serializeRecord(record: Readonly<Record<string, string>>): string {
  const keys = Object.keys(record);
  sortKeys(keys);
  return `{${keys.map((key) => `${JSON.stringify(key)}:${JSON.stringify(record[key])}`).join(",")}}`;
}

function sortKeys(keys: string[]): void {
  for (let index = 1; index < keys.length; index += 1) {
    const current = keys[index];
    let insertion = index - 1;
    while (insertion >= 0 && keys[insertion] > current) {
      keys[insertion + 1] = keys[insertion];
      insertion -= 1;
    }
    keys[insertion + 1] = current;
  }
}

function countLayer(cases: readonly LocalizationCase[], layer: LocalizationLayer): number {
  return cases.filter((candidate) => candidate.layer === layer).length;
}

function parseCases(
  input: unknown,
):
  | { readonly ok: true; readonly cases: readonly LocalizationCase[] }
  | { readonly ok: false; readonly errors: readonly string[] } {
  if (!Array.isArray(input)) return { ok: false, errors: ["fixture is not an array"] };
  const errors: string[] = [];
  const ids: string[] = [];
  const cases: LocalizationCase[] = [];
  input.forEach((value, index) => {
    if (!isRecord(value)) {
      errors.push(`case ${index} is not an object`);
      return;
    }
    const id = readString(value.id);
    const layer = readLayer(value.layer);
    const field = readString(value.field);
    const defect = readString(value.defect);
    const claim = readString(value.claim);
    if (id === null || layer === null || field === null || defect === null || claim === null) {
      errors.push(`case ${index} has an invalid field`);
      return;
    }
    if (ids.includes(id)) errors.push(`duplicate case id ${id}`);
    ids.push(id);
    cases.push(Object.freeze({ id, layer, field, defect, claim }));
  });
  if (cases.length !== 30) errors.push(`expected 30 cases, received ${cases.length}`);
  for (const layer of LOCALIZATION_LAYERS) {
    if (countLayer(cases, layer) !== 10) errors.push(`expected 10 ${layer} cases`);
  }
  return errors.length === 0
    ? { ok: true, cases: Object.freeze(cases) }
    : { ok: false, errors: Object.freeze(errors) };
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readLayer(value: unknown): LocalizationLayer | null {
  if (value === "semantic" || value === "cell-layout" || value === "encoder-session") {
    return value;
  }
  return null;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
