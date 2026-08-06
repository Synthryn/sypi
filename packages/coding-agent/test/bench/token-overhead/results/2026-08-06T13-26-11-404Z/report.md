# Token-overhead benchmark — 2026-08-06T13:26:16.789Z

- model: deepseek-v4-flash
- cwd: /Users/dev/Projects/sypi
- prompt switches: {"guidelines":true,"terseOutput":true,"minimalSolution":true,"docs":false}
- context files: 1 (AGENTS.md)
- skills loaded: 21, extensions loaded: 27, active tools: 17

## Assembled prefix (local tokenizer estimate, cl100k proxy for deepseek)

| snapshot      | system | tools block | prefix total |
| ------------- | -----: | ----------: | -----------: |
| sypi          |   5707 |        4444 |        10151 |
| pi (baseline) |   5507 |        1316 |         6823 |
| sypi minus pi |    200 |        3128 |         3328 |

### Component counts (tokens / chars / bytes)

| component                         | tokens | chars | bytes |
| --------------------------------- | -----: | ----: | ----: |
| sypi system message               |   5707 | 23803 | 23835 |
| sypi tools block                  |   4444 | 18416 | 18474 |
| pi system message                 |   5507 | 22840 | 22860 |
| pi tools block                    |   1316 |  5660 |  5660 |
| standing rules (5) + model preset |     77 |   352 |   352 |
| guideline rules (2)               |     28 |   122 |   122 |
| terse output style block          |    216 |   902 |   904 |
| minimal solution style block      |    184 |   756 |   766 |
| package policy total              |    505 |  2132 |  2144 |
| project context files             |   1954 |  8770 |  8774 |
| skills section                    |   2898 | 11306 | 11322 |
| tool snippets in system message   |     73 |   316 |   316 |

Package-owned policy budget: 900 tokens (SESSION_PROMPT_PREFIX_TOKEN_BUDGET); actual: 505 tokens.

### Per-tool wire cost (tokens)

| tool           | source    | tokens |
| -------------- | --------- | -----: |
| read           | builtin   |    169 |
| bash           | builtin   |    121 |
| edit           | builtin   |    412 |
| write          | builtin   |    106 |
| grep           | builtin   |    247 |
| find           | builtin   |    153 |
| ls             | builtin   |    108 |
| agent          | host      |    475 |
| ask_user       | host      |    425 |
| checkpoint     | extension |    435 |
| compact        | extension |    123 |
| context_report | extension |    363 |
| goal           | extension |    147 |
| plan           | extension |    244 |
| tasks          | extension |    322 |
| scratch        | extension |    139 |
| web            | extension |    455 |

### Extension tool cost by package (tokens)

| package         | tokens |
| --------------- | -----: |
| sypi-checkpoint |    435 |
| sypi-compaction |    123 |
| sypi-context    |    363 |
| sypi-goal       |    147 |
| sypi-plan       |    566 |
| sypi-scratch    |    139 |
| sypi-web        |    455 |

## Live validation (api.deepseek.com, real usage)

Round 1 is cache-busted (a marker appended to the system message) so the cold
price is measured even when the server-side prefix cache from an earlier run
still holds; round 2 is the exact product payload and shows the warm-cache
steady state. The builtin `edit` tool is dropped from live payloads: DeepSeek
rejects its TypeBox union schema (findings below). Local estimate column counts
the exact payload sent, so the tokenizer calibration ratio is apples-to-apples.

| label | round | ok  | prompt | cached | output | local est. |      cost |
| ----- | ----: | --- | -----: | -----: | -----: | ---------: | --------: |
| sypi  |     1 | yes |  10360 |      0 |     16 |       9739 | $0.001455 |
| sypi  |     2 | yes |  10329 |  10240 |     16 |       9739 | $0.000046 |
| pi    |     1 | yes |   6736 |      0 |     16 |       6411 | $0.000948 |
| pi    |     2 | yes |   6706 |   6656 |     16 |       6411 | $0.000030 |

- sypi warm-cache hit fraction: 99.1%
- pi warm-cache hit fraction: 99.3%

Total live spend: $0.002478 (ceiling $10.000000).

## Findings

- **DeepSeek rejects the builtin `edit` tool schema.** The product serializes the
  TypeBox union schema as `{"anyOf": [...]}` with no top-level `type`. DeepSeek's
  validator demands `type: "object"` and answers 400 (`Invalid schema for function`);
  adding `"type": "object"` to the same schema passes. A live session on
  api.deepseek.com with the edit tool active fails its first request. The request
  succeeds only with the tool dropped, which is how live token numbers were
  measured. Probe results: read-only schema 200, edit schema 400, edit schema with
  top-level type:object 200.

## Interpretation

See README.md next to this harness for the method, caveats, and what the
numbers mean for a user.
