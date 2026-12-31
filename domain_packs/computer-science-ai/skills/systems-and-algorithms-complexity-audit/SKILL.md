---
name: systems-and-algorithms-complexity-audit
description: Verification checklist for theoretical complexity claims (time, space, communication, regret), systems benchmarking hygiene (warmups, caches, tail latency), and artifact repeatability.
domain: computer-science-ai
phase: full_analysis
rigidity: hybrid
---

# Systems and Algorithms Complexity Audit

Apply this checklist to algorithms, compilers, databases, distributed systems, and efficiency papers.

## 1. Asymptotic and Theoretical Bounds
- State exact computational model (word-RAM, PRAM, streaming, I/O external memory, BSP, oracle/query model), input parameters (`n`, `m`, `d`, `ε`, `δ`), and whether bounds are worst-case, expected, amortized, or high-probability.
- Distinguish asymptotic improvements from practical crossover sizes; analyze hidden constants, memory bandwidth, and cache locality.
- Check lower-bound assumptions (comparison-based, communication complexity, fine-grained hardness conjectures such as SETH/3SUM) explicitly.

## 2. Systems Benchmarking Hygiene
- Separate **cold-start** vs. **warm-cache** measurements; document warmup iterations, CPU frequency pinning/governor, NUMA topology, memory pressure, and background load isolation.
- Report **throughput alongside latency distributions** (`p50`, `p95`, `p99`, `p99.9` and max), variance across repeated runs, and memory/peak-RSS/network/I/O overhead — never mean latency alone.
- Scale workloads across realistic sizes (in-cache, out-of-cache, multi-threaded contention, weak/strong scaling) and compare against tuned production baselines (e.g., matching compiler optimization flags `-O3`, SIMD, batch sizes, and thread counts).

## 3. Correctness and Artifact Evaluation
- Pair performance benchmarks with automated correctness tests (differential testing against a simple reference implementation, fuzzing, or invariant checks) confirming faster code produces equivalent results.
- Package reproducible build/benchmark scripts (`Makefile`, container recipe, minimal smoke test + full benchmark script) under `src/` so artifact evaluators can verify headline plots directly.
