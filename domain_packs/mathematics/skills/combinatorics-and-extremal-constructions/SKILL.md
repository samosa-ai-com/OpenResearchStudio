---
name: combinatorics-and-extremal-constructions
description: Rigorous workflow for discrete mathematics, combinatorial designs, optimal permutations, extremal bounds, exhaustive search verification, symmetry breaking, and certificate publishing.
domain: mathematics
phase: full_analysis
rigidity: hybrid
---

# Combinatorics and Extremal Constructions

Use this procedure for finite constructions, graph/hypergraph theory, coding theory, combinatorial designs, and optimal permutation problems.

## 1. Exact Problem Formulation and Bounds
- Record the exact combinatorial definition, equivalence relation (isomorphism/automorphism group action), objective function, and whether optimization seeks a global minimum or maximum.
- Separate **upper/lower theoretical bounds** (proved via counting, double-counting, probabilistic method, spectral/SDP/LP duality, or linear programming Delsarte bounds) from **explicit constructive witnesses**.
- Verify small parameter cases (`n = 1, 2, 3, ...`) by hand and cross-check against published tables or OEIS sequences where applicable, citing exact sequence IDs and primary references.

## 2. Exhaustive Search and Symmetry Breaking
- Before claiming non-existence or optimality from computer search (backtracking, SAT/MaxSAT, CP-SAT, ILP, branch-and-bound), prove every symmetry-breaking constraint is sound: every isomorphism class must retain at least one representative satisfying the constraint.
- Record solver version, exact search parameters, timeout status (`OPTIMAL` vs. `FEASIBLE` vs. `UNKNOWN`), and total nodes/clauses/cuts explored.
- For SAT-based non-existence claims, emit and check DRAT/LRAT proof certificates with an independent proof checker; never equate a solver crash, timeout, or heuristic miss with non-existence.

## 3. Dual Certificate and Verification Discipline
- Store every claimed extremal object (permutation array, incidence matrix, Latin square, graph edge list, design block set) in an unambiguous canonical text/JSON format under `results/`.
- Write a minimal standalone verifier script that checks **all** defining constraints from scratch (element bijection/distinctness, block sizes, pairwise balance, Hamming/Lee/Kendall distances, objective score) without importing the generator code.
- Explicitly note exact parameter ranges covered by proof vs. exact exhaustive computation vs. heuristic best-known construction.
