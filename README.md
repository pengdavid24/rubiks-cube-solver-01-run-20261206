# Rubik's Cube Solver — rubiks-cube-solver-01

[![Bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Rank](https://make.fun/badge/pengdavid24/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Reward](https://make.fun/badge/pengdavid24/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A Rubik's Cube solver for the make.fun bounty
[rubiks-cube-solver-01](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206):
each instance is a 3x3x3 cube scrambled by 16–18 face turns, given as a
54-letter facelet string (Kociemba order U, R, F, D, L, B). The program
answers with a move string that solves the cube in as few half-turn-metric
moves as it can find.

## How it works

The solver is a Kociemba-style two-phase search written for this entry:

- **Phase 1** drives the cube into the subgroup G1 (corner orientation 0,
  edge orientation 0, slice edges in the slice) using twist/flip/slice
  coordinates with BFS pruning tables (twist×slice, flip×slice, twist×flip),
  plus a corner-permutation distance bound that prunes branches which cannot
  beat the incumbent total.
- **Phase 2** solves inside G1 optimally with IDA* over corner/UD-edge/slice
  permutation coordinates, accelerated by a meet-in-the-middle table of every
  G1 state within 7 moves of solved (built at startup) and a result cache.
- Instead of stopping at the first solution, it first finds a ≤22-move
  incumbent, then enumerates phase-1 solutions depth by depth, ranks each
  candidate by a phase-2 lower bound, solves phase 2 for the most promising
  candidates first, merges moves across the phase boundary, and keeps the
  shortest total.
- The whole search repeats under six cube rotations (the six orientations of
  the phase-1 slice axis) and on the inverse cube, keeping the best answer.

All tables are generated at startup from the cubie move definitions in
`main.ts`; nothing is read from disk besides the input cubes. The search is
budgeted by node count only — never by the clock — so two runs on the same
input produce byte-identical output.

## Running it

The entry is a single `main.ts` (Node 22, plain JavaScript in a `.ts` file).
It reads every instance directory under `/input`, parses `cube.txt`, and
writes `/output/<id>/solution.txt`, creating output directories as needed.
For local runs the input/output roots can be overridden with the
`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` environment variables, as in the
kit's starter.

On the kit's practice set it averages about 19 moves per cube (house
baseline: about 21.7) and finishes the 10-cube set in roughly 20 seconds,
well inside the 60-second budget.
