import assert from "node:assert/strict";

// Fixture-only retry/summary policy; not evidence of runtime retry or compaction policy.
export function createTaskCostFixture() {
  const requests = [];
  const script = [
    { id: "read", kind: "task", status: 200, input_tokens: 23, output_tokens: 7 },
    { id: "continuation-failed", kind: "task", status: 503, input_tokens: 13, output_tokens: 3 },
    {
      id: "diagnostic-summary",
      kind: "auxiliary",
      status: 200,
      input_tokens: 17,
      output_tokens: 5,
    },
    { id: "continuation-retry", kind: "task", status: 200, input_tokens: 101, output_tokens: 7 },
  ];
  let cursor = 0;
  const fetcher = async (kind, retryOf = null) => {
    const step = script[cursor++];
    assert.ok(step, "unexpected fixture request");
    assert.equal(kind, step.kind);
    const response = new Response(
      JSON.stringify({
        ...(kind === "auxiliary" ? { retry: true } : {}),
        usage: {
          input_tokens: step.input_tokens,
          output_tokens: step.output_tokens,
        },
      }),
      { status: step.status },
    );
    const { usage } = await response.clone().json();
    requests.push({
      id: step.id,
      kind,
      outcome: response.ok ? "success" : "failure",
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
      retryOf,
    });
    return response;
  };
  return {
    requests,
    async respond(round, response) {
      assert.ok(round === 1 || round === 2, "unexpected fixture task replay");
      let result = await fetcher("task");
      if (!result.ok) {
        const auxiliary = await fetcher("auxiliary");
        assert.equal(auxiliary.ok, true, "fixture summary failed");
        assert.equal((await auxiliary.json()).retry, true, "fixture summary did not request retry");
        result = await fetcher("task", "continuation-failed");
      }
      assert.equal(result.ok, true, "fixture retry failed");
      const { usage } = await result.json();
      return response(usage);
    },
  };
}

export function summarizeTaskRequests(observations, outcome) {
  assert.ok(outcome === "success" || outcome === "failure");
  const requests = new Map();
  for (const observation of observations) {
    const prior = requests.get(observation.id);
    if (prior) assert.deepEqual(observation, prior, "conflicting request replay");
    else requests.set(observation.id, observation);
  }
  const summary = {
    requests: requests.size,
    failed: 0,
    auxiliary: 0,
    retries: 0,
    inputTokens: 0,
    outputTokens: 0,
    outcome,
    monetaryCost: "unknown",
  };
  for (const request of requests.values()) {
    summary.failed += Number(request.outcome === "failure");
    summary.auxiliary += Number(request.kind === "auxiliary");
    summary.retries += Number(request.retryOf !== null);
    summary.inputTokens += request.inputTokens;
    summary.outputTokens += request.outputTokens;
  }
  return summary;
}
