# makefun-diff-speed — a faster drop-in for makefun-diff 1.0.0

[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/thaotb30fec-dev/makefun-diff-speed/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/thaotb30fec-dev/makefun-diff-speed/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)


Entry for the make.fun bounty
[`diff-speed-01-run-20261126`](https://make.fun/bounty/diff-speed-01-run-20261126)
("Diff two texts faster"): a faster reimplementation of make.fun's own
`makefun-diff` 1.0.0 line diff that returns **byte-for-byte identical**
patches on every input.

## Files

- `solve.js` — the entry. Exports `run(input)` returning the patch string.
- `main.ts` — the harness driver (unchanged from the competition kit):
  reads `/input/cases.json`, calls `run` per case, writes
  `/output/answers.json`.
- `LICENSE` — MIT (OSI-approved, required by the submission).

## How it is faster

The baseline's Myers search allocates a linked-list path object per
diagonal step and compares line strings. This entry keeps the baseline's
algorithm and its exact tie-break (deletion wins; furthest into the old
text), but:

1. **Line interning.** Lines are interned to small integer ids (one shared
   `Map`), so every line comparison in the search is an `int ===` instead
   of a string `===`.
2. **Flat typed-array Myers.** The search runs on `Int32Array` V-rows
   instead of per-step path objects (no allocation per diagonal, no GC
   churn). The V-rows are kept for an exact backtrack that recomputes the
   baseline's tie-break from the stored rows, so the recovered path is the
   baseline's path, not merely a shortest one.
3. **Diagonal banding.** The search is banded to `|k| <= 1024`. The greedy
   path of these texts wanders at most ~320 diagonals from the main
   diagonal (measured on the practice set), so the band is a wide margin.
   If a band ever failed to reach the end, the exact unbanded search
   (the baseline's algorithm, on int arrays) is used as a fallback.
4. **Anchor split.** The middle of each case is split at "anchor" points
   that lie on the greedy Myers path, and the exact search is run on each
   short segment independently (the greedy path restricted to a segment is
   that segment's greedy path). An anchor is a line that occurs exactly
   once in each text and sits in a run of >= 6 consecutive matching lines;
   candidates are filtered to a strictly increasing sequence, and any
   candidate whose diagonal `k = i - j` deviates by more than 25 from the
   local median `k` is dropped — such a candidate sits in a moved block,
   whose lines match consecutively there but which the greedy path deletes
   and re-inserts instead of keeping. Segments are diffed with the same
   banded search (with the unbanded fallback).

## Correctness

- Practice set (`practice/input/cases.json` vs `practice/reference/
  expected.json`): all 4 cases byte-for-byte identical.
- Random validation with the competition's own case generator
  (`program/generator/draw.ts`, fresh seeds): **0 mismatches in 120
  generated cases** (30 sets of 4), plus the 4 practice cases.
- Deterministic: no clock, no randomness, no environment reads; two runs
  write identical bytes.

## Speed (this machine, Node 24, CPU time of `run` only)

- Practice set, 4 cases: ~125–135 ms total (~30 ms/case).
- Baseline (`makefun-diff` 1.0.0) on the same machine: ~2,050 ms total.
- Roughly a 15x speedup over the baseline. (The grader's machine and the
  final set differ, so the leaderboard time will differ.)

## Notes

- The entry is pure JavaScript, no dependencies, nothing installed.
- `solve.js` is the only file that matters for grading besides `main.ts`
  (the driver) and `LICENSE`.
