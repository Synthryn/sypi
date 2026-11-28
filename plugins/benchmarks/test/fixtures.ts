/** Output of each runner as it prints it (the go and hyperfine ones were recorded from the real tools). */
export const GO = `goos: darwin
goarch: arm64
pkg: b
cpu: Apple M1 Pro
BenchmarkSum-10    \t35317056\t        33.93 ns/op\t       0 B/op\t       0 allocs/op
BenchmarkSub/small-10         \t1000000000\t         0.3247 ns/op\t       0 B/op\t       0 allocs/op
PASS
ok  \tb\t1.600s
`;

export const LIBTEST = `running 2 tests
test tests::fast ... bench:         812 ns/iter (+/- 31)
test tests::slow ... bench:   1,204,551 ns/iter (+/- 88,420)

test result: ok. 0 passed; 0 failed; 0 ignored; 2 measured; 0 filtered out
`;

export const CRITERION = `Benchmarking fib 20
Benchmarking fib 20: Warming up for 3.0000 s
Benchmarking fib 20: Collecting 100 samples in estimated 5.0343 s (192k iterations)
fib 20                  time:   [26.029 µs 26.251 µs 26.505 µs]
                        change: [-1.2% +0.3% +1.9%] (p = 0.70 > 0.05)
Found 11 outliers among 100 measurements (11.00%)

Benchmarking a_rather_long_benchmark_name_for_sorting
a_rather_long_benchmark_name_for_sorting
                        time:   [3.1234 ms 3.2001 ms 3.2912 ms]
`;

export const BENCHMARK_JS = `array#forEach x 1,234,567 ops/sec ±0.52% (92 runs sampled)
array#for x 9,876,543 ops/sec ±1.10% (90 runs sampled)
Fastest is array#for
`;

export const VITEST = ` ✓ bench/sort.bench.ts > sorting 1234ms
     name                  hz     min     max    mean     p75     p99    p995    p999     rme  samples
   · native sort     1,234.56  0.7000  1.2000  0.8100  0.8500  1.0000  1.1000  1.2000  ±0.50%      617   fastest
   · custom sort       123.40  7.5000  9.9000  8.1000  8.3000  9.5000  9.7000  9.9000  ±1.20%       62   slowest
`;

export const TINYBENCH = `┌─────────┬───────────┬──────────────────┬────────────────────────┬──────────┐
│ (index) │ Task Name │ Latency avg (ns) │ Throughput avg (ops/s) │ Samples  │
├─────────┼───────────┼──────────────────┼────────────────────────┼──────────┤
│ 0       │ 'parse'   │ '810.5 ± 0.50%'  │ '1234567 ± 0.00%'      │ 1234567  │
│ 1       │ 'render'  │ '2500.0 ± 1.10%' │ '400000 ± 0.02%'       │ 400000   │
└─────────┴───────────┴──────────────────┴────────────────────────┴──────────┘
`;

export const PYTEST = `============================= test session starts ==============================
collected 2 items

tests/test_speed.py ..                                                   [100%]

--------------------------------------------------------------------------------------- benchmark: 2 tests --------------------------------------------------------------------------------------
Name (time in us)           Min                 Max                Mean            StdDev              Median               IQR            Outliers  OPS (Kops/s)            Rounds  Iterations
-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
test_fast[1-2]          10.1000 (1.0)       25.0000 (1.0)       11.0000 (1.0)      1.5000 (1.0)       10.8000 (1.0)      0.9000 (1.0)      12;34       90.9091 (1.0)       9000           1
test_slow             1000.0000 (99.0)    2000.0000 (80.0)    1250.0000 (113.6)   150.0000 (100.0)   1200.0000 (111.1)   90.0000 (100.0)      1;1        0.8000 (0.01)        500           1
-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

Legend:
  Outliers: 1 Standard Deviation from Mean; 1.5 IQR (InterQuartile Range) from 1st Quartile and 3rd Quartile.
==================== 2 passed in 3.21s ====================
`;

export const HYPERFINE = `Benchmark 1: true
  Time (mean ± σ):       3.0 ms ±   1.0 ms    [User: 0.6 ms, System: 0.5 ms]
  Range (min … max):     2.1 ms …  13.5 ms    1052 runs

Benchmark 2: sleep 0.01

  Warning: Statistical outliers were detected. Consider re-running this benchmark on a quiet system without any interferences from other programs. It might help to use the '--warmup' or '--prepare' options.
  Time (mean ± σ):      17.2 ms ±   3.4 ms    [User: 0.8 ms, System: 0.8 ms]
  Range (min … max):    13.3 ms …  41.3 ms    183 runs

Summary
  true ran
    5.74 ± 2.22 times faster than sleep 0.01
`;

export const JSON_LINES = `starting
{"name":"parse","mean":1.5,"unit":"ms","stddev":0.1}
{"name":"render","mean":820,"unit":"us"}
`;
