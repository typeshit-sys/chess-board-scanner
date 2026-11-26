// Reference silhouettes for piece recognition:
//  - built-in: rendered at startup from the bundled lichess SVG sets
//  - learned: squares the user confirmed in the review dialog (saved locally),
//    so recognition improves for the sites/piece styles you actually use.

import { S, squareFeature, encodeShape, decodeShape, shapeDistance, mirrorShape } from './features.js';

export const PIECE_SETS = [
  'cburnett', 'merida', 'chessnut', 'california', 'cardinal', 'maestro',
  'staunty', 'tatiana', 'gioco', 'icpieces', 'fresca', 'mpchess',
];
const TYPES = ['K', 'Q', 'R', 'B', 'N', 'P'];
const BACKGROUNDS = [[240, 217, 181], [181, 136, 99]];

const LEARNED_KEY = 'boardScanner.learned.v1';
const LEARNED_MAX = 1500;

let builtinPromise = null;

/** Built-in templates: [{ type: 'K'|..., set, shape, aspect }] */
export function builtinTemplates() {
  builtinPromise ??= buildBuiltin();
  return builtinPromise;
}

async function buildBuiltin() {
  const out = [];
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  const addFrom = (draw, type, set) => {
    for (const bg of BACKGROUNDS) {
      ctx.fillStyle = `rgb(${bg})`;
      ctx.fillRect(0, 0, S, S);
      draw();
      const f = squareFeature(ctx.getImageData(0, 0, S, S).data, S, 0, 0);
      if (f.empty) continue;
      out.push({ type, set, shape: f.shape, aspect: f.aspect });
      // some piece styles draw knights facing right
      if (type === 'N') out.push({ type, set, shape: mirrorShape(f.shape), aspect: f.aspect });
    }
  };

  const jobs = [];
  for (const set of PIECE_SETS)
    for (const color of ['w', 'b'])
      for (const type of TYPES)
        jobs.push(loadImage(`vendor/pieces/${set}/${color}${type}.svg`).then((img) => ({ img, set, type })));
  const loaded = await Promise.all(jobs.map((j) => j.catch(() => null)));
  for (const item of loaded) {
    if (!item) continue;
    const pad = S * 0.05;
    addFrom(() => ctx.drawImage(item.img, pad, pad, S - 2 * pad, S - 2 * pad), item.type, item.set);
  }

  return out;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

// ---- learned samples ----

export function learnedTemplates() {
  try {
    const raw = JSON.parse(localStorage.getItem(LEARNED_KEY) || '[]');
    return raw.map((r) => ({ type: r.t, set: 'learned', shape: decodeShape(r.s), aspect: r.a }));
  } catch {
    return [];
  }
}

export function learnedCount() {
  try {
    return JSON.parse(localStorage.getItem(LEARNED_KEY) || '[]').length;
  } catch {
    return 0;
  }
}

/** samples: [{ type, feature }] confirmed by the user */
export function addLearned(samples) {
  let raw;
  try {
    raw = JSON.parse(localStorage.getItem(LEARNED_KEY) || '[]');
  } catch {
    raw = [];
  }
  const existing = raw.map((r) => ({ type: r.t, shape: decodeShape(r.s), aspect: r.a }));
  let added = 0;
  for (const { type, feature } of samples) {
    if (!feature || feature.empty) continue;
    // skip near-duplicates so the library stays varied
    const dup = existing.some((e) => e.type === type && shapeDistance(e, feature) < 0.02);
    if (dup) continue;
    existing.push({ type, shape: feature.shape, aspect: feature.aspect });
    raw.push({ t: type, s: encodeShape(feature.shape), a: +feature.aspect.toFixed(3) });
    added++;
  }
  if (raw.length > LEARNED_MAX) raw = raw.slice(raw.length - LEARNED_MAX);
  try {
    localStorage.setItem(LEARNED_KEY, JSON.stringify(raw));
  } catch {
    /* storage full or blocked: learning just doesn't persist */
  }
  return added;
}

export function clearLearned() {
  try {
    localStorage.removeItem(LEARNED_KEY);
  } catch {
    /* ignore */
  }
}
