// Finds an axis-aligned 8x8 chessboard in a screenshot.
//
// Idea: the 7 inner grid lines of a board are columns (and rows) where the
// brightness flips back and forth between light and dark squares, so the
// gradient along that line is strongly positive in some places and strongly
// negative in others. We build a "line strength" profile per column/row,
// search for 7 evenly spaced peaks, and finally score candidates by how well
// the squares alternate light/dark.

const MAX_DIM = 1000; // work on a downscaled copy for speed

/**
 * @param {CanvasImageSource & {width:number,height:number}} source
 * @returns {{ x:number, y:number, w:number, h:number, confidence:number } | null}
 *          rectangle in source pixel coordinates
 */
export function detectBoard(source) {
  const srcW = source.width, srcH = source.height;
  const scale = Math.min(1, MAX_DIM / Math.max(srcW, srcH));
  const W = Math.max(16, Math.round(srcW * scale));
  const H = Math.max(16, Math.round(srcH * scale));

  const canvas = makeCanvas(W, H);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, W, H);
  const { data } = ctx.getImageData(0, 0, W, H);

  const L = new Float32Array(W * H);
  for (let i = 0, j = 0; i < L.length; i++, j += 4) {
    L[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
  }

  const grads = buildGradientSums(L, W, H);
  const minS = Math.max(8, Math.floor(Math.min(W, H) / 80)); // boards >= ~1/10 of the screen
  const result = searchGrid(L, W, H, grads, minS);
  if (!result) return null;

  return {
    x: result.x / scale,
    y: result.y / scale,
    w: (8 * result.sx) / scale,
    h: (8 * result.sy) / scale,
    confidence: result.checker,
  };
}

// ---------------------------------------------------------------------------

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

// Prefix sums of positive/negative gradients so we can build a profile over
// any sub-range of rows/columns in O(length).
function buildGradientSums(L, W, H) {
  // X gradients: value at (x, y) is L[y][x] - L[y][x-1] (boundary at column x)
  const xPos = new Float32Array((H + 1) * W);
  const xNeg = new Float32Array((H + 1) * W);
  for (let y = 0; y < H; y++) {
    const row = y * W, cur = (y + 1) * W, prev = y * W;
    for (let x = 0; x < W; x++) {
      const g = x > 0 ? L[row + x] - L[row + x - 1] : 0;
      xPos[cur + x] = xPos[prev + x] + (g > 0 ? g : 0);
      xNeg[cur + x] = xNeg[prev + x] + (g < 0 ? -g : 0);
    }
  }
  // Y gradients: value at (x, y) is L[y][x] - L[y-1][x] (boundary at row y)
  const yPos = new Float32Array((W + 1) * H);
  const yNeg = new Float32Array((W + 1) * H);
  for (let x = 0; x < W; x++) {
    const cur = (x + 1) * H, prev = x * H;
    for (let y = 0; y < H; y++) {
      const g = y > 0 ? L[y * W + x] - L[(y - 1) * W + x] : 0;
      yPos[cur + y] = yPos[prev + y] + (g > 0 ? g : 0);
      yNeg[cur + y] = yNeg[prev + y] + (g < 0 ? -g : 0);
    }
  }
  return { xPos, xNeg, yPos, yNeg };
}

// Line-strength profile for column boundaries, using only rows [r0, r1).
function profileX(g, W, H, r0, r1) {
  r0 = clamp(Math.round(r0), 0, H);
  r1 = clamp(Math.round(r1), r0, H);
  const p = new Float32Array(W);
  const n = Math.max(1, r1 - r0);
  for (let x = 0; x < W; x++) {
    const pos = g.xPos[r1 * W + x] - g.xPos[r0 * W + x];
    const neg = g.xNeg[r1 * W + x] - g.xNeg[r0 * W + x];
    p[x] = Math.sqrt(pos * neg) / n;
  }
  return p;
}

// Line-strength profile for row boundaries, using only columns [c0, c1).
function profileY(g, W, H, c0, c1) {
  c0 = clamp(Math.round(c0), 0, W);
  c1 = clamp(Math.round(c1), c0, W);
  const p = new Float32Array(H);
  const n = Math.max(1, c1 - c0);
  for (let y = 0; y < H; y++) {
    const pos = g.yPos[c1 * H + y] - g.yPos[c0 * H + y];
    const neg = g.yNeg[c1 * H + y] - g.yNeg[c0 * H + y];
    p[y] = Math.sqrt(pos * neg) / n;
  }
  return p;
}

// Best placements of 7 evenly spaced inner lines in a 1-D profile.
// Returns up to `topN` non-overlapping candidates: { start, s, score }.
function findLines(prof, minS, topN = 1, sRange = null, x0Range = null) {
  const len = prof.length;
  const at = (p) => {
    const r = Math.round(p);
    return r >= 0 && r < len ? prof[r] : 0;
  };
  const peak = (p) => {
    const r = Math.round(p);
    let m = 0;
    for (let d = -1; d <= 1; d++) if (r + d >= 0 && r + d < len && prof[r + d] > m) m = prof[r + d];
    return m;
  };

  const lo = sRange ? Math.max(minS, sRange[0]) : minS;
  const hi = sRange ? Math.min(len / 8, sRange[1]) : len / 8;
  // coarse steps for the open search, fine steps when refining a known size
  const step = sRange ? 0.25 : 0.5;
  const cands = [];
  const row = new Float32Array(len + 2);
  for (let s = lo; s <= hi; s += step) {
    const half = s / 2;
    const n = Math.floor(len + 1 - 8 * s) + 1;
    const from = x0Range ? Math.max(0, Math.floor(x0Range[0])) : 0;
    const to = x0Range ? Math.min(n, Math.ceil(x0Range[1]) + 1) : n;
    row.fill(0);
    for (let x0 = from; x0 < to; x0++) {
      // all 9 lines, including the outer edges; with only the 7 inner lines
      // a grid shifted by one square (using an edge as a line) scores equally
      let sc = 0;
      for (let k = 0; k <= 8; k++) {
        const p = x0 + k * s;
        sc += peak(p) - 0.5 * (at(p - half) + at(p + half));
      }
      row[x0] = sc;
    }
    // keep only local maxima along x0 to limit memory
    for (let x0 = from; x0 < to; x0++) {
      const v = row[x0];
      if (v > 0 && (x0 === from || v >= row[x0 - 1]) && (x0 === to - 1 || v >= row[x0 + 1])) cands.push(v, x0, s);
    }
  }
  // pick top candidates with non-maximum suppression
  const out = [];
  const used = new Uint8Array(cands.length / 3);
  for (let n = 0; n < topN; n++) {
    let bi = -1, bs = -Infinity;
    for (let i = 0; i < used.length; i++) {
      if (!used[i] && cands[i * 3] > bs) {
        bs = cands[i * 3];
        bi = i;
      }
    }
    if (bi < 0 || bs <= 0) break;
    const c = { score: bs, start: cands[bi * 3 + 1], s: cands[bi * 3 + 2] };
    out.push(c);
    for (let i = 0; i < used.length; i++) {
      const st = cands[i * 3 + 1], s = cands[i * 3 + 2];
      // suppress candidates whose board overlaps this one a lot
      const ov = Math.min(st + 8 * s, c.start + 8 * c.s) - Math.max(st, c.start);
      if (ov > 0.5 * Math.min(8 * s, 8 * c.s)) used[i] = 1;
    }
  }
  return out;
}

// How strongly do squares alternate light/dark inside this grid?
function checkerScore(L, W, H, x0, y0, sx, sy) {
  if (x0 < -1 || y0 < -1 || x0 + 8 * sx > W + 1 || y0 + 8 * sy > H + 1) return 0;
  const vals = [[], []];
  const patch = (cx, cy, rx, ry) => {
    let sum = 0, n = 0;
    for (let y = Math.round(cy - ry); y <= Math.round(cy + ry); y++)
      for (let x = Math.round(cx - rx); x <= Math.round(cx + rx); x++) {
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        sum += L[y * W + x];
        n++;
      }
    return n ? sum / n : 0;
  };
  const rx = Math.max(0.5, sx * 0.06), ry = Math.max(0.5, sy * 0.06);
  for (let r = 0; r < 8; r++)
    for (let c = 0; c < 8; c++) {
      const left = x0 + c * sx, top = y0 + r * sy;
      // the four inner corners of the square, where pieces rarely reach
      const ps = [
        patch(left + 0.15 * sx, top + 0.15 * sy, rx, ry),
        patch(left + 0.85 * sx, top + 0.15 * sy, rx, ry),
        patch(left + 0.15 * sx, top + 0.85 * sy, rx, ry),
        patch(left + 0.85 * sx, top + 0.85 * sy, rx, ry),
      ].sort((a, b) => a - b);
      vals[(r + c) % 2].push((ps[1] + ps[2]) / 2);
    }
  const stats = (a) => {
    const m = a.reduce((s, v) => s + v, 0) / a.length;
    const v = a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length;
    return [m, v];
  };
  const [m0, v0] = stats(vals[0]);
  const [m1, v1] = stats(vals[1]);
  return Math.abs(m0 - m1) / (Math.sqrt((v0 + v1) / 2) + 4);
}

function searchGrid(L, W, H, g, minS) {
  const fullX = profileX(g, W, H, 0, H);
  const fullY = profileY(g, W, H, 0, W);
  const xs = findLines(fullX, minS, 3);
  const ys = findLines(fullY, minS, 3);
  const near = (c) => [c.start - c.s, c.start + c.s];
  const sizeNear = (c) => [c.s * 0.85, c.s * 1.18];

  const refine = (xc, yc) => {
    // alternate: restrict each axis to the other's span.
    // First Y pass searches everywhere (we only know X); later passes stay local.
    for (let i = 0; i < 2; i++) {
      const ny = findLines(
        profileY(g, W, H, xc.start, xc.start + 8 * xc.s), minS, 1, sizeNear(xc), i === 0 && !yc ? null : near(yc)
      )[0];
      if (!ny) return null;
      yc = ny;
      const nx = findLines(profileX(g, W, H, yc.start, yc.start + 8 * yc.s), minS, 1, sizeNear(yc), near(xc))[0];
      if (!nx) return null;
      xc = nx;
    }
    return { xc, yc };
  };

  let best = null;
  const consider = (xc, yc) => {
    const r = refine(xc, yc);
    if (!r) return;
    const aspectPenalty = Math.abs(Math.log(r.xc.s / r.yc.s)) > 0.15 ? 0.3 : 1;
    // also try the grid shifted by one square in each direction
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const x = r.xc.start + dx * r.xc.s, y = r.yc.start + dy * r.yc.s;
        const checker = checkerScore(L, W, H, x, y, r.xc.s, r.yc.s);
        const total = checker * aspectPenalty * (dx || dy ? 0.95 : 1);
        if (!best || total > best.total) {
          best = { total, checker, x, y, sx: r.xc.s, sy: r.yc.s };
        }
      }
  };
  for (const xc of xs) consider(xc, null);
  for (const yc of ys) {
    // start from the Y candidate: find X restricted to its rows
    const xc = findLines(profileX(g, W, H, yc.start, yc.start + 8 * yc.s), minS, 1, sizeNear(yc))[0];
    if (xc) consider(xc, yc);
  }
  return best;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}
