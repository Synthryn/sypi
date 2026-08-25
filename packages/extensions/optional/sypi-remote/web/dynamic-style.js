const STYLE_ATTRIBUTE = "data-sypi-style";
const PX_VALUE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?px$/u;
const TRANSLATE_Y_VALUE = /^translateY\(-?(?:0|[1-9]\d*)(?:\.\d+)?px\)$/u;

const PROPERTY_RULES = Object.freeze({
  "--keyboard-inset": PX_VALUE,
  "--visual-viewport-height": PX_VALUE,
  height: PX_VALUE,
  transform: TRANSLATE_Y_VALUE,
});

const sheetsByDocument = new WeakMap();
const rulesByDocument = new WeakMap();
let generatedKey = 0;

function sameOriginSheet(documentValue) {
  if (!documentValue || typeof documentValue !== "object") return undefined;
  const cached = sheetsByDocument.get(documentValue);
  if (cached) return cached;
  const sheets = documentValue.styleSheets;
  if (!sheets || typeof sheets.length !== "number") return undefined;
  for (let index = 0; index < sheets.length; index += 1) {
    const sheet = sheets[index];
    if (!sheet || typeof sheet.insertRule !== "function") continue;
    try {
      void sheet.cssRules;
      sheetsByDocument.set(documentValue, sheet);
      return sheet;
    } catch {
      continue;
    }
  }
  return undefined;
}

function documentRules(documentValue) {
  let rules = rulesByDocument.get(documentValue);
  if (!rules) {
    rules = new Map();
    rulesByDocument.set(documentValue, rules);
  }
  return rules;
}

function safeKey(value) {
  return typeof value === "string" && /^[a-z0-9_-]{1,80}$/u.test(value) ? value : undefined;
}

function keyFor(element, requestedKey) {
  const existing = safeKey(element.getAttribute?.(STYLE_ATTRIBUTE));
  if (existing) return existing;
  const requested = safeKey(requestedKey);
  const key = requested ?? `runtime-${(generatedKey += 1).toString(36)}`;
  element.setAttribute(STYLE_ATTRIBUTE, key);
  return key;
}

function ruleFor(documentValue, sheet, key) {
  const rules = documentRules(documentValue);
  const cached = rules.get(key);
  if (cached) return cached;
  const selector = `[${STYLE_ATTRIBUTE}="${key}"]`;
  try {
    sheet.insertRule(`${selector} {}`, sheet.cssRules.length);
    const candidate = sheet.cssRules[sheet.cssRules.length - 1];
    if (!candidate || typeof candidate !== "object" || !("style" in candidate)) return undefined;
    const rule = candidate;
    if (!rule.style || typeof rule.style.setProperty !== "function") return undefined;
    rules.set(key, rule);
    return rule;
  } catch {
    return undefined;
  }
}

function validValue(property, value) {
  if (value === undefined || value === "") return true;
  const pattern = PROPERTY_RULES[property];
  return typeof value === "string" && pattern !== undefined && pattern.test(value);
}

/**
 * Apply one bounded runtime declaration to an external same-origin stylesheet.
 * Inline style attributes remain disallowed by CSP; callers can only set the
 * fixed viewport/virtualization properties listed above.
 */
export function setExternalStyle(element, property, value, requestedKey) {
  if (!element || typeof element !== "object") return false;
  if (!Object.hasOwn(PROPERTY_RULES, property) || !validValue(property, value)) return false;
  const documentValue = element.ownerDocument ?? globalThis.document;
  const sheet = sameOriginSheet(documentValue);
  if (!sheet) return false;
  const key = keyFor(element, requestedKey);
  const rule = ruleFor(documentValue, sheet, key);
  if (!rule) return false;
  if (value === undefined || value === "") rule.style.removeProperty(property);
  else rule.style.setProperty(property, value);
  return true;
}
