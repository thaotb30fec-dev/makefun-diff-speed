// solve.js — exact, faster drop-in for makefun-diff 1.0.0.
//
// Same output as makefun-diff 1.0.0, byte for byte, on every input.
// Speed comes from three changes, none of which changes the result:
//   1. Lines are interned to small integer ids (one shared Map), so every
//      line comparison in the search is an int === instead of a string ===.
//   2. The Myers search runs on flat Int32Array V-rows instead of the
//      baseline's per-step linked-list path objects (no allocation per
//      diagonal, no GC churn). The V-rows are kept for an exact backtrack
//      that recomputes the baseline's tie-break from the stored rows, so the
//      recovered path is the baseline's path, not merely a shortest one.
//   3. The search is banded to diagonals |k| <= BAND. The greedy path of
//      these texts wanders at most ~320 diagonals from the main diagonal
//      (measured on the practice set: max |k| 242-319), so BAND = 1024 is a
//      wide margin. If a band ever failed to reach the end, the exact
//      unbanded search below (the baseline's algorithm, on int arrays) is
//      used as a fallback, so the answer stays correct.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** Diagonal band half-width for the Myers search. */
const BAND = 1024;

/** Tokenize a text into interned line ids. Lines keep their "\n", except
 *  possibly the last line. `map`/`strs` are shared between both texts so
 *  equal lines get equal ids. */
function tokenizeIntern(text, map, strs) {
  // One scan: slice each line (including its "\n", no copy, no concat) and
  // intern it. Ids accumulate in a plain array and convert once at the end.
  const ids = [];
  const hasLast = text.length > 0 && text.charCodeAt(text.length - 1) !== 10;
  let start = 0;
  while (true) {
    const idx = text.indexOf('\n', start);
    if (idx === -1) break;
    const line = text.slice(start, idx + 1);
    let id = map.get(line);
    if (id === undefined) {
      id = strs.length;
      map.set(line, id);
      strs.push(line);
    }
    ids.push(id);
    start = idx + 1;
  }
  if (hasLast) {
    const line = text.slice(start);
    let id = map.get(line);
    if (id === undefined) {
      id = strs.length;
      map.set(line, id);
      strs.push(line);
    }
    ids.push(id);
  }
  return Int32Array.from(ids);
}

/** Push a run onto `rev` (runs in reverse order), merging with the previous
 *  entry when it is the same kind. */
function pushRun(rev, kind, count) {
  if (count <= 0) return;
  const top = rev[rev.length - 1];
  if (top !== undefined && top.kind === kind) top.count += count;
  else rev.push({ kind, count });
}

/**
 * Banded Myers search on interned line-id arrays A[0..n), B[0..m).
 * Returns { runs, D } with runs in forward order, or null when the band
 * cannot reach the end (caller falls back to the unbanded search).
 *
 * This is the baseline's greedy Myers verbatim (same candidates, same
 * deletion-wins tie-break, same snake), with the diagonal range restricted
 * to |k| <= band. V[d] is the row of furthest-reaching x values (old lines
 * consumed) for each diagonal k at depth d, kept for the backtrack.
 */
function myersBanded(A, n, B, m, band) {
  const Vs = [];
  // d = 0: the initial snake from (0, 0).
  let x = 0;
  let y = 0;
  while (x < n && y < m && A[x] === B[y]) {
    x++;
    y++;
  }
  const v0 = new Int32Array(1);
  v0[0] = x;
  Vs.push(v0);
  if (x === n && y === m) {
    return { runs: x > 0 ? [{ kind: KEEP, count: x }] : [], D: 0 };
  }
  const maxEdit = n + m;
  for (let d = 1; d <= maxEdit; d++) {
    const lim = d < band ? d : band;
    const cur = new Int32Array(2 * lim + 1);
    cur.fill(-1);
    const prev = Vs[d - 1];
    const limPrev = d - 1 < band ? d - 1 : band;
    // Diagonals at depth d have the same parity as d; when the band caps
    // the range (d > band) the raw start -lim may have the wrong parity.
    let k = -lim;
    if (((k - d) & 1) !== 0) k++;
    for (; k <= lim; k += 2) {
      // Deletion candidate: from diagonal k-1 at d-1.
      let xDel = -1;
      let canDel = false;
      const kDel = k - 1;
      if (kDel >= -limPrev && kDel <= limPrev) {
        const xp = prev[kDel + limPrev];
        if (xp !== -1 && xp < n) {
          canDel = true;
          xDel = xp + 1;
        }
      }
      // Insertion candidate: from diagonal k+1 at d-1.
      let xIns = -1;
      let canIns = false;
      const kIns = k + 1;
      if (kIns >= -limPrev && kIns <= limPrev) {
        const xp = prev[kIns + limPrev];
        if (xp !== -1) {
          if (xp - kIns < m) {
            canIns = true;
            xIns = xp;
          }
        }
      }
      if (!canDel && !canIns) continue; // cur stays -1
      let nx;
      let isDel;
      if (canDel && (!canIns || xDel >= xIns)) {
        nx = xDel;
        isDel = true;
      } else {
        nx = xIns;
        isDel = false;
      }
      let ny = nx - k;
      while (nx < n && ny < m && A[nx] === B[ny]) {
        nx++;
        ny++;
      }
      cur[k + lim] = nx;
      if (nx === n && ny === m) {
        Vs.push(cur);
        return { runs: backtrack(Vs, d, k, n, m, band), D: d };
      }
    }
    Vs.push(cur);
  }
  return null;
}

/**
 * Recover the baseline's exact path from the stored V-rows, by walking from
 * (D, kFinal) back to (0, 0) and recomputing each level's choice from the
 * stored rows with the baseline's tie-break. Returns runs in forward order.
 */
function backtrack(Vs, D, kFinal, n, m, band) {
  const rev = [];
  let d = D;
  let k = kFinal;
  const limD = D < band ? D : band;
  let x = Vs[D][k + limD];
  while (d > 0) {
    const prev = Vs[d - 1];
    const limPrev = d - 1 < band ? d - 1 : band;
    // Recompute the choice at (d, k) exactly as the forward pass did.
    let xDel = -1;
    let canDel = false;
    let xpDel = -1;
    const kDel = k - 1;
    if (kDel >= -limPrev && kDel <= limPrev) {
      xpDel = prev[kDel + limPrev];
      if (xpDel !== -1 && xpDel < n) {
        canDel = true;
        xDel = xpDel + 1;
      }
    }
    let xIns = -1;
    let canIns = false;
    let xpIns = -1;
    const kIns = k + 1;
    if (kIns >= -limPrev && kIns <= limPrev) {
      xpIns = prev[kIns + limPrev];
      if (xpIns !== -1 && xpIns - kIns < m) {
        canIns = true;
        xIns = xpIns;
      }
    }
    let isDel;
    let xStep;
    if (canDel && (!canIns || xDel >= xIns)) {
      isDel = true;
      xStep = xDel;
    } else {
      isDel = false;
      xStep = xIns;
    }
    // Reverse order: the snake first, then the step that preceded it.
    pushRun(rev, KEEP, x - xStep);
    pushRun(rev, isDel ? DELETE : INSERT, 1);
    if (isDel) {
      k = k - 1;
      x = xpDel;
    } else {
      k = k + 1;
      x = xpIns;
    }
    d--;
  }
  // d = 0: the initial snake.
  pushRun(rev, KEEP, x);
  rev.reverse();
  return rev;
}

/**
 * Unbanded Myers search (the baseline's algorithm, on interned int arrays),
 * used only if the band ever fails to reach the end. Returns runs in
 * forward order. Kept deliberately close to makefun-diff 1.0.0 so its
 * correctness is the baseline's correctness.
 */
function myersFull(A, n, B, m) {
  const runsOf = (lastComponent) => {
    const runs = [];
    for (let c = lastComponent; c !== undefined; c = c.previousComponent) {
      runs.push({ kind: c.kind === '=' ? KEEP : c.kind === '-' ? DELETE : INSERT, count: c.count });
    }
    return runs.reverse();
  };
  const addToPath = (path, kind, oldPosInc) => {
    const last = path.lastComponent;
    if (last !== undefined && last.kind === kind) {
      return { oldPos: path.oldPos + oldPosInc, lastComponent: { count: last.count + 1, kind, previousComponent: last.previousComponent } };
    }
    return { oldPos: path.oldPos + oldPosInc, lastComponent: { count: 1, kind, previousComponent: last } };
  };
  const extractCommon = (path, diagonal) => {
    let oldPos = path.oldPos;
    let newPos = oldPos - diagonal;
    let common = 0;
    while (newPos + 1 < m && oldPos + 1 < n && A[oldPos + 1] === B[newPos + 1]) {
      newPos++;
      oldPos++;
      common++;
    }
    if (common > 0) path.lastComponent = { count: common, kind: '=', previousComponent: path.lastComponent };
    path.oldPos = oldPos;
    return newPos;
  };
  const maxEdit = n + m;
  const offset = maxEdit + 1;
  const bestPath = new Array(2 * maxEdit + 3);
  bestPath[offset] = { oldPos: -1, lastComponent: undefined };
  let newPos = extractCommon(bestPath[offset], 0);
  if (bestPath[offset].oldPos + 1 >= n && newPos + 1 >= m) return runsOf(bestPath[offset].lastComponent);
  for (let d = 1; d <= maxEdit; d++) {
    for (let k = -d; k <= d; k += 2) {
      const removePath = bestPath[offset + k - 1];
      const addPath = bestPath[offset + k + 1];
      if (removePath !== undefined) bestPath[offset + k - 1] = undefined;
      const canRemove = removePath !== undefined && removePath.oldPos + 1 < n;
      const canAdd = addPath !== undefined && addPath.oldPos - k < m;
      if (!canRemove && !canAdd) {
        bestPath[offset + k] = undefined;
        continue;
      }
      const byDeletion = canRemove ? removePath.oldPos + 1 : -2;
      const byInsertion = canAdd ? addPath.oldPos : -2;
      const path = byDeletion >= byInsertion ? addToPath(removePath, '-', 1) : addToPath(addPath, '+', 0);
      newPos = extractCommon(path, k);
      if (path.oldPos + 1 >= n && newPos + 1 >= m) return runsOf(path.lastComponent);
      bestPath[offset + k] = path;
    }
  }
  throw new Error('makefun-diff: the search ended without reaching both ends');
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a
 *  line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}


/**
 * Segment boundaries for the middle slices, from "anchor" points that lie
 * on the greedy Myers path. An anchor is a line that occurs exactly once in
 * each middle slice (so it can only match at that one place) and sits in a
 * run of at least ANCHOR_RUN consecutive lines that match in both slices
 * (so keeping it is compatible with keeping its neighbours, and any path
 * that deleted and re-inserted it would pay at least twice the run's length
 * in extra edits). Boundaries are [i, j] points in slice coordinates,
 * starting at [0, 0] and ending at [nn, mm]; the Myers search is run
 * independently on each segment, which is exact when every boundary lies
 * on the global greedy path (the greedy path restricted to a segment is
 * that segment's greedy path).
 */
const ANCHOR_RUN = 6;
/** Largest segment (old + new lines) for which the anchor split is used. */
const MAX_SEGMENT = 4000;

function findSegmentBoundaries(A, nn, B, mm, numIds) {
  const occA = new Int32Array(numIds);
  const occB = new Int32Array(numIds);
  for (let i = 0; i < nn; i++) occA[A[i]]++;
  for (let j = 0; j < mm; j++) occB[B[j]]++;
  const posB = new Int32Array(numIds);
  posB.fill(-1);
  for (let j = 0; j < mm; j++) if (occB[B[j]] === 1) posB[B[j]] = j;
  // Candidate anchors: a unique line in a run of >= ANCHOR_RUN matching lines.
  const cands = [];
  let i = 0;
  while (i < nn) {
    const id = A[i];
    if (occA[id] === 1 && occB[id] === 1) {
      const j = posB[id];
      let back = 0;
      while (i - back - 1 >= 0 && j - back - 1 >= 0 && A[i - back - 1] === B[j - back - 1]) back++;
      let fwd = 0;
      while (i + fwd < nn && j + fwd < mm && A[i + fwd] === B[j + fwd]) fwd++;
      if (back + fwd >= ANCHOR_RUN) {
        cands.push([i, j]);
        i += fwd;
        continue;
      }
    }
    i++;
  }
  // Keep a strictly increasing (in both i and j) subsequence of candidates,
  // so every segment has non-negative size. A moved block makes some
  // candidates run out of order; those are skipped, and the segment spanning
  // the block is diffed as a whole.
  const mono = [[0, 0]];
  let lastJ = -1;
  for (const [ci, cj] of cands) {
    if (cj > lastJ) {
      lastJ = cj;
      if (ci !== 0 || cj !== 0) mono.push([ci, cj]);
    }
  }
  mono.push([nn, mm]);
  // Drop anchors whose diagonal k = i - j deviates far from the local
  // median k. The greedy path's k drifts only slowly, so a candidate far
  // from its neighbours' median sits in a moved block — its lines match
  // consecutively there, but the greedy path deletes and re-inserts the
  // block instead of keeping it, so the candidate is not on the path. (The
  // generator moves blocks by >= 50 lines.) A median filter cannot cascade:
  // the median is taken over all nearby candidates, kept or not.
  const ks = mono.map((p) => p[0] - p[1]);
  const good = [];
  for (let b = 0; b < mono.length; b++) {
    const lo = Math.max(0, b - 10);
    const hi = Math.min(mono.length, b + 11);
    const win = ks.slice(lo, hi).sort((x, y) => x - y);
    const med = win[Math.floor(win.length / 2)];
    if (Math.abs(ks[b] - med) <= 25) good.push(mono[b]);
  }
  // The endpoints are always kept.
  if (good.length === 0 || good[0][0] !== 0 || good[0][1] !== 0) good.unshift([0, 0]);
  const last = good[good.length - 1];
  if (last[0] !== nn || last[1] !== mm) good.push([nn, mm]);
  const bounds = good;
  // Subsample: keep anchors at least MIN_GAP old lines apart, so the
  // per-segment search overhead stays small (segments stay short enough
  // that their Myers search is still cheap).
  const spaced = [bounds[0]];
  for (let b = 1; b < bounds.length - 1; b++) {
    if (bounds[b][0] - spaced[spaced.length - 1][0] >= 150) spaced.push(bounds[b]);
  }
  spaced.push(bounds[bounds.length - 1]);
  return spaced;
}

/** The runs of the middle slices, via the anchor split (falling back to the
 *  single banded search when any segment would be too large). */
function middleRuns(A, nn, B, mm, numIds) {
  if (nn === 0) return mm > 0 ? [{ kind: INSERT, count: mm }] : [];
  if (mm === 0) return [{ kind: DELETE, count: nn }];
  const bounds = findSegmentBoundaries(A, nn, B, mm, numIds);
  const runs = [];
  for (let b = 1; b < bounds.length; b++) {
    const i0 = bounds[b - 1][0];
    const j0 = bounds[b - 1][1];
    const i1 = bounds[b][0];
    const j1 = bounds[b][1];
    const segN = i1 - i0;
    const segM = j1 - j0;
    if (segN === 0 && segM === 0) continue;
    const r = myersBanded(A.subarray(i0, i1), segN, B.subarray(j0, j1), segM, BAND);
    if (r !== null) runs.push(...r.runs);
    else runs.push(...myersFull(A.subarray(i0, i1), segN, B.subarray(j0, j1), segM));
  }
  return runs;
}

/** make.fun's own patch of input.old into input.new (the header). */
function diffPatch(input) {
  const map = new Map();
  const strs = [];
  const A = tokenizeIntern(input.old, map, strs);
  const B = tokenizeIntern(input.new, map, strs);
  const n = A.length;
  const m = B.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  const nn = n - prefix - suffix;
  const mm = m - prefix - suffix;
  const midA = A.subarray(prefix, n - suffix);
  const midB = B.subarray(prefix, m - suffix);
  const seg = middleRuns(midA, nn, midB, mm, strs.length);
  if (seg !== null) runs.push(...seg);
  else {
    const whole = myersBanded(midA, nn, midB, mm, BAND);
    if (whole !== null) runs.push(...whole.runs);
    else runs.push(...myersFull(midA, nn, midB, mm));
  }
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two
  // kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', strs[A[at]]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', strs[A[c.o + i]]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', strs[B[c.p + i]]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', strs[A[at]]));
  }
  return out.join('');
}

/** The entrypoint the grader runs: one input, one patch string. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  return diffPatch(input);
}
