/**
 * Answers shaped as PagerDuty's REST API v2 documents them: an incident has an id and a number, `urgency`
 * high/low, `priority` null or a reference, `service` and `assignments` as references with a `summary`,
 * log entries and notes carry `created_at`, and an on-call entry names the user, the policy and the shift.
 */
const ref = (id: string, summary: string, type = "user_reference") => ({ id, type, summary });
export const ANA = ref("PANA001", "Ana L");
export const JAROD = ref("PJAR002", "Jarod");

export const INCIDENT = {
  id: "Q2K8F1AB3C4D5",
  incident_number: 1234,
  title: "Checkout API 5xx rate above 5%",
  status: "triggered",
  urgency: "high",
  priority: ref("PRI1", "P1", "priority_reference"),
  service: ref("PSVC001", "Checkout API", "service_reference"),
  assignments: [{ at: "2025-11-21T09:00:05Z", assignee: ANA }],
  escalation_policy: ref("PPOL001", "Payments primary", "escalation_policy_reference"),
  created_at: "2025-11-21T09:00:00Z",
  html_url: "https://acme.pagerduty.test/incidents/Q2K8F1AB3C4D5",
  incident_key: "checkout-5xx",
};
export const ACKED = {
  ...INCIDENT,
  id: "Q3M9T0AKXYZ12",
  incident_number: 1235,
  title: "Search latency p99 above 2s",
  status: "acknowledged",
  urgency: "low",
  priority: null,
  service: ref("PSVC002", "Search", "service_reference"),
  assignments: [{ at: "2025-11-21T08:10:00Z", assignee: JAROD }],
  created_at: "2025-11-21T08:00:00Z",
};
export const RESOLVED = {
  ...ACKED,
  id: "Q4N0U1BLZAB34",
  incident_number: 1230,
  title: "Disk space low on build-3",
  status: "resolved",
  assignments: [],
  created_at: "2025-11-20T10:00:00Z",
};

export const ENTRIES = [
  {
    id: "R1",
    type: "assign_log_entry",
    summary: "Assigned to Ana L",
    created_at: "2025-11-21T09:00:05Z",
  },
  {
    id: "R0",
    type: "trigger_log_entry",
    summary: "Triggered through the API",
    created_at: "2025-11-21T09:00:00Z",
  },
  {
    id: "R2",
    type: "notify_log_entry",
    summary: "Notified Ana L by push notification",
    created_at: "2025-11-21T09:00:30Z",
  },
];
export const NOTES = [
  {
    id: "N2",
    content: "Rolling back the 14:02 deploy.",
    created_at: "2025-11-21T09:05:00Z",
    user: JAROD,
    channel: { summary: "The PagerDuty website or APIs" },
  },
  {
    id: "N1",
    content: "Looking at the dashboards.",
    created_at: "2025-11-21T09:02:00Z",
    user: ANA,
    channel: { summary: "The PagerDuty website or APIs" },
  },
];
export const ONCALLS = [
  {
    escalation_policy: ref("PPOL001", "Payments primary", "escalation_policy_reference"),
    escalation_level: 1,
    schedule: ref("PSCH001", "Payments weekdays", "schedule_reference"),
    user: ANA,
    start: "2025-11-17T09:00:00Z",
    end: "2025-11-24T09:00:00Z",
  },
  {
    escalation_policy: ref("PPOL001", "Payments primary", "escalation_policy_reference"),
    escalation_level: 2,
    schedule: null,
    user: JAROD,
    start: "2025-11-17T09:00:00Z",
    end: null,
  },
];
/** What PagerDuty answers a PUT of the status: the incident as it now is. */
export const UPDATED = { ...INCIDENT, status: "acknowledged" };
