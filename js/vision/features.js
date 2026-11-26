// Turns one board square (RGBA pixels) into a small description of the piece
// on it: whether it's empty, its silhouette shape (scale-normalized) and how
// bright the piece is (to tell white from black).

export const S = 40; // sampled square size in px
export const F = 24; // silhouette feature size (F x F)
const INSET = 2;     // ignore a thin border (grid lines, slight misalignment)
const N = S - 2 * INSET;
const EMPTY_FRAC = 0.05;
const LABEL_BOX = Math.round(0.35 * N); // corner zone where labels can sit
const LABEL_TOL = 28;                   // RGB distance to the bg..label colour line

// Euclidean distance from colour p to the line segment between colours a and b.
function segDist(r, g, bl, a, b) {
  const vx = b[0] - a[0], vy = b[1] - a[1], vz = b[2] - a[2];
  const wx = r - a[0], wy = g - a[1], wz = bl - a[2];
  const len2 = vx * vx + vy * vy + vz * vz || 1;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy + wz * vz) / len2));
  const dx = wx - t * vx, dy = wy - t * vy, dz = wz - t * vz;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** Per-channel median colour of a square's outer ring (its background). */
export function ringColor(data, stride, ox, oy) {
  const ring = [[], [], []];
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      if (x > 1 && y > 1 && x < N - 2 && y < N - 2) continue;
      const j = ((oy + INSET + y) * stride + ox + INSET + x) * 4;
      ring[0].push(data[j]);
      ring[1].push(data[j + 1]);
      ring[2].push(data[j + 2]);
    }
  return ring.map(median);
}

/**
 * @param {Uint8ClampedArray} data RGBA buffer
 * @param {number} stride width of the buffer in px
 * @param {number} ox,oy top-left of the S x S square inside the buffer
 * @param {boolean} keepMask also return the silhouette mask (debugging)
 * @param {{color: number[], sides: {left,right,top,bottom: boolean}}|null} label
 *   for squares on the board edge: the colour coordinate labels would have
 *   (the other square colour) and which sides of this square are board edges
 */
export function squareFeature(data, stride, ox, oy, keepMask = false, label = null) {
  // 1. background colour = per-channel median of the outer ring
  const bg = ringColor(data, stride, ox, oy);

  // 2. foreground = clearly different from background
  const fg = new Uint8Array(N * N);
  const lum = new Float32Array(N * N);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const j = ((oy + INSET + y) * stride + ox + INSET + x) * 4;
      const r = data[j], g = data[j + 1], b = data[j + 2];
      lum[y * N + x] = 0.299 * r + 0.587 * g + 0.114 * b;
      const d = Math.abs(r - bg[0]) + Math.abs(g - bg[1]) + Math.abs(b - bg[2]);
      fg[y * N + x] = d > 60 ? 1 : 0;
    }

  // 3. drop coordinate labels (blobs sitting entirely in a corner), then
  //    fill holes so hollow/outlined pieces become solid silhouettes
  if (label) {
    removeEdgeStrips(fg, N, data, stride, ox, oy, label.color);
    if (label.sides.left || label.sides.right || label.sides.top || label.sides.bottom)
      removeLabelColour(fg, data, stride, ox, oy, bg, label);
  }
  removeCornerBlobs(fg, N);
  removeSpecks(fg, N);
  const solid = fillHoles(fg, N);
  if (keepMask) var debugMask = solid;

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

  return { empty: false, frac, shape, aspect: bw / bh, hist, mask: debugMask };
}

// A board outline that is off by a pixel or two leaves a thin strip of the
// neighbouring square along a cell edge. Clear edge rows/columns that are
// mostly the neighbouring square's colour (not a wide piece base).
function removeEdgeStrips(fg, n, data, stride, ox, oy, other) {
  const isStrip = (x, y) => {
    if (!fg[y * n + x]) return 0;
    const j = ((oy + INSET + y) * stride + ox + INSET + x) * 4;
    return Math.hypot(data[j] - other[0], data[j + 1] - other[1], data[j + 2] - other[2]) < 45 ? 1 : 0;
  };
  const rowFrac = (y) => { let s = 0; for (let x = 0; x < n; x++) s += isStrip(x, y); return s / n; };
  const colFrac = (x) => { let s = 0; for (let y = 0; y < n; y++) s += isStrip(x, y); return s / n; };
  const clearRow = (y) => { for (let x = 0; x < n; x++) fg[y * n + x] = 0; };
  const clearCol = (x) => { for (let y = 0; y < n; y++) fg[y * n + x] = 0; };
  const MAX = 4, FULL = 0.7;
  for (let k = 0; k < MAX && rowFrac(k) > FULL; k++) clearRow(k);
  for (let k = 0; k < MAX && rowFrac(n - 1 - k) > FULL; k++) clearRow(n - 1 - k);
  for (let k = 0; k < MAX && colFrac(k) > FULL; k++) clearCol(k);
  for (let k = 0; k < MAX && colFrac(n - 1 - k) > FULL; k++) clearCol(n - 1 - k);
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

// Coordinate labels (rank numbers, file letters) sit in square corners and
// some sites draw them large. Remove every 8-connected blob whose bounding
// box lies entirely inside one corner box; pieces always reach the middle.
const CORNER_BOX = 0.4;
const NEIGHBOURS_4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
function removeCornerBlobs(fg, n) {
  const seen = new Uint8Array(n * n);
  const lim = CORNER_BOX * n;
  const stack = [];
  const blob = [];
  for (let start = 0; start < n * n; start++) {
    if (!fg[start] || seen[start]) continue;
    seen[start] = 1;
    stack.push(start);
    blob.length = 0;
    let minX = n, minY = n, maxX = -1, maxY = -1;
    while (stack.length) {
      const i = stack.pop();
      blob.push(i);
      const x = i % n, y = (i / n) | 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      // 4-connected: a label touching a piece only diagonally stays separate
      for (const [dx, dy] of NEIGHBOURS_4) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= n || yy >= n) continue;
        const j = yy * n + xx;
        if (fg[j] && !seen[j]) {
          seen[j] = 1;
          stack.push(j);
        }
      }
    }
    const left = maxX < lim, right = minX >= n - lim;
    const top = maxY < lim, bottom = minY >= n - lim;
    if ((left || right) && (top || bottom)) for (const i of blob) fg[i] = 0;
  }
}

// Textured squares (wood, marble) and JPEG noise leave small specks that
// would stretch the piece's bounding box. Keep the largest blob (the piece)
// and any blob at least SPECK_KEEP of its size; drop the rest.
const SPECK_KEEP = 0.12;
function removeSpecks(fg, n) {
  const label = new Int32Array(n * n);
  const sizes = [0];
  const stack = [];
  for (let start = 0; start < n * n; start++) {
    if (!fg[start] || label[start]) continue;
    const id = sizes.length;
    let size = 0;
    label[start] = id;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop();
      size++;
      const x = i % n, y = (i / n) | 0;
      // 8-connected here: parts of one piece joined only diagonally stay together
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= n || yy >= n) continue;
          const j = yy * n + xx;
          if (fg[j] && !label[j]) {
            label[j] = id;
            stack.push(j);
          }
        }
    }
    sizes.push(size);
  }
  const biggest = Math.max(...sizes);
  for (let i = 0; i < n * n; i++) if (fg[i] && sizes[label[i]] < SPECK_KEEP * biggest) fg[i] = 0;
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

// Coordinate labels are drawn in the other square's colour. In the corner
// zones, remove pixels of (almost exactly) that colour, plus the anti-aliased
// rim right around them (blends between label and square colour). This works
// even where a label touches a piece. Small holes it leaves inside a light
// piece are refilled by fillHoles.
const LABEL_CORE = 30;
function removeLabelColour(fg, data, stride, ox, oy, bg, { color: alt, sides }) {
  const n = N;
  // labels sit against the board's outer edge: only corners on an edge side
  const inLabelCorner = (x, y) => {
    const l = x < LABEL_BOX, r = x >= n - LABEL_BOX, t = y < LABEL_BOX, b = y >= n - LABEL_BOX;
    return ((l && sides.left) || (r && sides.right)) && (t || b) || ((t && sides.top) || (b && sides.bottom)) && (l || r);
  };
  const core = new Uint8Array(n * n);
  const px = (x, y) => {
    const j = ((oy + INSET + y) * stride + ox + INSET + x) * 4;
    return [data[j], data[j + 1], data[j + 2]];
  };
  let any = 0;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      if (!fg[i] || !inLabelCorner(x, y)) continue;
      const [r, g, b] = px(x, y);
      if (Math.hypot(r - alt[0], g - alt[1], b - alt[2]) < LABEL_CORE) {
        core[i] = 1;
        any = 1;
      }
    }
  if (!any) return;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      if (!fg[i] || !inLabelCorner(x, y)) continue;
      if (core[i]) {
        fg[i] = 0;
        continue;
      }
      let near = 0;
      for (let dy = -2; dy <= 2 && !near; dy++)
        for (let dx = -2; dx <= 2; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < n && yy < n && core[yy * n + xx]) {
            near = 1;
            break;
          }
        }
      if (near) {
        const [r, g, b] = px(x, y);
        if (segDist(r, g, b, bg, alt) < LABEL_TOL) fg[i] = 0;
      }
    }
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
