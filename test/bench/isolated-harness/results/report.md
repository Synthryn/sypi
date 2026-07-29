# isolated-harness benchmark report

Model: deepseek/deepseek-v4-flash (via OpenRouter), same for every harness. Each container: identical --cpus/--memory. Every row is N cold runs; cell = median (p95, stddev, sample size). `-` = the CLI didn't surface it.


## App launch (type the CLI, it opens)

| harness | verified | cold open (ms) | warm open (ms) | TUI RSS (MB) | disk (MB) | reliability |
|---|---|---|---|---|---|---|
| pi (bare host, no extensions) | prov | 16608 (p95 16871.7, sd 7002.086023, n3) | 1225 (p95 1654.3, sd 428.837447, n3) | 163.2 (p95 165.36, sd 1.131371, n3) | 193 | 12/12 |

## Time to first token (ms)

| harness | warmup | routing | listen | use-vs-get |
|---|---|---|---|---|
| pi (bare host, no extensions) | 537 (p95 559.5, sd 17.249799, n3) | 572 (p95 707.9, sd 77.747454, n3) | 717 (p95 755.7, sd 43.962105, n3) | 671 (p95 707, sd 66.61498, n3) |

## Total response time (ms)

| harness | warmup | routing | listen | use-vs-get |
|---|---|---|---|---|
| pi (bare host, no extensions) | 2514 (p95 2586, sd 82.624989, n3) | 56037 (p95 59911.5, sd 11906.348904, n3) | 9843 (p95 12509.7, sd 1832.303165, n3) | 24594 (p95 25601.1, sd 582.455148, n3) |

## Output speed (tok/s)

| harness | warmup | routing | listen | use-vs-get |
|---|---|---|---|---|
| pi (bare host, no extensions) | 18 (p95 19.44, sd 0.778888, n3) | 5.5 (p95 11.71, sd 3.627978, n3) | 20 (p95 26.93, sd 6.824629, n3) | 21.8 (p95 24.68, sd 5.347481, n3) |

## Context sent (input tokens = how much each harness stuffs the model) (tok)

| harness | warmup | routing | listen | use-vs-get |
|---|---|---|---|---|
| pi (bare host, no extensions) | 1485 (p95 1485, sd 0, n3) | 13837 (p95 14774.8, sd 2413.197234, n3) | 5946 (p95 6816.3, sd 1711.850136, n3) | 7968 (p95 8322.6, sd 1800.891878, n3) |

## Total tokens (tok)

| harness | warmup | routing | listen | use-vs-get |
|---|---|---|---|---|
| pi (bare host, no extensions) | 1521 (p95 1521.9, sd 0.471405, n3) | 14166 (p95 15172.2, sd 2482.774971, n3) | 6100 (p95 7057.6, sd 1752.678965, n3) | 8263 (p95 8913.7, sd 1787.357267, n3) |

## Cache-read tokens (hits) (tok)

| harness | warmup | routing | listen | use-vs-get |
|---|---|---|---|---|
| pi (bare host, no extensions) | 1408 (p95 1408, sd 0, n3) | 12416 (p95 14144, sd 2168.03772, n3) | 2560 (p95 3020.8, sd 367.032545, n3) | 7808 (p95 7923.2, sd 1720.477453, n3) |

## Peak query RAM (MB)

| harness | warmup | routing | listen | use-vs-get |
|---|---|---|---|---|
| pi (bare host, no extensions) | 159.8 (p95 160.25, sd 1.685889, n3) | 249.2 (p95 333.44, sd 71.900178, n3) | 159.6 (p95 160.14, sd 3.40294, n3) | 159.9 (p95 161.88, sd 1.0873, n3) |

## Cost per task ($, computed - live OpenRouter pricing for deepseek/deepseek-v4-flash: prompt $0.000000098/tok, completion $0.000000196/tok, cache-read $0.0000000196/tok)

| harness | warmup | routing | listen | use-vs-get |
|---|---|---|---|---|
| pi (bare host, no extensions) | 0.000042 (p95 0.000042, sd 0, n3) | 0.000414 (p95 0.000444, sd 0.000088, n3) | 0.000442 (p95 0.000481, sd 0.000168, n3) | 0.000217 (p95 0.000318, sd 0.000058, n3) |

## Cache hit rate (cache-read / input tokens, %)

| harness | warmup | routing | listen | use-vs-get |
|---|---|---|---|---|
| pi (bare host, no extensions) | 94.814815 (p95 94.814815, sd 0, n3) | 96.350561 (p95 97.40413, sd 3.430135, n3) | 44.438015 (p95 84.001813, sd 22.797126, n3) | 96.880734 (p95 99.326628, sd 2.54756, n3) |

## Accuracy (correct answers / graded runs)

| harness | routing | listen | use-vs-get |
|---|---|---|---|
| pi (bare host, no extensions) | 3/3 | 3/3 | 3/3 |
