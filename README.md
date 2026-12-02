# nonogram-deep-solve

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/competitions/nonogram-solver-01-run-20261202)
[![score](https://make.fun/badge/nonogram-solver-01-run-20261202/blue-tama/nonogram-deep-solve/score.svg)](https://make.fun/competitions/nonogram-solver-01-run-20261202)
[![size](https://make.fun/badge/nonogram-solver-01-run-20261202/blue-tama/nonogram-deep-solve/size.svg)](https://make.fun/competitions/nonogram-solver-01-run-20261202)
[![passed](https://make.fun/badge/nonogram-solver-01-run-20261202/blue-tama/nonogram-deep-solve/passed.svg)](https://make.fun/competitions/nonogram-solver-01-run-20261202)

A deterministic nonogram solver for the [nonogram-solver-01-run-20261202 bounty](https://make.fun/competitions/nonogram-solver-01-run-20261202) on make.fun: one program answers all 10 instances of a set in a single run, within the 60-second wall budget, with byte-identical output on every run.

`main.ts` (Node 22, standard library only, no network, no clock) reads every `/input/<id>/puzzle.txt` and writes `/output/<id>/solution.txt` (`#` filled, `.` empty, one line per row). Every instance always gets a valid-format grid, even if the search runs out of work budget — a missing file ranks below every passing entry, so the solver falls back to its best partial grid with the unknown cells emptied.

## How it solves

1. **Exact line solving.** Each row and column is solved exactly with a forward/backward placement DP: every placement of the clue consistent with the known cells is weighed, and the cells all placements agree on are fixed. Rows and columns iterate to a fixed point, driven by dirty flags, with all scratch buffers reused.
2. **Probing.** Every unknown cell is tried both ways with propagation. A value that contradicts is ruled out (the other value, with its whole propagated trial grid, is adopted); the cells both trials agree on are kept as deductions, applied immediately so later trials in the same pass already benefit. Probing adapts to the puzzle: the first full pass decides — if it settles almost nothing, the puzzle is too loose for full probing to pay, and later passes probe only the tightest lines' cells, leaving the work budget for branching.
3. **Search.** Depth-first search branches on whole line placements of the most constrained line (fewest placements), or — when no line is tight enough — on the single most balanced cell of the most constrained line, chosen by placement-counting DP (fill probability closest to a half, majority value first). Propagation (and probing) runs at every node.
4. **Deterministic budget.** The search budget is counted in `propagate()` calls, never in wall time — no `Date`, no `Math.random` anywhere — so two executions on the same set write identical bytes. The budget is tiered by puzzle size, from measurement: small puzzles (≤30 a side) get 5,000 calls, mid-size (40–50) get 60,000 — they sometimes solve around 40–60k — and the 60–70 puzzles get 20,000, since they never solve even at 500k; a 180,000-call cap over the whole set keeps the worst-case wall near 18 s.

## Practice results

On the kit's practice set (local grader, `--driver process`):

| instance | size | result | wall |
| --- | --- | --- | --- |
| i001 | 22×17 | solved | ~0.2 s |
| i002 | 23×20 | solved | ~0.2 s |
| i003 | 30×24 | solved | ~0.2 s |
| i004 | 26×21 | solved | ~0.2 s |
| i005 | 44×43 | solved | ~1.5 s |
| i006 | 49×40 | solved | ~0.4 s |
| i007 | 61×66 | unsolved (budget) | ~2.1 s |
| i008 | 60×67 | unsolved (budget) | ~1.8 s |
| i009 | 65×69 | unsolved (budget) | ~2.3 s |
| i010 | 65×68 | unsolved (budget) | ~1.8 s |

**Practice score: 600,000 / 1,000,000** (6 of 10 instances solved, all 10 answered in format; whole set ~9 s, slowest graded execution 13 s — inside a third of the 60 s wall). The house baseline `line-guess 1.0.0` scores **200,000** on the same set (solves i001 and i003 only). The four 60–70 puzzles are extremely loose at the line level (line solving settles ~2 of ~4,000 cells) and the reference search in the kit cannot solve them either within a much larger budget, so the entry spends its remaining budget branching on them and always answers in format. Two extra sets drawn fresh from the kit's generator scored 400,000 and 600,000, confirming the mid-size tier is the swing tier and the big tier stays hard on new draws too.

## How to run locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

or with the kit's local grader (no Docker needed here — `--driver process`):

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

To check the entry the way the site does before submitting:

```sh
node <kit>/cli/makefun.mjs check --kit <kit> --repo .
```

## Layout

- `main.ts` — the whole solver: parser, exact line solver, probing, placement counting, depth-first search, driver.
- `LICENSE` — MIT (SPDX identifier on the first line), generated by the kit CLI's `init`.

Built from scratch for this competition. It studies the kit's generator, scorer and house baseline, but shares no code with them.
