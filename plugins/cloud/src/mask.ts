import { Redactor } from "@synthryn/sypi/sdk/redaction";

const MASK = "[masked]";
const redactor = new Redactor({ mask: MASK });
/** Logged text has no keys to go by: the patterns of secrets the redaction code knows. */
export const maskText = (text: string): string => redactor.forExport(text);
const WEB_ADDRESS = /^https?:\/\//iu;
/** A push or webhook address signs in with its user part or its query: both are hidden. */
const maskAddress = (address: string): string =>
  address
    .replace(/^(https?:\/\/)[^/?#\s]*@/iu, `$1${MASK}@`)
    .replace(/([?&#][^=&#\s]*=)[^&#\s]+/gu, `$1${MASK}`);
const UNREADABLE_TEMPLATE =
  "[withheld: a YAML template cannot be masked by key. Ask what it declares with aws cloudformation get-template-summary or list-stack-resources.]";

const UNREADABLE_BUILDSPEC =
  "[withheld: a YAML build specification cannot be masked by key. Read it in the project's sources.]";

/** Keys, letters only and lower case, whose whole value is environment variables or a secret. */
const HIDDEN =
  /^(env|envvars|(runtime|build)?environmentvariables|(stage)?variables|environmentsecrets|defaultarguments|appsettings|userdata|apikey|customergatewayconfiguration)$|(password|clientsecret|secretaccesskey|sessiontoken|privatekey|clientkey|presharedkey|authkey|connectionstring)$/u;

/** One variable as a Hadoop or Spark property: `spark.executorEnv.NAME`, `spark-env:NAME`. */
const VARIABLE_PROPERTY = /Env\.|-env:/u;
/** The Elastic MapReduce settings groups that hold a program's environment variables. */
const VARIABLE_GROUP = /^export$|-env$/u;

type Raw = Record<string, unknown>;
const isObject = (value: unknown): value is Raw =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Every value under `value`, keeping names: maps keep their keys, `{name, value}` lists their names. */
function hide(value: unknown): unknown {
  if (typeof value === "string") return value === "" ? value : MASK;
  if (typeof value === "number") return MASK;
  if (Array.isArray(value)) return value.map(hideEntry);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, hide(item)]));
}

/** One entry of a list of variables: `{name, value}` (ECS, Cloud Run) or `{key, value}` (metadata). */
function hideEntry(entry: unknown): unknown {
  if (!isObject(entry)) return hide(entry);
  return Object.fromEntries(
    Object.entries(entry).map(([key, item]) => [
      key,
      key.toLowerCase() === "value" ? hide(item) : item,
    ]),
  );
}

/** JSON some answers carry inside a string (CloudTrail events, state machine definitions). */
function embedded(text: string): string {
  if (WEB_ADDRESS.test(text)) return maskAddress(text);
  if (!/^\s*[[{]/u.test(text)) return text;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return text;
  }
  const clean = maskJson(json);
  return clean === json ? text : JSON.stringify(clean);
}

function maskEntry(key: string, value: unknown): unknown {
  const name = key.toLowerCase().replaceAll(/[^a-z]/gu, "");
  if (HIDDEN.test(name) || VARIABLE_PROPERTY.test(key)) return hide(value);
  // A template as JSON is an object; as a string it is YAML, or JSON read below.
  if (name === "templatebody" && typeof value === "string" && !/^\s*\{/u.test(value))
    return UNREADABLE_TEMPLATE;
  // On one line it is the name of a file; JSON is read below.
  if (name === "buildspec" && typeof value === "string" && /^\s*[^\s{].*\n/u.test(value))
    return UNREADABLE_BUILDSPEC;
  // `environment` is a list or map of variables in some services, a label or a settings object in others.
  if (
    name === "environment" &&
    (Array.isArray(value) ||
      (isObject(value) && Object.values(value).every((item) => typeof item === "string")))
  )
    return hide(value);
  if (
    (name === "metadata" || name === "commoninstancemetadata") &&
    isObject(value) &&
    Array.isArray(value["items"])
  )
    return { ...value, items: value["items"].map(hideEntry) };
  return maskJson(value);
}

/**
 * A client's JSON answer with the values of environment variables, start-up metadata and keys hidden,
 * whatever operation it came from. Returns the value itself when there was nothing to hide.
 */
export function maskJson(value: unknown): unknown {
  if (typeof value === "string") return embedded(value);
  if (Array.isArray(value)) {
    const items = value.map(maskJson);
    return items.every((item, index) => item === value[index]) ? value : items;
  }
  if (!isObject(value)) return value;
  // Elastic Beanstalk lists variables as options of this namespace.
  const namespace = value["Namespace"];
  const option = typeof namespace === "string" && namespace.endsWith(":environment");
  const group = value["Classification"] ?? value["classification"];
  const variables = typeof group === "string" && VARIABLE_GROUP.test(group);
  let changed = false;
  const entries = Object.entries(value).map(([key, item]) => {
    const listed = (option && key === "Value") || (variables && /^properties$/iu.test(key));
    const clean = listed ? hide(item) : maskEntry(key, item);
    // `hide` builds anew even where there was nothing to hide.
    const same = clean === item || JSON.stringify(clean) === JSON.stringify(item);
    changed ||= !same;
    return [key, same ? item : clean] as const;
  });
  return changed ? Object.fromEntries(entries) : value;
}
