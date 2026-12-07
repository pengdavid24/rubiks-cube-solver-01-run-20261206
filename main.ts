// Rubik's Cube solver for make.fun bounty rubiks-cube-solver-01-run-20261206.
//
// A Kociemba-style two-phase solver written for this entry. Phase 1 drives the
// cube into the subgroup G1 (corner orientation 0, edge orientation 0, the four
// slice edges in the slice); phase 2 solves inside G1 with the ten moves that
// preserve it. To beat a first-solution two-phase solver it:
//   * enumerates phase-1 solutions depth by depth (iterative DFS, batches),
//     ranks each candidate by a phase-2 lower bound, and spends phase-2
//     effort on the most promising candidates first;
//   * solves phase 2 optimally with a meet-in-the-middle table (every G1 state
//     within 7 moves of solved, built at startup) plus IDA* pruning tables;
//   * merges moves across the phase boundary and keeps the shortest total;
//   * repeats the search under six cube rotations (the six orientations of
//     the phase-1 slice axis) and on the inverse cube, keeping the best.
// The search is budgeted by node count only -- never by the clock -- so
// repeated runs on the same input produce byte-identical output.
//
// Coordinates: twist (3^7), flip (2^11), slice combination C(12,4) for phase 1;
// corner permutation (8!), UD-edge permutation (8!), slice permutation (4!)
// for phase 2. All move and pruning tables are generated at startup from the
// cubie move definitions below (the standard Kociemba facelet order U,R,F,D,L,B
// and corner/edge numbering used by the kit's cube model).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cubie model. Corners: URF UFL ULB UBR DFR DLF DBL DRB (0..7).
// Edges: UR UF UL UB DR DF DL DB FR FL BL BR (0..11). The last four edges are
// the slice edges. A move is face*3+power, faces U R F D L B = 0..5,
// power 0 = quarter clockwise, 1 = half, 2 = quarter counter-clockwise.
// ---------------------------------------------------------------------------

// The six clockwise quarter turns as cubie permutations/orientation deltas:
// applying a turn to cube c gives new[to] = c[from] with from = perm[to].
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

function identityCubie() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function applyBasic(c, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = b.cp[to];
    cp[to] = c.cp[from];
    co[to] = (c.co[from] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = b.ep[to];
    ep[to] = c.ep[from];
    eo[to] = (c.eo[from] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

// Full cubie transform of each of the 18 moves, composed from BASIC.
const MOVE_CUBIE = [];
for (let face = 0; face < 6; face++) {
  let c = identityCubie();
  for (let power = 0; power < 3; power++) {
    c = applyBasic(c, BASIC[face]);
    MOVE_CUBIE.push(c);
  }
}

function applyMoveCubie(c, m) {
  const b = MOVE_CUBIE[m];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = b.cp[to];
    cp[to] = c.cp[from];
    co[to] = (c.co[from] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = b.ep[to];
    ep[to] = c.ep[from];
    eo[to] = (c.eo[from] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

function inverseCubie(c) {
  const inv = identityCubie();
  for (let i = 0; i < 8; i++) {
    inv.cp[c.cp[i]] = i;
    inv.co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    inv.ep[c.ep[i]] = i;
    inv.eo[c.ep[i]] = c.eo[i];
  }
  return inv;
}

// ---------------------------------------------------------------------------
// Facelet string -> cubie. Facelet order U,R,F,D,L,B, nine per face, row by
// row as seen from outside (U up for the side faces, F at the bottom of U's
// picture and at the top of D's).
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';
const fIdx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fIdx('U', 9), fIdx('R', 1), fIdx('F', 3)], [fIdx('U', 7), fIdx('F', 1), fIdx('L', 3)],
  [fIdx('U', 1), fIdx('L', 1), fIdx('B', 3)], [fIdx('U', 3), fIdx('B', 1), fIdx('R', 3)],
  [fIdx('D', 3), fIdx('F', 9), fIdx('R', 7)], [fIdx('D', 1), fIdx('L', 9), fIdx('F', 7)],
  [fIdx('D', 7), fIdx('B', 9), fIdx('L', 7)], [fIdx('D', 9), fIdx('R', 9), fIdx('B', 7)],
];
const EDGE_FACELET = [
  [fIdx('U', 6), fIdx('R', 2)], [fIdx('U', 8), fIdx('F', 2)], [fIdx('U', 4), fIdx('L', 2)], [fIdx('U', 2), fIdx('B', 2)],
  [fIdx('D', 6), fIdx('R', 8)], [fIdx('D', 2), fIdx('F', 8)], [fIdx('D', 4), fIdx('L', 8)], [fIdx('D', 8), fIdx('B', 8)],
  [fIdx('F', 6), fIdx('R', 4)], [fIdx('F', 4), fIdx('L', 6)], [fIdx('B', 6), fIdx('L', 4)], [fIdx('B', 4), fIdx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function cubieFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = identityCubie();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i];
    let ori = 0;
    while (ori < 3 && s[fl[ori]] !== 'U' && s[fl[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const key = s[fl[ori]] + s[fl[(ori + 1) % 3]] + s[fl[(ori + 2) % 3]];
    const j = CORNER_COLOR.indexOf(key);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.indexOf(a + b), o = 0;
    if (j < 0) { j = EDGE_COLOR.indexOf(b + a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// ---------------------------------------------------------------------------
// Coordinates.
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function permRank(p) {
  let rank = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    rank = rank * (n - i) + c;
  }
  return rank;
}

function permUnrank(rank, n) {
  const elems = [];
  for (let i = 0; i < n; i++) elems.push(i);
  const p = [];
  for (let i = n - 1; i >= 0; i--) {
    const idx = Math.floor(rank / FACT[i]);
    rank -= idx * FACT[i];
    p.push(elems.splice(idx, 1)[0]);
  }
  return p;
}

const COMB = [];
for (let n = 0; n <= 12; n++) {
  COMB.push(new Array(13).fill(0));
  COMB[n][0] = 1;
  for (let k = 1; k <= n; k++) COMB[n][k] = COMB[n - 1][k - 1] + COMB[n - 1][k];
}
const comb = (n, k) => (k < 0 || k > n || n < 0 ? 0 : COMB[n][k]);

function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return comb(pos[0], 1) + comb(pos[1], 2) + comb(pos[2], 3) + comb(pos[3], 4);
}
const SLICE_GOAL = sliceOf([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]); // 494

function sliceUnrank(rank) {
  const pos = [0, 0, 0, 0];
  let r = rank;
  for (let k = 4; k >= 1; k--) {
    let n = k - 1;
    while (comb(n + 1, k) <= r) n++;
    pos[k - 1] = n;
    r -= comb(n, k);
  }
  return pos;
}

// Phase-2 moves: U, U2, U', D, D2, D', R2, F2, L2, B2.
const P2 = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

// Move tables.
const twistMove = new Uint16Array(2187 * 18);
const flipMove = new Uint16Array(2048 * 18);
const sliceMove = new Uint16Array(495 * 18);
const cornerMove = new Uint32Array(40320 * 10);
const udMove = new Uint32Array(40320 * 10);
const spMove = new Uint16Array(24 * 10);
const cornerMoveFull = new Uint32Array(40320 * 18); // corner perm under all 18 moves
const cornerDist = new Uint8Array(40320); // full-metric distance of the corner permutation alone

// Pruning tables.
const tsPrune = new Uint8Array(2187 * 495);
const fsPrune = new Uint8Array(2048 * 495);
const tfPrune = new Uint8Array(2187 * 2048);
const csPrune = new Uint8Array(40320 * 24);
const usPrune = new Uint8Array(40320 * 24);

// Meet-in-the-middle phase-2 table: every G1 state within P2_TABLE_DEPTH
// moves of solved, in an open-addressing hash table keyed by (corner, ud,
// slicePerm). Values encode the move sequence that reaches the state from
// solved (base-11 digits of phase-2 move index + 1).
const P2_TABLE_DEPTH = 7;
const P2_HASH_SIZE = 1 << 21;
const P2_HASH_MASK = P2_HASH_SIZE - 1;
const p2Keys = new Float64Array(P2_HASH_SIZE).fill(-1);
const p2Seq = new Int32Array(P2_HASH_SIZE);
const p2Dist = new Uint8Array(P2_HASH_SIZE);

function p2Key(c, u, sp) {
  return (c * 40320 + u) * 24 + sp;
}
function p2Hash(c, u, sp) {
  return (Math.imul(c, 0x9e3779b1) ^ Math.imul(u, 0x85ebca6b) ^ Math.imul(sp + 1, 0xc2b2ae35)) & P2_HASH_MASK;
}
function p2Lookup(c, u, sp) {
  const key = p2Key(c, u, sp);
  let h = p2Hash(c, u, sp);
  while (true) {
    const k = p2Keys[h];
    if (k === -1) return -1;
    if (k === key) return h;
    h = (h + 1) & P2_HASH_MASK;
  }
}

function buildP2Table() {
  // BFS by levels from the solved state (0,0,0).
  let frontier = [[0, 0, 0, 0]]; // c, u, sp, seqCode
  const h0 = p2Hash(0, 0, 0);
  p2Keys[h0] = 0;
  p2Seq[h0] = 0;
  p2Dist[h0] = 0;
  for (let depth = 1; depth <= P2_TABLE_DEPTH; depth++) {
    const next = [];
    for (const [c, u, sp, seq] of frontier) {
      for (let mi = 0; mi < 10; mi++) {
        const nc = cornerMove[c * 10 + mi];
        const nu = udMove[u * 10 + mi];
        const nsp = spMove[sp * 10 + mi];
        if (p2Lookup(nc, nu, nsp) !== -1) continue;
        const nseq = seq * 11 + (mi + 1);
        let h = p2Hash(nc, nu, nsp);
        while (p2Keys[h] !== -1) h = (h + 1) & P2_HASH_MASK;
        p2Keys[h] = p2Key(nc, nu, nsp);
        p2Seq[h] = nseq;
        p2Dist[h] = depth;
        next.push([nc, nu, nsp, nseq]);
      }
    }
    frontier = next;
  }
}

// Decode a stored sequence into the moves that solve the state: the stored
// sequence reaches the state from solved, so invert it (reverse order, each
// move's power flipped: 0<->2, 1->1).
function p2TableMoves(slot) {
  let seq = p2Seq[slot];
  const rev = [];
  while (seq > 0) {
    const mi = (seq % 11) - 1;
    seq = Math.floor(seq / 11);
    const m = P2[mi];
    const face = Math.floor(m / 3), power = m % 3;
    rev.push(face * 3 + (power === 1 ? 1 : 2 - power));
  }
  return rev;
}

function initTables() {
  // Twist moves.
  for (let t = 0; t < 2187; t++) {
    const co = new Array(8);
    let x = t, sum = 0;
    for (let i = 6; i >= 0; i--) { co[i] = x % 3; sum += co[i]; x = Math.floor(x / 3); }
    co[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      const b = MOVE_CUBIE[m];
      const nco = new Array(8);
      for (let to = 0; to < 8; to++) nco[to] = (co[b.cp[to]] + b.co[to]) % 3;
      twistMove[t * 18 + m] = twistOf(nco);
    }
  }
  // Flip moves.
  for (let f = 0; f < 2048; f++) {
    const eo = new Array(12);
    let x = f, sum = 0;
    for (let i = 10; i >= 0; i--) { eo[i] = x % 2; sum += eo[i]; x = Math.floor(x / 2); }
    eo[11] = sum % 2;
    for (let m = 0; m < 18; m++) {
      const b = MOVE_CUBIE[m];
      const neo = new Array(12);
      for (let to = 0; to < 12; to++) neo[to] = (eo[b.ep[to]] + b.eo[to]) % 2;
      flipMove[f * 18 + m] = flipOf(neo);
    }
  }
  // Slice moves.
  for (let s = 0; s < 495; s++) {
    const pos = sliceUnrank(s);
    const ep = new Array(12);
    let sliceEdge = 8, udEdge = 0;
    const inSlice = new Set(pos);
    for (let i = 0; i < 12; i++) ep[i] = inSlice.has(i) ? sliceEdge++ : udEdge++;
    for (let m = 0; m < 18; m++) {
      const b = MOVE_CUBIE[m];
      const nep = new Array(12);
      for (let to = 0; to < 12; to++) nep[to] = ep[b.ep[to]];
      sliceMove[s * 18 + m] = sliceOf(nep);
    }
  }
  // Corner permutation moves (phase 2).
  for (let c = 0; c < 40320; c++) {
    const cp = permUnrank(c, 8);
    for (let mi = 0; mi < 10; mi++) {
      const b = MOVE_CUBIE[P2[mi]];
      const ncp = new Array(8);
      for (let to = 0; to < 8; to++) ncp[to] = cp[b.cp[to]];
      cornerMove[c * 10 + mi] = permRank(ncp);
    }
  }
  // Corner permutation under all 18 moves, and its exact distance table
  // (a lower bound on the moves still needed to fix the corners, valid at
  // any point of the search, used to prune phase-1 branches).
  for (let c = 0; c < 40320; c++) {
    const cp = permUnrank(c, 8);
    for (let m = 0; m < 18; m++) {
      const b = MOVE_CUBIE[m];
      const ncp = new Array(8);
      for (let to = 0; to < 8; to++) ncp[to] = cp[b.cp[to]];
      cornerMoveFull[c * 18 + m] = permRank(ncp);
    }
  }
  {
    cornerDist.fill(255);
    const queue = new Int32Array(40320);
    let head = 0, tail = 0;
    cornerDist[0] = 0;
    queue[tail++] = 0;
    while (head < tail) {
      const c = queue[head++];
      const d = cornerDist[c] + 1;
      for (let m = 0; m < 18; m++) {
        const nc = cornerMoveFull[c * 18 + m];
        if (cornerDist[nc] === 255) { cornerDist[nc] = d; queue[tail++] = nc; }
      }
    }
  }
  // UD edge permutation moves (phase 2).
  for (let u = 0; u < 40320; u++) {
    const ep = permUnrank(u, 8).concat([8, 9, 10, 11]);
    for (let mi = 0; mi < 10; mi++) {
      const b = MOVE_CUBIE[P2[mi]];
      const nep = new Array(12);
      for (let to = 0; to < 12; to++) nep[to] = ep[b.ep[to]];
      udMove[u * 10 + mi] = permRank(nep.slice(0, 8));
    }
  }
  // Slice permutation moves (phase 2).
  for (let sp = 0; sp < 24; sp++) {
    const p = permUnrank(sp, 4);
    const ep = [0, 1, 2, 3, 4, 5, 6, 7, p[0] + 8, p[1] + 8, p[2] + 8, p[3] + 8];
    for (let mi = 0; mi < 10; mi++) {
      const b = MOVE_CUBIE[P2[mi]];
      const nep = new Array(12);
      for (let to = 0; to < 12; to++) nep[to] = ep[b.ep[to]];
      spMove[sp * 10 + mi] = permRank([nep[8] - 8, nep[9] - 8, nep[10] - 8, nep[11] - 8]);
    }
  }

  // Pruning tables by BFS from the goal.
  bfsPhase1(tsPrune, twistMove, 2187);
  bfsPhase1(fsPrune, flipMove, 2048);
  bfsTwistFlip();
  bfsPhase2(csPrune, cornerMove);
  bfsPhase2(usPrune, udMove);
  buildP2Table();
}

function bfsPhase1(table, moveTable, coordSize) {
  table.fill(255);
  const queue = new Int32Array(coordSize * 495);
  let head = 0, tail = 0;
  const start = SLICE_GOAL; // coord 0
  table[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const idx = queue[head++];
    const d = table[idx] + 1;
    const c = Math.floor(idx / 495), s = idx % 495;
    for (let m = 0; m < 18; m++) {
      const nidx = moveTable[c * 18 + m] * 495 + sliceMove[s * 18 + m];
      if (table[nidx] === 255) {
        table[nidx] = d;
        queue[tail++] = nidx;
      }
    }
  }
}

function bfsTwistFlip() {
  tfPrune.fill(255);
  const queue = new Int32Array(2187 * 2048);
  let head = 0, tail = 0;
  tfPrune[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const idx = queue[head++];
    const d = tfPrune[idx] + 1;
    const t = Math.floor(idx / 2048), f = idx % 2048;
    for (let m = 0; m < 18; m++) {
      const nidx = twistMove[t * 18 + m] * 2048 + flipMove[f * 18 + m];
      if (tfPrune[nidx] === 255) {
        tfPrune[nidx] = d;
        queue[tail++] = nidx;
      }
    }
  }
}

function bfsPhase2(table, moveTable) {
  table.fill(255);
  const queue = new Int32Array(40320 * 24);
  let head = 0, tail = 0;
  table[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const idx = queue[head++];
    const d = table[idx] + 1;
    const c = Math.floor(idx / 24), sp = idx % 24;
    for (let mi = 0; mi < 10; mi++) {
      const nidx = moveTable[c * 10 + mi] * 24 + spMove[sp * 10 + mi];
      if (table[nidx] === 255) {
        table[nidx] = d;
        queue[tail++] = nidx;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Search. Budgeted by node count; no clocks, no randomness.
// ---------------------------------------------------------------------------

const NODE_BUDGET_VARIANT = 900000; // per cube, per rotation/inverse variant
const NODE_BUDGET_CUBE = 3400000; // per cube, across all variants
const BATCH_SIZE = 400; // phase-1 candidates processed per batch

let nodes = 0;
let nodeBudget = 0;
let aborted = false;
let best = Infinity;
let bestSol = null;
let startCubie = null;
const p2moves = [];
const p2Order = new Int32Array(10);
const FACE_OF = new Int32Array(18);
for (let m = 0; m < 18; m++) FACE_OF[m] = Math.floor(m / 3);
// Moves allowed after a given previous face (index pf+1, pf=-1 means any):
// no same face twice, and opposite faces in canonical order (they commute,
// so every sequence has a canonical representative of the same length).
const MOVES_AFTER = [];
for (let pf = -1; pf < 6; pf++) {
  const list = [];
  for (let m = 0; m < 18; m++) {
    const face = FACE_OF[m];
    if (pf >= 0 && face % 3 === pf % 3 && face <= pf) continue;
    list.push(m);
  }
  MOVES_AFTER.push(list);
}

// Merge adjacent same-face moves (quarter units: power 0->1, 1->2, 2->3).
function mergeMoves(moves) {
  const out = [];
  for (const m of moves) {
    const face = Math.floor(m / 3);
    const q = (m % 3) + 1;
    if (out.length > 0 && Math.floor(out[out.length - 1] / 3) === face) {
      const prev = out.pop();
      const sum = ((prev % 3) + 1 + q) % 4;
      if (sum !== 0) out.push(face * 3 + (sum - 1));
    } else {
      out.push(m);
    }
  }
  return out;
}

function phase2LowerBound(c, u, sp) {
  let lb = Math.max(csPrune[c * 24 + sp], usPrune[u * 24 + sp]);
  const slot = p2Lookup(c, u, sp);
  if (slot !== -1) {
    if (p2Dist[slot] > lb) lb = p2Dist[slot];
  } else if (lb < P2_TABLE_DEPTH + 1) {
    lb = P2_TABLE_DEPTH + 1; // not in the table: at least 8 moves away
  }
  return lb;
}

function phase2DFS(c, u, sp, depth, prevFace) {
  nodes++;
  if (nodes > nodeBudget) { aborted = true; return false; }
  const slot = p2Lookup(c, u, sp);
  if (slot !== -1 && p2Dist[slot] <= depth) {
    for (const m of p2TableMoves(slot)) p2moves.push(m);
    return true;
  }
  const h = Math.max(csPrune[c * 24 + sp], usPrune[u * 24 + sp]);
  if (h > depth) return false;
  if (depth === 0) return false;
  for (let oi = 0; oi < 10; oi++) {
    const mi = p2Order[oi];
    const m = P2[mi];
    const face = Math.floor(m / 3);
    if (prevFace >= 0 && face % 3 === prevFace % 3 && face <= prevFace) continue;
    const nc = cornerMove[c * 10 + mi];
    const nu = udMove[u * 10 + mi];
    const nsp = spMove[sp * 10 + mi];
    if (Math.max(csPrune[nc * 24 + nsp], usPrune[nu * 24 + nsp]) > depth - 1) continue;
    p2moves.push(m);
    if (phase2DFS(nc, nu, nsp, depth - 1, face)) return true;
    p2moves.pop();
    if (aborted) return false;
  }
  return false;
}

// Shortest phase-2 solution of length <= cap, or null. Moves on
// preferredFace are tried first so that, among shortest phase-2 solutions,
// one starting with a move that merges across the phase boundary is found.
function solvePhase2(c, u, sp, cap, preferredFace) {
  let w = 0;
  for (let mi = 0; mi < 10; mi++) if (Math.floor(P2[mi] / 3) === preferredFace) p2Order[w++] = mi;
  for (let mi = 0; mi < 10; mi++) if (Math.floor(P2[mi] / 3) !== preferredFace) p2Order[w++] = mi;
  const lb = phase2LowerBound(c, u, sp);
  for (let d = lb; d <= cap; d++) {
    p2moves.length = 0;
    if (phase2DFS(c, u, sp, d, -1)) return p2moves.slice();
    if (aborted) return null;
  }
  return null;
}

function phase1Heuristic(t, f, s) {
  const a = tsPrune[t * 495 + s];
  const b = fsPrune[f * 495 + s];
  const c = tfPrune[t * 2048 + f];
  return Math.max(a, b, c);
}

// Rank of the permutation in arr[offset..offset+n-1] (values 0..n-1).
function permRankAt(arr, offset, n) {
  let rank = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    const v = arr[offset + i];
    for (let j = i + 1; j < n; j++) if (arr[offset + j] < v) c++;
    rank = rank * (n - i) + c;
  }
  return rank;
}

const p2Cache = new Map(); // (corner, ud, slicePerm) -> {seq} or {lb, seq:null}

function cachedPhase2(cpR, udR, spR, cap, prefFace) {
  const key = (cpR * 40320 + udR) * 24 + spR;
  const hit = p2Cache.get(key);
  if (hit !== undefined) {
    if (hit.seq !== null) return hit.seq;
    if (hit.lb > cap) return null;
  }
  const seq = solvePhase2(cpR, udR, spR, cap, prefFace);
  if (!aborted) {
    if (p2Cache.size >= 300000) p2Cache.clear();
    p2Cache.set(key, seq !== null ? { seq } : { lb: cap + 1, seq: null });
  }
  return seq;
}

function processBatch(batch, d) {
  batch.sort((a, b) => a[0] - b[0]);
  for (const [lb2, cpR, udR, spR, p1] of batch) {
    if (d + lb2 - 2 >= best) break; // sorted: the rest cannot win either
    const cap = Math.min(18, best - d + 1);
    const prefFace = p1.length > 0 ? Math.floor(p1[p1.length - 1] / 3) : -1;
    let p2 = cachedPhase2(cpR, udR, spR, cap, prefFace);
    if (p2 !== null) {
      let merged = mergeMoves(p1.concat(p2));
      if (merged.length >= best && d + p2.length - 2 < best) {
        // A cached sequence may merge poorly across this phase boundary;
        // retry once with this candidate's preferred first face.
        const fresh = solvePhase2(cpR, udR, spR, cap, prefFace);
        if (fresh !== null) {
          const mergedFresh = mergeMoves(p1.concat(fresh));
          if (mergedFresh.length < merged.length) merged = mergedFresh;
        }
      }
      if (merged.length < best) {
        best = merged.length;
        bestSol = merged;
        if (best <= 14) return;
      }
    }
    if (aborted) return;
  }
}

// Enumerate every phase-1 solution of exact depth d with an iterative DFS,
// tracking the corner/edge permutations along the path so each candidate's
// phase-2 lower bound is known at the leaf. Candidates are processed in
// batches, most promising (lowest phase-2 bound) first.
function enumeratePhase1(t0, f0, s0, d) {
  const T = new Int32Array(d + 1), F = new Int32Array(d + 1), S = new Int32Array(d + 1);
  const PF = new Int32Array(d + 1).fill(-1); // face of the move that reached this ply
  const moveAt = new Int32Array(d + 1);
  const cpAt = [], epAt = [];
  for (let p = 0; p <= d; p++) { cpAt.push(new Int8Array(8)); epAt.push(new Int8Array(12)); }
  const cpRankAt = new Int32Array(d + 1);
  T[0] = t0; F[0] = f0; S[0] = s0;
  cpAt[0].set(startCubie.cp);
  epAt[0].set(startCubie.ep);
  cpRankAt[0] = permRankAt(cpAt[0], 0, 8);
  const seenStates = new Set(); // (corner, ud, slicePerm, lastFace) already batched at this depth
  // Per-ply child buffers (move, nt, nf, ns, nh), sorted by nh.
  const childM = [], childT = [], childF = [], childS = [], childH = [], childC = [];
  const childCount = new Int32Array(d + 1), childIdx = new Int32Array(d + 1);
  for (let p = 0; p <= d; p++) {
    childM.push(new Int32Array(18)); childT.push(new Int32Array(18));
    childF.push(new Int32Array(18)); childS.push(new Int32Array(18));
    childH.push(new Int32Array(18)); childC.push(new Int32Array(18));
  }

  const tsT = tsPrune, fsT = fsPrune, tfT = tfPrune;
  const twM = twistMove, flM = flipMove, slM = sliceMove, cmF = cornerMoveFull, coD = cornerDist;

  function genChildren(p) {
    nodes++;
    if (nodes > nodeBudget) { aborted = true; childCount[p] = 0; return; }
    const remaining = d - p;
    const t = T[p], f = F[p], sl = S[p];
    const hHere = Math.max(tsT[t * 495 + sl], fsT[f * 495 + sl], tfT[t * 2048 + f], coD[cpRankAt[p]]);
    // Total-length prune: the finished solution has at least p + hHere
    // moves (the merged remainder still has to reach G1 and fix the corners).
    if (p + hHere >= best) { childCount[p] = 0; return; }
    const cM = childM[p], cT = childT[p], cF = childF[p], cS = childS[p], cC = childC[p];
    let cnt = 0;
    const t18 = t * 18, f18 = f * 18, s18 = sl * 18, c18 = cpRankAt[p] * 18;
    const rem1 = remaining - 1;
    const cdLimit = best - p - 1; // prune child when cornerDist >= cdLimit
    const moves = MOVES_AFTER[PF[p] + 1];
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const nt = twM[t18 + m];
      const nf = flM[f18 + m];
      const ns = slM[s18 + m];
      if (tsT[nt * 495 + ns] > rem1) continue;
      if (fsT[nf * 495 + ns] > rem1) continue;
      if (tfT[nt * 2048 + nf] > rem1) continue;
      const ncpR = cmF[c18 + m];
      if (coD[ncpR] >= cdLimit) continue;
      cM[cnt] = m; cT[cnt] = nt; cF[cnt] = nf; cS[cnt] = ns; cC[cnt] = ncpR;
      cnt++;
    }
    childCount[p] = cnt;
    childIdx[p] = 0;
  }

  let batch = [];
  function leaf() {
    nodes++;
    if (T[d] !== 0 || F[d] !== 0 || S[d] !== SLICE_GOAL) return;
    const cpR = cpRankAt[d];
    const udR = permRankAt(epAt[d], 0, 8);
    const spR = permRankAt([epAt[d][8] - 8, epAt[d][9] - 8, epAt[d][10] - 8, epAt[d][11] - 8], 0, 4);
    const lb2 = phase2LowerBound(cpR, udR, spR);
    if (d + lb2 - 2 >= best) return;
    const lastFace = d > 0 ? Math.floor(moveAt[d] / 3) : 0;
    const key = ((cpR * 40320 + udR) * 24 + spR) * 6 + lastFace;
    if (seenStates.has(key)) return;
    seenStates.add(key);
    const p1 = [];
    for (let p = 1; p <= d; p++) p1.push(moveAt[p]);
    batch.push([lb2, cpR, udR, spR, p1]);
    if (batch.length >= BATCH_SIZE) {
      processBatch(batch, d);
      batch = [];
    }
  }

  if (d === 0) { leaf(); if (batch.length > 0) processBatch(batch, d); return; }
  genChildren(0);
  let ply = 0;
  while (ply >= 0) {
    if (aborted || best <= 14) return;
    if (ply === d) {
      leaf();
      ply--;
      continue;
    }
    if (childIdx[ply] < childCount[ply]) {
      const ci = childIdx[ply]++;
      const m = childM[ply][ci];
      const np = ply + 1;
      T[np] = childT[ply][ci]; F[np] = childF[ply][ci]; S[np] = childS[ply][ci];
      PF[np] = Math.floor(m / 3);
      moveAt[np] = m;
      const b = MOVE_CUBIE[m];
      for (let to = 0; to < 8; to++) cpAt[np][to] = cpAt[ply][b.cp[to]];
      for (let to = 0; to < 12; to++) epAt[np][to] = epAt[ply][b.ep[to]];
      cpRankAt[np] = childC[ply][ci];
      ply = np;
      if (ply < d) genChildren(ply);
    } else {
      ply--;
    }
  }
  if (batch.length > 0 && !aborted) processBatch(batch, d);
}


// Fast incumbent: find any solution of at most 22 moves (phase-1 depths
// increasing, phase 2 bounded by the remaining allowance), the way a
// first-solution two-phase solver does. A decent incumbent makes every
// later prune (corner-distance, candidate filter, batch break) far more
// effective, so the enumeration that follows spends its nodes well.
const incPath = [];
function incumbentDFS(t, f, s, depth, prevFace, target) {
  nodes++;
  if (nodes > nodeBudget) { aborted = true; return false; }
  const h = phase1Heuristic(t, f, s);
  if (h > depth) return false;
  if (depth === 0) {
    if (t !== 0 || f !== 0 || s !== SLICE_GOAL) return false;
    let c2 = startCubie;
    for (const m of incPath) c2 = applyMoveCubie(c2, m);
    const cpR = permRank(c2.cp);
    const udR = permRank(c2.ep.slice(0, 8));
    const spR = permRank([c2.ep[8] - 8, c2.ep[9] - 8, c2.ep[10] - 8, c2.ep[11] - 8]);
    const d = incPath.length;
    const prefFace = d > 0 ? FACE_OF[incPath[d - 1]] : -1;
    const p2 = solvePhase2(cpR, udR, spR, target - d + 2, prefFace);
    if (p2 === null) return false;
    const merged = mergeMoves(incPath.concat(p2));
    if (merged.length > target) return false;
    best = merged.length;
    bestSol = merged;
    return true;
  }
  if (h === 0) return false;
  const moves = MOVES_AFTER[prevFace + 1];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    const nt = twistMove[t * 18 + m];
    const nf = flipMove[f * 18 + m];
    const ns = sliceMove[s * 18 + m];
    if (phase1Heuristic(nt, nf, ns) > depth - 1) continue;
    incPath.push(m);
    if (incumbentDFS(nt, nf, ns, depth - 1, FACE_OF[m], target)) return true;
    incPath.pop();
    if (aborted) return false;
  }
  return false;
}

function findIncumbent(t0, f0, s0, lb0) {
  if (best <= 22) return;
  const target = 22;
  for (let d = lb0; d <= 12; d++) {
    incPath.length = 0;
    if (incumbentDFS(t0, f0, s0, d, -1, target)) return;
    if (aborted) return;
  }
}

function searchTwoPhase(cubie, budget) {
  startCubie = cubie;
  nodes = 0;
  nodeBudget = budget;
  aborted = false;
  const t0 = twistOf(cubie.co), f0 = flipOf(cubie.eo), s0 = sliceOf(cubie.ep);
  const lb0 = phase1Heuristic(t0, f0, s0);
  findIncumbent(t0, f0, s0, lb0);
  if (aborted) return;
  for (let d = lb0; d <= 12; d++) {
    if (d - 2 >= best) break;
    if (best <= 14) break; // 14 is the lowest par; cannot score higher
    if (d === 12 && best < 19) break;
    enumeratePhase1(t0, f0, s0, d);
    if (aborted) break;
  }
}

// ---------------------------------------------------------------------------
// Cube rotations. A rotation relabels the cube (which axis is the phase-1
// slice axis, and the orientation around it), giving the two-phase search a
// genuinely different decomposition to work with. Rotations are built from
// facelet coordinates: each facelet has a cubie position (x,y,z) in
// {-1,0,1}^3 (x toward R, y toward U, z toward F) and an outward normal.
// The 24 proper rotations are the signed permutation matrices of
// determinant +1 in this right-handed frame.
// ---------------------------------------------------------------------------

function cubieToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  }
  return out.join('');
}

const FACELET_POS = []; // [x,y,z] per facelet
const FACELET_NORMAL = []; // [x,y,z] unit normal per facelet
{
  const push = (x, y, z, nx, ny, nz) => { FACELET_POS.push([x, y, z]); FACELET_NORMAL.push([nx, ny, nz]); };
  for (let i = 0; i < 9; i++) push((i % 3) - 1, 1, Math.floor(i / 3) - 1, 0, 1, 0); // U: row B->F, col L->R
  for (let i = 0; i < 9; i++) push(1, 1 - Math.floor(i / 3), 1 - (i % 3), 1, 0, 0); // R: col F->B
  for (let i = 0; i < 9; i++) push((i % 3) - 1, 1 - Math.floor(i / 3), 1, 0, 0, 1); // F
  for (let i = 0; i < 9; i++) push((i % 3) - 1, -1, 1 - Math.floor(i / 3), 0, -1, 0); // D: row F->B
  for (let i = 0; i < 9; i++) push(-1, 1 - Math.floor(i / 3), (i % 3) - 1, -1, 0, 0); // L: col B->F
  for (let i = 0; i < 9; i++) push(1 - (i % 3), 1 - Math.floor(i / 3), -1, 0, 0, -1); // B: col R->L
}
const FACELET_BY_POS_NORMAL = new Map();
for (let i = 0; i < 54; i++) {
  FACELET_BY_POS_NORMAL.set(FACELET_POS[i].join(',') + '|' + FACELET_NORMAL[i].join(','), i);
}
const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]]; // U R F D L B

function rotationFromMatrix(M) {
  // M rows: image of basis vectors e_x, e_y, e_z as columns conceptually;
  // here M is given as [imgX, imgY, imgZ], each a 3-vector: M*v = v0*imgX + v1*imgY + v2*imgZ.
  const apply = (v) => [
    v[0] * M[0][0] + v[1] * M[1][0] + v[2] * M[2][0],
    v[0] * M[0][1] + v[1] * M[1][1] + v[2] * M[2][1],
    v[0] * M[0][2] + v[1] * M[1][2] + v[2] * M[2][2],
  ];
  const perm = new Array(54); // rotatedString[perm[i]] = originalString[i]
  for (let i = 0; i < 54; i++) {
    const p = apply(FACELET_POS[i]);
    const n = apply(FACELET_NORMAL[i]);
    perm[i] = FACELET_BY_POS_NORMAL.get(p.join(',') + '|' + n.join(','));
  }
  // Face map: a move on face f' in the rotated frame is a move on the
  // original face whose normal maps to f' 's normal.
  const faceMap = new Array(6);
  for (let f = 0; f < 6; f++) {
    const img = apply(FACE_NORMAL[f]);
    faceMap[FACE_NORMAL.findIndex((n) => n[0] === img[0] && n[1] === img[1] && n[2] === img[2])] = f;
  }
  return { perm, faceMap };
}

// The rotations used: the six orientations of the phase-1 slice axis
// (identity, U axis taken to R, F, D, L and B).
const ROTATIONS = [
  rotationFromMatrix([[1, 0, 0], [0, 1, 0], [0, 0, 1]]),
  rotationFromMatrix([[0, -1, 0], [1, 0, 0], [0, 0, 1]]), // U axis -> R axis
  rotationFromMatrix([[1, 0, 0], [0, 0, 1], [0, -1, 0]]), // U axis -> F axis
  rotationFromMatrix([[-1, 0, 0], [0, -1, 0], [0, 0, 1]]), // U axis -> D axis (flipped)
  rotationFromMatrix([[0, 1, 0], [-1, 0, 0], [0, 0, 1]]), // U axis -> L axis
  rotationFromMatrix([[1, 0, 0], [0, 0, -1], [0, 1, 0]]), // U axis -> B axis
];

function rotateCubie(cubie, rot) {
  const s = cubieToFacelets(cubie);
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[rot.perm[i]] = s[i];
  // The rotation moved the centres; rename colours so each centre again
  // names its own face. The result is the original cube conjugated by the
  // rotation, in the standard fixed-centre representation.
  const rename = {};
  for (let f = 0; f < 6; f++) rename[out[9 * f + 4]] = FACES[f];
  return cubieFromFacelets(out.map((ch) => rename[ch]).join(''));
}

function invertMoves(moves) {
  return moves.slice().reverse().map((m) => {
    const face = Math.floor(m / 3), power = m % 3;
    return face * 3 + (power === 1 ? 1 : 2 - power);
  });
}

function solveCube(cubie) {
  best = Infinity;
  bestSol = null;
  let cubeNodes = 0;
  for (const rot of ROTATIONS) {
    const rotated = rotateCubie(cubie, rot);
    for (const useInverse of [false, true]) {
      if (best <= 14) break;
      const target = useInverse ? inverseCubie(rotated) : rotated;
      const keepBest = best, keepSol = bestSol;
      const variantBudget = Math.min(NODE_BUDGET_VARIANT, NODE_BUDGET_CUBE - cubeNodes);
      if (variantBudget <= 0) break;
      searchTwoPhase(target, variantBudget);
      cubeNodes += nodes;
      if (bestSol !== null && bestSol !== keepSol) {
        let sol = useInverse ? invertMoves(bestSol) : bestSol;
        sol = sol.map((m) => rot.faceMap[Math.floor(m / 3)] * 3 + (m % 3));
        bestSol = mergeMoves(sol);
        best = bestSol.length;
      } else {
        best = keepBest;
        bestSol = keepSol;
      }
    }
    if (best <= 14) break;
  }
  return bestSol === null ? [] : bestSol;
}

// ---------------------------------------------------------------------------
// Entry point.
// ---------------------------------------------------------------------------

const moveName = (m) => FACES[Math.floor(m / 3)] + ['', '2', "'"][m % 3];

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

initTables();
for (const id of readdirSync(I).sort()) {
  let text = '\n';
  try {
    const cube = cubieFromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube !== null) {
      text = solveCube(cube).map(moveName).join(' ') + '\n';
    }
  } catch {
    text = '\n';
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), text);
}
