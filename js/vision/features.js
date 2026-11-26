// Turns one board square (RGBA pixels) into a small description of the piece
// on it: whether it's empty, its silhouette shape (scale-normalized) and how
// bright the piece is (to tell white from black).

export const S = 40; // sampled square size in px
export const F = 24; // silhouette feature size (F x F)
const INSET = 2;     // ignore a thin border (grid lines, slight misalignment)
const N = S - 2 * INSET;
const CORNER = 7;    // ignore corner boxes where coordinate labels live
const EMPTY_FRAC = 0.05;

/**
 * @param {Uint8ClampedArray} data RGBA buffer
 * @param {number} stride width of the buffer in px
 * @param {number} ox,oy top-left of the S x S square inside the buffer
 */
export function squareFeature(data, stride, ox, oy) {
  // 1. background colour = per-channel median of the outer ring
  const ring = [[], [], []];
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      if (x > 1 && y > 1 && x < N - 2 && y < N - 2) continue;
      const j = ((oy + INSET + y) * stride + ox + INSET + x) * 4;
      ring[0].push(data[j]);
      ring[1].push(data[j + 1]);
      ring[2].push(data[j + 2]);
    }
  const bg = ring.map(median);

  // 2. foreground = clearly different from background
  const fg = new Uint8Array(N * N);
  const lum = new Float32Array(N * N);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const j = ((oy + INSET + y) * stride + ox + INSET + x) * 4;
      const r = data[j], g = data[j + 1], b = data[j + 2];
      lum[y * N + x] = 0.299 * r + 0.587 * g + 0.114 * b;
      const d = Math.abs(r - bg[0]) + Math.abs(g - bg[1]) + Math.abs(b - bg[2]);
      const inCorner =
        (x < CORNER || x >= N - CORNER) && (y < CORNER || y >= N - CORNER);
      fg[y * N + x] = d > 60 && !inCorner ? 1 : 0;
    }

  // 3. fill holes so hollow/outlined pieces become solid silhouettes
  const solid = fillHoles(fg, N);

  let count = 0, minX = N, minY = N, maxX = -1, maxY = -1;
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++)
      if (solid[y * N + x]) {
        count++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
  const frac = count / (N * N);
  if (frac < EMPTY_FRAC || maxX < 0) {
    return { empty: true, frac, shape: null, aspect: 0, hist: null };
  }

  // 4. scale-normalized silhouette, centred in an F x F grid
  const bw = maxX - minX + 1, bh = maxY - minY + 1;
  const shape = blur(normalizeShape(solid, N, minX, minY, bw, bh));

  // 5. brightness histogram of the piece's interior (outline stripped by
  //    shrinking the silhouette). Colour is decided per board in scan.js,
  //    because "bright" depends on the piece set.
  let mask = erode(solid, N);
  let n = 0;
  for (let i = 0; i < mask.length; i++) n += mask[i];
  if (n < 12) mask = solid; // tiny piece: use everything
  const hist = new Float32Array(32);
  let total = 0;
  for (let i = 0; i < mask.length; i++)
    if (mask[i]) {
      hist[Math.min(31, lum[i] >> 3)]++;
      total++;
    }
  for (let i = 0; i < 32; i++) hist[i] /= total;

  return { empty: false, frac, shape, aspect: bw / bh, hist };
}

/** Distance between two non-empty features (0 = identical). */
export function shapeDistance(a, b) {
  let d = 0;
  const sa = a.shape, sb = b.shape;
  for (let i = 0; i < sa.length; i++) d += Math.abs(sa[i] - sb[i]);
  return d / sa.length + 0.3 * Math.abs(a.aspect - b.aspect);
}

// ---- encoding for storage (one hex digit per cell) ----

export function encodeShape(shape) {
  let s = '';
  for (let i = 0; i < shape.length; i++) s += Math.round(shape[i] * 15).toString(16);
  return s;
}

export function decodeShape(str) {
  const out = new Float32Array(F * F);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(str[i], 16) / 15;
  return out;
}

// ---------------------------------------------------------------------------

function normalizeShape(mask, n, minX, minY, bw, bh) {
  const out = new Float32Array(F * F);
  const scale = (F - 2) / Math.max(bw, bh); // leave a 1-cell margin
  const offX = (F - bw * scale) / 2;
  const offY = (F - bh * scale) / 2;
  const SS = 3; // supersampling per output cell
  for (let ty = 0; ty < F; ty++)
    for (let tx = 0; tx < F; tx++) {
      let hit = 0;
      for (let sy = 0; sy < SS; sy++)
        for (let sx = 0; sx < SS; sx++) {
          const fx = (tx + (sx + 0.5) / SS - offX) / scale + minX;
          const fy = (ty + (sy + 0.5) / SS - offY) / scale + minY;
          const ix = Math.floor(fx), iy = Math.floor(fy);
          if (ix >= minX && iy >= minY && ix < minX + bw && iy < minY + bh && mask[iy * n + ix]) hit++;
        }
      out[ty * F + tx] = hit / (SS * SS);
    }
  return out;
}

function fillHoles(fg, n) {
  // flood-fill background from the border; whatever isn't reached is the piece
  const outside = new Uint8Array(n * n);
  const stack = [];
  const push = (x, y) => {
    const i = y * n + x;
    if (!fg[i] && !outside[i]) {
      outside[i] = 1;
      stack.push(i);
    }
  };
  for (let i = 0; i < n; i++) {
    push(i, 0);
    push(i, n - 1);
    push(0, i);
    push(n - 1, i);
  }
  while (stack.length) {
    const i = stack.pop();
    const x = i % n, y = (i / n) | 0;
    if (x > 0) push(x - 1, y);
    if (x < n - 1) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y < n - 1) push(x, y + 1);
  }
  const solid = new Uint8Array(n * n);
  for (let i = 0; i < solid.length; i++) solid[i] = outside[i] ? 0 : 1;
  return solid;
}

function erode(m, n) {
  const out = new Uint8Array(n * n);
  for (let y = 1; y < n - 1; y++)
    for (let x = 1; x < n - 1; x++) {
      const i = y * n + x;
      out[i] = m[i] && m[i - 1] && m[i + 1] && m[i - n] && m[i + n] ? 1 : 0;
    }
  return out;
}

function blur(a) {
  // 3x3 box blur: makes the comparison tolerant to 1-cell misalignments
  const out = new Float32Array(F * F);
  for (let y = 0; y < F; y++)
    for (let x = 0; x < F; x++) {
      let s = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= F || yy >= F) continue;
          s += a[yy * F + xx];
          n++;
        }
      out[y * F + x] = s / n;
    }
  return out;
}

/** Horizontally mirrored copy of a shape. */
export function mirrorShape(a) {
  const out = new Float32Array(F * F);
  for (let y = 0; y < F; y++) for (let x = 0; x < F; x++) out[y * F + x] = a[y * F + (F - 1 - x)];
  return out;
}

function median(arr) {
  if (!arr.length) return 0;
  const a = Array.from(arr).sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
