// Screenshot -> board position.
//
//   const result = await scanImage(bitmap);            // auto-detect the board
//   const result = await scanImage(bitmap, { rect });  // user-drawn board outline
//
// result.cells is in DISPLAY order (as seen in the image, top-left first);
// each cell is { piece: 'wK' | 'bp' ... | null, conf: 0..1, feature }.
// result.flipped says whether Black appears to be at the bottom.

import { detectBoard } from './detect.js';
import { S, squareFeature, shapeDistance, ringColor } from './features.js';
import { builtinTemplates, learnedTemplates } from './templates.js';

const TYPES = ['K', 'Q', 'R', 'B', 'N', 'P'];
const K_NEAREST = 5;

export async function scanImage(
  source,
  { rect = null, excludeSet = null, useLearned = true, extraTemplates = [] } = {}
) {
  const detected = rect ? null : detectBoard(source);
  rect ??= detected;
  if (!rect) return null;

  const templates = (await builtinTemplates())
    .filter((t) => t.set !== excludeSet)
    .concat(useLearned ? learnedTemplates() : [], extraTemplates);

  // sample the board into an 8S x 8S canvas
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 8 * S;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, rect.x, rect.y, rect.w, rect.h, 0, 0, 8 * S, 8 * S);
  const { data } = ctx.getImageData(0, 0, 8 * S, 8 * S);

  // the board's two square colours (median per checker parity); labels on
  // a square are drawn in the other parity's colour
  const parity = [[[], [], []], [[], [], []]];
  for (let r = 0; r < 8; r++)
    for (let c = 0; c < 8; c++) {
      const col = ringColor(data, 8 * S, c * S, r * S);
      for (let k = 0; k < 3; k++) parity[(r + c) % 2][k].push(col[k]);
    }
  const squareColor = parity.map((p) => p.map(median));

  const cells = [];
  for (let r = 0; r < 8; r++)
    for (let c = 0; c < 8; c++) {
      // labels only ever sit on the outer files/ranks, against the edge
      const sides = { left: c === 0, right: c === 7, top: r === 0, bottom: r === 7 };
      const label = { color: squareColor[1 - ((r + c) % 2)], sides };
      const feature = squareFeature(data, 8 * S, c * S, r * S, false, label);
      const cell = { row: r, col: c, feature, piece: null, conf: 1, votes: null };
      if (!feature.empty) {
        cell.votes = vote(feature, templates);
        cell.type = bestType(cell.votes);
        cell.conf = confidence(cell.votes);
      } else {
        // squares close to the empty threshold are uncertain
        cell.conf = Math.min(1, 1 - feature.frac / 0.05 + 0.4);
      }
      cells.push(cell);
    }

  assignColors(cells);
  const flipped = guessFlipped(cells);
  applyBoardRules(cells);

  for (const cell of cells) {
    cell.piece = cell.type ? cell.color + (cell.type === 'P' ? 'P' : cell.type) : null;
  }

  return {
    rect,
    detectConfidence: detected ? detected.confidence : null,
    cells,
    flipped,
  };
}

// ---- classification ----

function vote(feature, templates) {
  // k nearest templates, weighted by closeness
  const best = [];
  for (const t of templates) {
    const d = shapeDistance(feature, t);
    if (best.length < K_NEAREST || d < best[best.length - 1].d) {
      best.push({ d, type: t.type });
      best.sort((a, b) => a.d - b.d);
      if (best.length > K_NEAREST) best.pop();
    }
  }
  const votes = Object.fromEntries(TYPES.map((t) => [t, 0]));
  for (const b of best) votes[b.type] += 1 / (b.d + 0.02);
  return votes;
}

function bestType(votes, exclude = []) {
  let bt = null, bv = -1;
  for (const t of TYPES) if (!exclude.includes(t) && votes[t] > bv) [bt, bv] = [t, votes[t]];
  return bt;
}

function confidence(votes) {
  const v = TYPES.map((t) => votes[t]).sort((a, b) => b - a);
  const total = v.reduce((s, x) => s + x, 0) || 1;
  return (v[0] - v[1]) / total; // margin between best and runner-up
}

// White vs black.
// 1. Find one brightness threshold separating "light" from "dark" pixels
//    across all pieces on this board (Otsu's method on the pooled histogram).
// 2. For each piece, measure how much of its interior is light.
// 3. Split those fractions into two groups (1-D 2-means).
// This copes with outline-heavy white pieces and black pieces with light
// detail lines, which fool a simple average/median.
function assignColors(cells) {
  const occ = cells.filter((c) => c.type);
  if (!occ.length) return;
  const pooled = new Float32Array(32);
  for (const c of occ) for (let i = 0; i < 32; i++) pooled[i] += c.feature.hist[i];
  const t = otsu(pooled);

  const fr = occ.map((c) => {
    let s = 0;
    for (let i = t; i < 32; i++) s += c.feature.hist[i];
    return s;
  });
  let lo = Math.min(...fr), hi = Math.max(...fr);
  if (hi - lo < 0.15) {
    for (let k = 0; k < occ.length; k++) occ[k].color = fr[k] > 0.5 ? 'w' : 'b';
    return;
  }
  for (let it = 0; it < 15; it++) {
    const mid = (lo + hi) / 2;
    const a = fr.filter((v) => v <= mid), b = fr.filter((v) => v > mid);
    if (!a.length || !b.length) break;
    lo = a.reduce((s, x) => s + x, 0) / a.length;
    hi = b.reduce((s, x) => s + x, 0) / b.length;
  }
  const mid = (lo + hi) / 2;
  for (let k = 0; k < occ.length; k++) occ[k].color = fr[k] > mid ? 'w' : 'b';
}

// Otsu threshold (bin index) for a histogram.
function otsu(hist) {
  const n = hist.length;
  let total = 0, sumAll = 0;
  for (let i = 0; i < n; i++) {
    total += hist[i];
    sumAll += i * hist[i];
  }
  let wB = 0, sumB = 0, best = 0, bestT = n >> 1;
  for (let t = 1; t < n; t++) {
    wB += hist[t - 1];
    sumB += (t - 1) * hist[t - 1];
    const wF = total - wB;
    if (wB === 0 || wF === 0) continue;
    const mB = sumB / wB, mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) {
      best = between;
      bestT = t;
    }
  }
  return bestT;
}

// If white pieces sit higher in the image than black ones, black is at the bottom.
function guessFlipped(cells) {
  const avg = (color) => {
    const rs = cells.filter((c) => c.color === color && c.type).map((c) => c.row);
    return rs.length ? rs.reduce((s, x) => s + x, 0) / rs.length : 3.5;
  };
  // pawns are the strongest hint: white pawns move up the board
  const pawnAvg = (color) => {
    const rs = cells.filter((c) => c.color === color && c.type === 'P').map((c) => c.row);
    return rs.length ? rs.reduce((s, x) => s + x, 0) / rs.length : null;
  };
  const wp = pawnAvg('w'), bp = pawnAvg('b');
  if (wp !== null && bp !== null && Math.abs(wp - bp) > 0.5) return wp < bp;
  return avg('w') < avg('b');
}

// Chess sanity rules: exactly one king per side, no pawns on the back ranks.
function applyBoardRules(cells) {
  for (const cell of cells) {
    if (cell.type === 'P' && (cell.row === 0 || cell.row === 7)) {
      cell.type = bestType(cell.votes, ['P', 'K']);
      cell.conf = Math.min(cell.conf, 0.2);
    }
  }
  for (const color of ['w', 'b']) {
    const mine = cells.filter((c) => c.type && c.color === color);
    const kingScore = (c) => c.votes.K / TYPES.reduce((s, t) => s + c.votes[t], 0);
    const kings = mine.filter((c) => c.type === 'K').sort((a, b) => kingScore(b) - kingScore(a));
    // too many kings: keep the most king-like one
    for (const extra of kings.slice(1)) {
      extra.type = bestType(extra.votes, ['K']);
      extra.conf = Math.min(extra.conf, 0.2);
    }
    // no king: promote the most king-like piece (not a pawn)
    if (!kings.length) {
      const cand = mine
        .filter((c) => c.type !== 'P' || (c.row !== 0 && c.row !== 7))
        .sort((a, b) => kingScore(b) - kingScore(a))[0];
      if (cand) {
        cand.type = 'K';
        cand.conf = Math.min(cand.conf, 0.2);
      }
    }
  }
}

function median(arr) {
  const a = [...arr].sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// ---- FEN helpers ----

/**
 * Build a FEN from display-order cells.
 * @param {(string|null)[]} pieces 64 entries like 'wK', 'bP' or null, display order
 * @param {boolean} flipped black at the bottom of the display
 */
export function piecesToPlacement(pieces, flipped) {
  const rows = [];
  for (let rank = 7; rank >= 0; rank--) {
    let row = '', empty = 0;
    for (let file = 0; file < 8; file++) {
      const p = pieces[displayIndex(file, rank, flipped)];
      if (!p) {
        empty++;
        continue;
      }
      if (empty) {
        row += empty;
        empty = 0;
      }
      row += p[0] === 'w' ? p[1].toUpperCase() : p[1].toLowerCase();
    }
    if (empty) row += empty;
    rows.push(row);
  }
  return rows.join('/');
}

/** Index into display-order cells for a board square (file 0=a, rank 0=1). */
export function displayIndex(file, rank, flipped) {
  const row = flipped ? rank : 7 - rank;
  const col = flipped ? 7 - file : file;
  return row * 8 + col;
}

/** Castling rights implied by kings/rooks still on their home squares. */
export function inferCastling(pieces, flipped) {
  const at = (sq) => pieces[displayIndex(sq.charCodeAt(0) - 97, +sq[1] - 1, flipped)];
  let s = '';
  if (at('e1') === 'wK') {
    if (at('h1') === 'wR') s += 'K';
    if (at('a1') === 'wR') s += 'Q';
  }
  if (at('e8') === 'bK') {
    if (at('h8') === 'bR') s += 'k';
    if (at('a8') === 'bR') s += 'q';
  }
  return s || '-';
}
