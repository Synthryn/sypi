import { boolSetting, type ReadSetting } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Interface", group: "Saved requests" } as const;

const RECEIPTS_TEXT = textTable("receipts", UI, {
  title: ["Saved requests", "Title", "Heading of the saved request and receipt view."],
  scope: [
    "Provider-reported native-request and auxiliary usage · not whole-system spend",
    "Scope note",
    "Line that says what the receipts cover.",
  ],
  idle: [
    "Nothing read yet. Refresh to list the saved requests.",
    "Before the first read",
    "Shown until the saved requests are read; opening the view reads nothing.",
  ],
  loading: ["Reading saved requests", "Loading", "Shown while the runtime is asked."],
  unsupported: [
    "This runtime cannot list saved requests",
    "Unsupported",
    "Shown when the runtime offers no saved request catalogue.",
  ],
  unavailable: [
    "Saved requests could not be read; evidence unavailable.",
    "Unavailable",
    "Shown when listing saved requests failed.",
  ],
  noRequests: ["No saved request yet", "No requests", "Shown when the catalogue is empty."],
  requestLine: ["{n}. {id}  {state}", "Request line", "One saved request; {n}, {id} and {state}."],
  statePending: ["pending", "Pending state", "State of a request that has not ended."],
  stateUnknown: ["outcome unknown", "Unknown state", "State of a request with no known outcome."],
  stateCompleted: ["completed", "Completed state", "State of a completed request."],
  stateTerminal: ["ended", "Ended state", "State of a request that ended without completing."],
  more: [
    "{count} loaded; older requests are available",
    "More line",
    "Shown under the list while older requests can be read; {count}.",
  ],
  receiptHeading: ["Request {id}", "Receipt heading", "Heading of one request's receipts; {id}."],
  receiptStatus: [
    "Saved receipts: {status}. Counts are independent provider-reported fields, not additive billing totals.",
    "Receipt status",
    "Says how complete a request's receipts are; {status}.",
  ],
  receiptReading: ["Reading saved receipts", "Reading receipts", "Shown while receipts load."],
  receiptFailed: [
    "Saved receipts refresh failed; last known evidence is stale.",
    "Receipts failed",
    "Shown when reading receipts failed.",
  ],
  mismatch: [
    "Saved receipt identity mismatch; evidence unavailable.",
    "Receipt mismatch",
    "Shown when the runtime answered for another request.",
  ],
  noCalls: ["No saved call loaded.", "No calls", "Shown when a request has no call receipts."],
  callHeading: [
    "Inspect call {n} of {total}: {effect}",
    "Call heading",
    "Heading of one call; {n}, {total} and {effect}.",
  ],
  reviewer: [
    "Auxiliary command reviewer; captured model: {model}; selected provider: {provider}",
    "Reviewer line",
    "Line over a command reviewer's call; {model} and {provider}.",
  ],
  callMeta: [
    "Provider: {provider}; request {request}; outcome: {outcome}; receipt: {status}; result sequence: {sequence}",
    "Call line",
    "What a call was; {provider}, {request}, {outcome}, {status}, {sequence}.",
  ],
  spend: [
    "Provider-reported API spend (USD): {value}",
    "Call spend",
    "Spend one call reported; {value}.",
  ],
  spendTotal: [
    "Saved request API spend (USD): {value}",
    "Request spend",
    "Spend of the whole request; {value}.",
  ],
  spendPartial: [
    "partial; missing receipt spend unknown",
    "Partial spend note",
    "Added to the request spend when some calls reported none.",
  ],
  spendEstimate: [
    "{value} (estimated from listed prices)",
    "Estimated spend",
    "How a spend worked out from listed prices is written; {value}.",
  ],
  spendIncludesEstimate: [
    "includes estimates from listed prices",
    "Estimated spend note",
    "Added to the request spend when some of it was estimated.",
  ],
  field: [
    "Provider-reported {label}: {value}",
    "Count line",
    "One count a provider reported; {label} and {value}.",
  ],
  unknown: ["unknown", "Unknown", "Written in place of a value nobody reported."],
  allowance: [
    "{account}Allowance observed {observed} (age {age} s){failed}: {windows}",
    "Allowance line",
    "The subscription allowance; {account}, {observed}, {age}, {failed}, {windows}.",
  ],
  allowanceAccount: [
    "account {account}, not this saved request · ",
    "Allowance account",
    "Prefix naming the account; {account}.",
  ],
  allowanceFailed: [
    " · stale; refresh failed",
    "Allowance stale note",
    "Added when the allowance could not be refreshed.",
  ],
  allowanceWindow: [
    "{name}: {used}; resets {resets}",
    "Allowance window",
    "One allowance window; {name}, {used} and {resets}.",
  ],
  allowanceUsed: ["{percent}% used", "Used share", "A window's used share; {percent}."],
  allowanceUnmeasured: [
    "utilization unavailable",
    "Unmeasured use",
    "Shown when a window reported no share.",
  ],
  allowancePassed: [
    "{name}: reset {resets} has passed; current usage unknown until a new observation",
    "Passed window",
    "A window whose reset has passed; {name} and {resets}.",
  ],
  allowanceNone: [
    "Subscription usage unavailable · no timestamped quota reported",
    "No allowance",
    "Shown when the runtime reports no allowance.",
  ],
  contributorsReading: [
    "Reading saved contributor structure",
    "Reading contributors",
    "Shown while contributors load.",
  ],
  contributorsNote: [
    "Inspect reads structure-only redacted contributors. Checksums are not content-integrity proof; no content or dollars.",
    "Contributors note",
    "What inspecting contributors shows.",
  ],
  contributorsUnsupported: [
    "Contributor inspection unavailable: unsupported runtime.",
    "Contributors unsupported",
    "Shown when the runtime cannot read contributors.",
  ],
  contributorsFailed: [
    "Saved contributors could not be read; evidence unavailable.",
    "Contributors failed",
    "Shown when reading contributors failed.",
  ],
  contributorsMismatch: [
    "Contributor identity mismatch; evidence unavailable.",
    "Contributors mismatch",
    "Shown when the runtime answered for another request.",
  ],
  contributorsStatus: [
    "Saved contributors: {status}.",
    "Contributors status",
    "Says whether contributors are known; {status}.",
  ],
  contributorsNone: [
    "No saved contributor requests.",
    "No contributor requests",
    "Shown when no request has contributors.",
  ],
  contributorRequest: [
    "Request {n} of {total}: {effect}; {status}. Contributor {at} of {count}.",
    "Contributor request line",
    "Which request and contributor is shown; {n}, {total}, {effect}, {status}, {at}, {count}.",
  ],
  contributorEmpty: [
    "No saved contributors for this request.",
    "No contributors",
    "Shown when one request recorded none.",
  ],
  contributorLine: [
    "{kind}; {format}; sourceId: {source}; checksum: {checksum}; content: redacted",
    "Contributor line",
    "One contributor; {kind}, {format}, {source} and {checksum}.",
  ],
  hintsList: [
    "{refresh} read  Enter open  {up}/{down} select  {more} older  Esc close",
    "List hints",
    "Key hints under the request list; {refresh}, {more} and the other names become the keys set for them.",
  ],
  hintsReceipt: [
    "{refresh} refresh  {inspect} inspect contributors  {previous}/{next} call  Esc back",
    "Receipt hints",
    "Key hints under a request's receipts.",
  ],
  hintsContributors: [
    "{previous}/{next} request  {up}/{down} contributor  {first}/{last} first/last  Esc back",
    "Contributor hints",
    "Key hints under the contributors.",
  ],
  keyRefresh: ["r", "Refresh key", "Reads the saved requests or the open request's receipts."],
  keyInspect: ["i", "Inspect key", "Reads the open request's contributors."],
  keyMore: ["m", "Older key", "Reads the next older page of saved requests."],
  keyPrevious: ["arrowleft", "Previous key", "Shows the previous call or contributor request."],
  keyNext: ["arrowright", "Next key", "Shows the next call or contributor request."],
  keyUp: ["arrowup", "Up key", "Selects the previous request or contributor."],
  keyDown: ["arrowdown", "Down key", "Selects the next request or contributor."],
  keyFirst: ["home", "First key", "Shows the first contributor."],
  keyLast: ["end", "Last key", "Shows the last contributor."],
  close: ["Close", "Close button", "Button that leaves the current level of the view."],
});

/** Labels of the counts a provider can report, by the field names the runtime uses. */
const FIELD_TEXT = textTable(
  "receiptFields",
  { group: "Receipt counts" },
  {
    inputTokens: ["Input tokens", "Input tokens", "Label of the input token count."],
    outputTokens: ["Output tokens", "Output tokens", "Label of the output token count."],
    totalTokens: ["Total tokens", "Total tokens", "Label of the total token count."],
    cachedInputTokens: ["Cached input tokens", "Cached input", "Label of cached input tokens."],
    reasoningOutputTokens: [
      "Reasoning output tokens",
      "Reasoning output",
      "Label of reasoning output tokens.",
    ],
    cacheCreationInputTokens: [
      "Cache creation input tokens",
      "Cache creation",
      "Label of cache creation tokens.",
    ],
    cacheReadInputTokens: ["Cache read input tokens", "Cache read", "Label of cache read tokens."],
    promptTokens: ["Prompt tokens", "Prompt tokens", "Label of the prompt token count."],
    candidateTokens: [
      "Candidate tokens",
      "Candidate tokens",
      "Label of the candidate token count.",
    ],
    cachedContentTokens: [
      "Cached content tokens",
      "Cached content",
      "Label of cached content tokens.",
    ],
    thoughtTokens: ["Thought tokens", "Thought tokens", "Label of thought tokens."],
    toolUsePromptTokens: [
      "Tool use prompt tokens",
      "Tool use prompt",
      "Label of tool use prompt tokens.",
    ],
    cacheWriteInputTokens: [
      "Cache write input tokens",
      "Cache write input",
      "Label of cache write input tokens.",
    ],
    completionTokens: ["Completion tokens", "Completion tokens", "Label of completion tokens."],
    cachedPromptTokens: ["Cached prompt tokens", "Cached prompt", "Label of cached prompt tokens."],
    reasoningTokens: ["Reasoning tokens", "Reasoning tokens", "Label of reasoning tokens."],
    cacheWritePromptTokens: [
      "Cache write prompt tokens",
      "Cache write prompt",
      "Label of cache write prompt tokens.",
    ],
  },
);

const showAllowance = boolSetting({
  id: "receipts.showAllowance",
  default: true,
  description: "Show the profile's subscription allowance under a request's receipts.",
  ui: { ...UI, label: "Show allowance" },
});

export const RECEIPTS_SETTINGS = [
  ...Object.values(RECEIPTS_TEXT),
  ...Object.values(FIELD_TEXT),
  showAllowance,
];

export type ReceiptsConfig = TextValues<typeof RECEIPTS_TEXT> & {
  readonly fields: Readonly<Record<string, string>>;
  readonly showAllowance: boolean;
};

export function receiptsConfig(get: ReadSetting): ReceiptsConfig {
  return {
    ...textValues(RECEIPTS_TEXT, get),
    fields: textValues(FIELD_TEXT, get),
    showAllowance: get(showAllowance),
  };
}
