// nonogram-deep-solve: a deterministic nonogram solver for make.fun
// competition nonogram-solver-01-run-20261202 ("Build the best nonogram solver").
//
// Reads every /input/<id>/puzzle.txt (i001..i010) and writes
// /output/<id>/solution.txt ('#' filled, '.' empty, one line per row).
// Node 22, standard library only, no network, no clock: the search budget is
// counted in deterministic work units (propagate() calls), never in wall
// time, so two runs on the same set write byte-identical output.
//
// Method: exact line solving (forward/backward placement DP per line, to a
// fixed point over rows and columns), probing (every unknown cell tried both
// ways with propagation; a value that contradicts is ruled out and the cells
// both trials agree on are kept), then depth-first search that branches on
// whole line placements of the most constrained line, with probing at every
// node. A puzzle the search cannot finish inside its work budget still gets
// a valid-format grid (best partial grid seen, unknowns emptied), so the
// entry always passes the format gate.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Deterministic work budgets (counts of propagate() calls, trials included).
// Sized by puzzle tier, from measurement: small puzzles need a few hundred
// calls, mid-size (40-50) puzzles sometimes solve around 40-60k, and the
// 60-70 puzzles never solve even at 500k, so they get a small budget and
// the saved work cannot threaten the 60 s wall. NODES_TOTAL caps the whole
// set; the driver never lets the sum of per-puzzle budgets exceed it.
const NODES_SMALL = 5000;
const NODES_MID = 60000;
const NODES_BIG = 20000;
const NODES_TOTAL = 180000;
// A line with more than this many placements is never branched on directly.
const MAX_BRANCH_PLACEMENTS = 64;

/** Parse puzzle.txt: "<width> <height>", then height row clues, then width column clues. */
function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

/**
 * Solve one line exactly: every placement of `clue` consistent with the
 * known cells of `line` is weighed; cells every placement agrees on are
 * written into `out`. Returns false when no placement fits (contradiction)
 * or when some cell can be neither filled nor empty.
 *
 * Forward table pre[j][i]: the first j blocks fit inside line[0..i).
 * Backward table suf[j][i]: blocks j..k-1 fit inside line[i..L).
 * A cell can be empty when some split of the blocks leaves it out; it can
 * be filled when some block covers it in a placement whose neighbours fit.
 * Scratch arrays live in `s` (sized for the puzzle's largest line/clue).
 */
function solveLine(line, clue, out, s) {
  const L = line.length;
  const k = clue.length;
  const emptyPref = s.emptyPref;
  const filledPref = s.filledPref;
  for (let i = 0; i < L; i++) {
    emptyPref[i + 1] = emptyPref[i] + (line[i] === EMPTY ? 1 : 0);
    filledPref[i + 1] = filledPref[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a, b) => emptyPref[b] - emptyPref[a] === 0;
  const noFilled = (a, b) => filledPref[b] - filledPref[a] === 0;

  const W = L + 1;
  const pre = s.pre;
  for (let i = 0; i <= L; i++) pre[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const row = j * W;
    const prev = (j - 1) * W;
    pre[row] = 0; // j blocks cannot fit in zero cells (scratch reuse: reset!)
    for (let i = 1; i <= L; i++) {
      let ok = 0;
      if (line[i - 1] !== FILLED && pre[row + i - 1]) ok = 1;
      else {
        const s0 = i - len;
        if (s0 >= 0 && noEmpty(s0, i)) {
          if (j === 1) ok = pre[s0] ? 1 : 0;
          else if (s0 >= 1 && line[s0 - 1] !== FILLED && pre[prev + s0 - 1]) ok = 1;
        }
      }
      pre[row + i] = ok;
    }
  }
  if (!pre[k * W + L]) return false;

  const W2 = L + 2;
  const suf = s.suf;
  for (let i = 0; i <= L; i++) suf[k * W2 + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const row = j * W2;
    const next = (j + 1) * W2;
    suf[row + L] = 0; // blocks remain, empty suffix fits none (scratch reuse: reset!)
    suf[row + L + 1] = 0;
    for (let i = L - 1; i >= 0; i--) {
      let ok = 0;
      if (line[i] !== FILLED && suf[row + i + 1]) ok = 1;
      else {
        const e = i + len;
        if (e <= L && noEmpty(i, e)) {
          if (j === k - 1) ok = suf[k * W2 + e] ? 1 : 0;
          else if (e < L && line[e] !== FILLED && suf[next + e + 1]) ok = 1;
        }
      }
      suf[row + i] = ok;
    }
  }

  const canEmpty = s.canEmpty;
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) {
      canEmpty[c] = 0;
      continue;
    }
    let ce = 0;
    for (let j = 0; j <= k; j++) {
      if (pre[j * W + c] && suf[j * W2 + c + 1]) {
        ce = 1;
        break;
      }
    }
    canEmpty[c] = ce;
  }
  const fillMark = s.fillMark;
  fillMark.fill(0, 0, L + 1);
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let st = 0; st + len <= L; st++) {
      if (!noEmpty(st, st + len)) continue;
      const left = j === 0 ? !!pre[st] : st >= 1 && line[st - 1] !== FILLED && !!pre[j * W + st - 1];
      if (!left) continue;
      const e = st + len;
      const right =
        j === k - 1 ? !!suf[k * W2 + e] : e < L && line[e] !== FILLED && !!suf[(j + 1) * W2 + e + 1];
      if (!right) continue;
      fillMark[st]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    if (line[c] === FILLED) {
      out[c] = FILLED;
      continue;
    }
    if (line[c] === EMPTY) {
      out[c] = EMPTY;
      continue;
    }
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

/**
 * Placement statistics for one line: the total number of placements of
 * `clue` consistent with the known cells (capped at CAP), and per cell the
 * number of those placements that fill it. Counts come from a forward /
 * backward counting DP over the same placement structure solveLine uses,
 * so the numbers are exact up to the cap. `fill` is only meaningful where
 * the cell is unknown. Returns { total, fill }.
 */
const COUNT_CAP = 1e12;
function lineStats(line, clue, s) {
  const L = line.length;
  const k = clue.length;
  const emptyPref = s.emptyPref;
  const filledPref = s.filledPref;
  for (let i = 0; i < L; i++) {
    emptyPref[i + 1] = emptyPref[i] + (line[i] === EMPTY ? 1 : 0);
    filledPref[i + 1] = filledPref[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a, b) => emptyPref[b] - emptyPref[a] === 0;
  const noFilled = (a, b) => filledPref[b] - filledPref[a] === 0;
  const cap = (v) => (v > COUNT_CAP ? COUNT_CAP : v);

  const W = L + 1;
  const fwd = s.countFwd;
  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const row = j * W;
    const prev = (j - 1) * W;
    fwd[row] = 0; // j blocks cannot fit in zero cells (scratch reuse: reset!)
    for (let i = 1; i <= L; i++) {
      let v = line[i - 1] !== FILLED ? fwd[row + i - 1] : 0;
      const s0 = i - len;
      if (s0 >= 0 && noEmpty(s0, i)) {
        if (j === 1) v += fwd[s0];
        else if (s0 >= 1 && line[s0 - 1] !== FILLED) v += fwd[prev + s0 - 1];
      }
      fwd[row + i] = cap(v);
    }
  }
  const total = fwd[k * W + L];
  if (total === 0) return { total: 0, fill: s.countFill };

  const W2 = L + 2;
  const bwd = s.countBwd;
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const row = j * W2;
    const next = (j + 1) * W2;
    bwd[row + L] = 0; // blocks remain, empty suffix fits none (scratch reuse: reset!)
    for (let i = L - 1; i >= 0; i--) {
      let v = line[i] !== FILLED ? bwd[row + i + 1] : 0;
      const e = i + len;
      if (e <= L && noEmpty(i, e)) {
        if (j === k - 1) v += bwd[k * W2 + e];
        else if (e < L && line[e] !== FILLED) v += bwd[next + e + 1];
      }
      bwd[row + i] = cap(v);
    }
  }
  const fill = s.countFill;
  fill.fill(0, 0, L);
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let st = 0; st + len <= L; st++) {
      if (!noEmpty(st, st + len)) continue;
      const e = st + len;
      const left = j === 0 ? fwd[st] : st >= 1 && line[st - 1] !== FILLED ? fwd[j * W + st - 1] : 0;
      if (left === 0) continue;
      const right =
        j === k - 1 ? bwd[k * W2 + e] : e < L && line[e] !== FILLED ? bwd[(j + 1) * W2 + e + 1] : 0;
      if (right === 0) continue;
      const w = cap(left * right);
      for (let c = st; c < e; c++) fill[c] = cap(fill[c] + w);
    }
  }
  return { total, fill };
}

/**
 * Propagate line solving to a fixed point over `grid` (mutated in place).
 * `seedRow`/`seedCol` name the one changed cell when the grid is already at
 * a fixed point except for that cell's row and column (a probe trial); -1
 * means every line is dirty (a fresh grid). Counts one work unit in
 * `state.used`. Returns { status: 'solved' | 'stuck' | 'contradiction',
 * unknown } with `unknown` the remaining unknown-cell count.
 */
function propagate(ctx, puzzle, grid, unknownIn, seedRow, seedCol, state) {
  state.used++;
  ctx.changedCount = 0;
  const { width: W, height: H, rows, cols } = puzzle;
  const rowDirty = ctx.rowDirty;
  const colDirty = ctx.colDirty;
  if (seedRow < 0) {
    rowDirty.fill(1);
    colDirty.fill(1);
  } else {
    rowDirty.fill(0);
    colDirty.fill(0);
    rowDirty[seedRow] = 1;
    colDirty[seedCol] = 1;
  }
  let unknown = unknownIn;
  for (let more = true; more; ) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      const base = y * W;
      let unk = 0;
      for (let x = 0; x < W; x++) {
        ctx.rowBuf[x] = grid[base + x];
        if (ctx.rowBuf[x] === UNKNOWN) unk++;
      }
      if (unk === 0) continue;
      if (!solveLine(ctx.rowBuf, rows[y], ctx.rowOut, ctx.scratch)) {
        return { status: 'contradiction', unknown };
      }
      for (let x = 0; x < W; x++) {
        if (ctx.rowOut[x] !== ctx.rowBuf[x]) {
          grid[base + x] = ctx.rowOut[x];
          ctx.changed[ctx.changedCount++] = base + x;
          unknown--;
          colDirty[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unk = 0;
      for (let y = 0; y < H; y++) {
        ctx.colBuf[y] = grid[y * W + x];
        if (ctx.colBuf[y] === UNKNOWN) unk++;
      }
      if (unk === 0) continue;
      if (!solveLine(ctx.colBuf, cols[x], ctx.colOut, ctx.scratch)) {
        return { status: 'contradiction', unknown };
      }
      for (let y = 0; y < H; y++) {
        if (ctx.colOut[y] !== ctx.colBuf[y]) {
          grid[y * W + x] = ctx.colOut[y];
          ctx.changed[ctx.changedCount++] = y * W + x;
          unknown--;
          rowDirty[y] = 1;
          more = true;
        }
      }
    }
  }
  if (unknown === 0) return { status: verify(puzzle, grid) ? 'solved' : 'contradiction', unknown };
  return { status: 'stuck', unknown };
}

/** Whether a fully known grid satisfies every row and column clue. */
function verify(puzzle, grid) {
  const { width: W, height: H, rows, cols } = puzzle;
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < H; y++) {
    if (!same(lineClue(grid, y * W, W), rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    const col = new Array(H);
    for (let y = 0; y < H; y++) col[y] = grid[y * W + x];
    if (!same(lineClue(col, 0, H), cols[x])) return false;
  }
  return true;
}

/** Block lengths of a line of cells (UNKNOWN counts as not filled). */
function lineClue(cells, start, len) {
  const out = [];
  let run = 0;
  for (let i = 0; i < len; i++) {
    if (cells[start + i] === FILLED) run++;
    else if (run > 0) {
      out.push(run);
      run = 0;
    }
  }
  if (run > 0) out.push(run);
  return out;
}

/**
 * Probing on `grid` (mutated in place): propagate to a fixed point, then
 * try every unknown cell both ways. A value that contradicts is ruled out
 * (the other value, with its trial's propagated grid, is adopted); the
 * cells both trials agree on are kept as deductions. Rounds repeat until a
 * full pass moves nothing, the puzzle is solved, a contradiction appears,
 * or the work budget runs out (then the grid keeps the sound deductions
 * made so far and the status is 'stuck'). Returns { status, unknown }.
 */
function probe(ctx, puzzle, grid, unknownIn, state) {
  const { width: W, height: H } = puzzle;
  let unknown = unknownIn;
  let r = propagate(ctx, puzzle, grid, unknown, -1, -1, state);
  unknown = r.unknown;
  if (r.status !== 'stuck') return { status: r.status, unknown };
  // Passes over the unknown cells until a full pass moves nothing. A pass
  // adopts a trial grid the moment a trial contradicts (and keeps scanning
  // from the next cell), and applies the cells both trials of a cell agree
  // on immediately, re-propagating at once so later trials in the same
  // pass already benefit. Every pass strictly reduces the unknown count.
  //
  // Probing mode adapts to the puzzle: the first completed pass runs over
  // every unknown cell. If it settles almost nothing, the puzzle is too
  // loose for full probing to pay, and later passes probe only the
  // tightest lines' cells (cheap), leaving the budget for branching.
  // The switch is a deterministic function of the counts, never the clock.
  for (let pass = 0; pass < 10000; pass++) {
    let moved = false;
    const passStartUnknown = unknown;
    const full = state.probeMode !== 'tight';
    const cells = full ? null : tightProbeCells(puzzle, grid);
    const cellCount = full ? grid.length : cells.length;
    for (let ci = 0; ci < cellCount; ci++) {
      const cell = full ? ci : cells[ci];
      if (grid[cell] !== UNKNOWN) continue;
      if (state.used >= state.limit) return { status: 'stuck', unknown };
      const y = (cell / W) | 0;
      const x = cell % W;
      const a = grid.slice();
      a[cell] = FILLED;
      const ra = propagate(ctx, puzzle, a, unknown - 1, y, x, state);
      if (ra.status === 'solved') {
        grid.set(a);
        return { status: 'solved', unknown: 0 };
      }
      const aChanged = ctx.changed.slice(0, ctx.changedCount);
      const b = grid.slice();
      b[cell] = EMPTY;
      const rb = propagate(ctx, puzzle, b, unknown - 1, y, x, state);
      if (rb.status === 'solved' && ra.status === 'contradiction') {
        grid.set(b);
        return { status: 'solved', unknown: 0 };
      }
      if (state.used >= state.limit) return { status: 'stuck', unknown };
      if (ra.status === 'contradiction' && rb.status === 'contradiction') {
        return { status: 'contradiction', unknown };
      }
      if (ra.status === 'contradiction') {
        grid.set(b);
        unknown = rb.unknown;
        moved = true;
        continue;
      }
      if (rb.status === 'contradiction') {
        grid.set(a);
        unknown = ra.unknown;
        moved = true;
        continue;
      }
      // Neither trial contradicts: the cells both agree on are forced in
      // every solution, so set them now. Only cells a trial actually
      // settled can qualify, so scan the union of the trials' changes.
      let changed = false;
      for (let t = 0; t < aChanged.length; t++) {
        const i = aChanged[t];
        if (grid[i] === UNKNOWN && a[i] !== UNKNOWN && a[i] === b[i]) {
          grid[i] = a[i];
          unknown--;
          changed = true;
        }
      }
      for (let t = 0; t < ctx.changedCount; t++) {
        const i = ctx.changed[t];
        if (grid[i] === UNKNOWN && a[i] !== UNKNOWN && a[i] === b[i]) {
          grid[i] = a[i];
          unknown--;
          changed = true;
        }
      }
      if (changed) {
        r = propagate(ctx, puzzle, grid, unknown, -1, -1, state);
        unknown = r.unknown;
        if (r.status !== 'stuck') return { status: r.status, unknown };
        moved = true;
      }
    }
    if (!state.probeDecided) {
      state.probeDecided = true;
      const settled = passStartUnknown - unknown;
      if (settled < 25 && settled < 0.05 * passStartUnknown) state.probeMode = 'tight';
    }
    if (!moved) return { status: 'stuck', unknown };
  }
  return { status: 'stuck', unknown };
}

/**
 * Enumerate the placements of `clue` consistent with the known cells of
 * `line`, as arrays of block start positions, in deterministic (ascending)
 * order. Returns null when the count exceeds `cap` (caller treats the line
 * as too loose to branch on). A placement is consistent when every block
 * covers no known-empty cell, every gap cell is not known-filled, and no
 * known-filled cell is left outside a block (enforced by the gap checks).
 */
function enumeratePlacements(line, clue, cap) {
  const L = line.length;
  const k = clue.length;
  const out = [];
  const starts = new Int32Array(k);
  let over = false;
  const place = (j, pos) => {
    if (over) return;
    // The separator cell just before this block (pos - 1) must be leaveable
    // empty: if it is known filled, no start for this block can cover it.
    if (j > 0 && line[pos - 1] === FILLED) return;
    if (j === k) {
      for (let i = pos; i < L; i++) if (line[i] === FILLED) return;
      out.push(Array.from(starts));
      if (out.length > cap) over = true;
      return;
    }
    const len = clue[j];
    // Latest start: leave room for the remaining blocks plus separators.
    let rest = 0;
    for (let t = j + 1; t < k; t++) rest += clue[t] + 1;
    const maxStart = L - len - rest;
    for (let s = pos; s <= maxStart; s++) {
      let gapOk = true;
      for (let i = pos; i < s; i++) {
        if (line[i] === FILLED) {
          gapOk = false;
          break;
        }
      }
      if (!gapOk) break; // a filled cell in the gap blocks every later start too
      let blockOk = true;
      for (let i = s; i < s + len; i++) {
        if (line[i] === EMPTY) {
          blockOk = false;
          break;
        }
      }
      if (!blockOk) continue;
      starts[j] = s;
      place(j + 1, s + len + 1);
      if (over) return;
    }
  };
  place(0, 0);
  return over ? null : out;
}

/** Apply a placement (block starts) to a grid row or column. */
function applyPlacement(grid, W, isRow, index, clue, starts) {
  const L = isRow ? W : grid.length / W;
  const line = new Int8Array(L).fill(EMPTY);
  for (let j = 0; j < clue.length; j++) {
    for (let i = 0; i < clue[j]; i++) line[starts[j] + i] = FILLED;
  }
  if (isRow) {
    const base = index * W;
    for (let x = 0; x < L; x++) grid[base + x] = line[x];
  } else {
    for (let y = 0; y < L; y++) grid[y * W + index] = line[y];
  }
}

/** Read one grid line (row or column) into a fresh Int8Array. */
function readLine(grid, W, isRow, index) {
  const H = grid.length / W;
  const L = isRow ? W : H;
  const line = new Int8Array(L);
  if (isRow) {
    const base = index * W;
    for (let x = 0; x < W; x++) line[x] = grid[base + x];
  } else {
    for (let y = 0; y < H; y++) line[y] = grid[y * W + index];
  }
  return line;
}

/**
 * Pick the branch line: among rows and columns with unknown cells, the one
 * with the fewest placements (at least 2, at most MAX_BRANCH_PLACEMENTS).
 * Lines are tried in order of increasing unknown count (cheapest proxy for
 * tightness), at most 12 of them, and the search stops early on a line with
 * 8 or fewer placements. Returns { isRow, index, placements } or null.
 */
function pickBranchLine(ctx, puzzle, grid) {
  const { width: W, height: H, rows, cols } = puzzle;
  const cands = [];
  for (let y = 0; y < H; y++) {
    let unk = 0;
    for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) unk++;
    if (unk > 0) cands.push({ isRow: true, index: y, unk });
  }
  for (let x = 0; x < W; x++) {
    let unk = 0;
    for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) unk++;
    if (unk > 0) cands.push({ isRow: false, index: x, unk });
  }
  cands.sort((a, b) => a.unk - b.unk || (a.isRow === b.isRow ? a.index - b.index : a.isRow ? -1 : 1));
  let best = null;
  let bestCount = Infinity;
  const tried = Math.min(cands.length, 12);
  for (let t = 0; t < tried; t++) {
    const c = cands[t];
    const line = readLine(grid, W, c.isRow, c.index);
    const clue = c.isRow ? rows[c.index] : cols[c.index];
    const placements = enumeratePlacements(line, clue, MAX_BRANCH_PLACEMENTS);
    if (placements === null || placements.length < 2) continue;
    if (placements.length < bestCount) {
      bestCount = placements.length;
      best = { isRow: c.isRow, index: c.index, placements };
      if (bestCount <= 8) return best;
    }
  }
  return best;
}

/** The rows/columns with the fewest unknown cells (at most `n`), tightest first. */
function tightestLines(puzzle, grid, n) {
  const { width: W, height: H } = puzzle;
  const cands = [];
  for (let y = 0; y < H; y++) {
    let unk = 0;
    for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) unk++;
    if (unk > 0) cands.push({ isRow: true, index: y, unk });
  }
  for (let x = 0; x < W; x++) {
    let unk = 0;
    for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) unk++;
    if (unk > 0) cands.push({ isRow: false, index: x, unk });
  }
  cands.sort((a, b) => a.unk - b.unk || (a.isRow === b.isRow ? a.index - b.index : a.isRow ? -1 : 1));
  return cands.slice(0, n);
}

/**
 * Pick the branch cell: among the tightest lines, the one with the fewest
 * placements (by counting DP), and inside it the unknown cell whose fill
 * probability is closest to a half — the guess that splits the placement
 * space most evenly. Returns { cell, first } (`first` is the value to try
 * first: the majority value) or null.
 */
function pickBranchCell(ctx, puzzle, grid) {
  const { width: W } = puzzle;
  const cands = tightestLines(puzzle, grid, 3);
  let best = null;
  for (const c of cands) {
    const line = readLine(grid, W, c.isRow, c.index);
    const clue = c.isRow ? puzzle.rows[c.index] : puzzle.cols[c.index];
    const { total, fill } = lineStats(line, clue, ctx.scratch);
    if (total === 0) continue;
    let cell = -1;
    let first = FILLED;
    let bestScore = Infinity;
    for (let i = 0; i < line.length; i++) {
      if (line[i] !== UNKNOWN) continue;
      const p = fill[i] / total;
      const score = Math.abs(p - 0.5);
      if (score < bestScore) {
        bestScore = score;
        cell = c.isRow ? c.index * W + i : i * W + c.index;
        first = p >= 0.5 ? FILLED : EMPTY;
      }
    }
    if (cell < 0) continue;
    if (!best || total < best.total) best = { cell, first, total };
    if (total <= 2) break;
  }
  return best;
}

/** The unknown cells of the tightest lines, sorted, deduplicated. */
function tightProbeCells(puzzle, grid) {
  const { width: W } = puzzle;
  const cells = [];
  for (const c of tightestLines(puzzle, grid, 6)) {
    if (c.isRow) {
      const base = c.index * W;
      for (let x = 0; x < W; x++) if (grid[base + x] === UNKNOWN) cells.push(base + x);
    } else {
      const H = grid.length / W;
      for (let y = 0; y < H; y++) if (grid[y * W + c.index] === UNKNOWN) cells.push(y * W + c.index);
    }
  }
  cells.sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < cells.length; i++) {
    if (i === 0 || cells[i] !== cells[i - 1]) out.push(cells[i]);
  }
  return out;
}

/**
 * Depth-first search for one puzzle. `state` carries the shared deterministic
 * work budget ({ used, limit }, counted in propagate() calls); `best` tracks
 * the most-settled grid seen so the caller always has a valid-format
 * fallback. Returns the solved grid or null when the budget ran out or the
 * tree was exhausted without a solution.
 */
function search(ctx, puzzle, grid, unknown, state, best) {
  if (state.used >= state.limit) return null;
  const g = grid.slice();
  const r = probe(ctx, puzzle, g, unknown, state);
  if (r.status === 'contradiction') return null;
  if (r.status === 'solved') return g;
  if (r.unknown < best.unknown) {
    best.unknown = r.unknown;
    best.grid = g.slice();
  }
  if (state.used >= state.limit) return null;
  const branch = pickBranchLine(ctx, puzzle, g);
  if (branch) {
    const clue = branch.isRow ? puzzle.rows[branch.index] : puzzle.cols[branch.index];
    // Applying a placement settles every unknown cell of the branch line.
    const branchLine = readLine(g, puzzle.width, branch.isRow, branch.index);
    let lineUnknown = 0;
    for (let i = 0; i < branchLine.length; i++) if (branchLine[i] === UNKNOWN) lineUnknown++;
    for (const starts of branch.placements) {
      const child = g.slice();
      applyPlacement(child, puzzle.width, branch.isRow, branch.index, clue, starts);
      const solved = search(ctx, puzzle, child, r.unknown - lineUnknown, state, best);
      if (solved) return solved;
      if (state.used >= state.limit) return null;
    }
    return null;
  }
  // No line is tight enough to branch on whole placements: branch on the
  // single most balanced cell of the most constrained line (by placement
  // counting), majority value first.
  const pick = pickBranchCell(ctx, puzzle, g);
  if (!pick) return null;
  for (const v of [pick.first, pick.first === FILLED ? EMPTY : FILLED]) {
    const child = g.slice();
    child[pick.cell] = v;
    const solved = search(ctx, puzzle, child, r.unknown - 1, state, best);
    if (solved) return solved;
    if (state.used >= state.limit) return null;
  }
  return null;
}

/** Solve one puzzle; always returns a full grid (solution, or best-effort fallback). */
function solvePuzzle(puzzle, state) {
  const { width: W, height: H } = puzzle;
  const maxL = Math.max(W, H);
  let maxK = 0;
  for (const c of [...puzzle.rows, ...puzzle.cols]) if (c.length > maxK) maxK = c.length;
  const ctx = {
    rowDirty: new Uint8Array(H),
    colDirty: new Uint8Array(W),
    rowBuf: new Int8Array(W),
    rowOut: new Int8Array(W),
    colBuf: new Int8Array(H),
    colOut: new Int8Array(H),
    changed: new Int32Array(W * H),
    changedCount: 0,
    scratch: {
      emptyPref: new Int32Array(maxL + 1),
      filledPref: new Int32Array(maxL + 1),
      pre: new Uint8Array((maxK + 1) * (maxL + 1)),
      suf: new Uint8Array((maxK + 1) * (maxL + 2)),
      canEmpty: new Uint8Array(maxL),
      fillMark: new Int32Array(maxL + 1),
      countFwd: new Float64Array((maxK + 1) * (maxL + 1)),
      countBwd: new Float64Array((maxK + 1) * (maxL + 2)),
      countFill: new Float64Array(maxL),
    },
  };
  const grid = new Int8Array(W * H);
  const best = { unknown: W * H, grid: grid.slice() };
  const solved = search(ctx, puzzle, grid, W * H, state, best);
  const out = solved ?? best.grid;
  // Unknown cells become empty: a valid-format grid either way.
  for (let i = 0; i < out.length; i++) if (out[i] === UNKNOWN) out[i] = EMPTY;
  return { grid: out, solved: solved !== null };
}

function gridText(puzzle, grid) {
  const { width: W, height: H } = puzzle;
  const lines = [];
  for (let y = 0; y < H; y++) {
    let row = '';
    for (let x = 0; x < W; x++) row += grid[y * W + x] === FILLED ? '#' : '.';
    lines.push(row);
  }
  return lines.join('\n') + '\n';
}

export { parsePuzzle, solveLine, propagate, probe, search, solvePuzzle, gridText, UNKNOWN, FILLED, EMPTY };

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const state = { used: 0, limit: NODES_TOTAL };
  for (const id of readdirSync(INPUT).sort()) {
    const puzzle = parsePuzzle(readFileSync(join(INPUT, id, 'puzzle.txt'), 'utf8'));
    const maxSide = Math.max(puzzle.width, puzzle.height);
    const tierBudget = maxSide <= 30 ? NODES_SMALL : maxSide <= 50 ? NODES_MID : NODES_BIG;
    const perPuzzle = {
      used: 0,
      limit: Math.min(tierBudget, NODES_TOTAL - state.used),
      probeMode: 'full',
      probeDecided: false,
    };
    const { grid } = solvePuzzle(puzzle, perPuzzle);
    state.used += perPuzzle.used;
    mkdirSync(join(OUTPUT, id), { recursive: true });
    writeFileSync(join(OUTPUT, id, 'solution.txt'), gridText(puzzle, grid));
  }
}
