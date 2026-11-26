// Synthetic accuracy test for the scanner (open test.html).
// For each piece set: render N fake screenshots containing a board in that
// style, then scan them with that set EXCLUDED from the templates
// ("leave-one-set-out"), so the score reflects unseen piece styles.

import { Chess } from '../../vendor/chess.js';
import { scanImage } from './scan.js';
import { PIECE_SETS, builtinTemplates } from './templates.js';

const THEMES = [
  [[240, 217, 181], [181, 136, 99]],  // brown
  [[235, 236, 208], [119, 149, 86]],  // green
  [[222, 227, 230], [140, 162, 173]], // blue
  [[220, 220, 220], [171, 171, 171]], // grey
  [[255, 255, 221], [134, 166, 102]], // light green
];
const PAGE_BGS = ['#ffffff', '#f3f3f3', '#312e2b', '#161512', '#262421'];

export async function runHarness({ perSet = 12, log, seed = 1, verbose = false, only = null, learnTo = false }) {
  const rand = mulberry32(seed);
  await builtinTemplates();
  const sets = PIECE_SETS.filter((s) => !only || only.includes(s));
  const summary = [];
  const confusions = {};

  for (const set of sets) {
    const imgs = await loadSet(set);
    const st = { set, n: 0, detected: 0, squares: 0, squaresOk: 0, boardsOk: 0, orientOk: 0, ms: 0 };
    // simulates the user confirming scans: after each scan its correct
    // pieces become templates for the next scans of this set
    const learned = [];
    const st2 = { squares: 0, squaresOk: 0, boardsOk: 0, detected: 0 };
    for (let i = 0; i < perSet; i++) {
      const sample = makeScreenshot(rand, imgs);
      const src = rand() < 0.5 ? await jpegRoundTrip(sample.canvas, 0.7) : sample.canvas;
      const t0 = performance.now();
      const res = await scanImage(src, { excludeSet: set, useLearned: false, extraTemplates: learnTo ? learned : [] });
      st.ms += performance.now() - t0;
      st.n++;
      if (!res || iou(res.rect, sample.rect) < 0.9) {
        const r = (o) => (o ? [o.x, o.y, o.w, o.h].map((v) => Math.round(v)).join(',') : 'none');
        if (verbose) log(`  miss: truth ${r(sample.rect)}  got ${r(res?.rect)}  conf ${res?.detectConfidence?.toFixed(2)}`);
        continue;
      }
      st.detected++;
      let ok = 0;
      for (let k = 0; k < 64; k++) {
        const truth = sample.pieces[k];
        const got = res.cells[k].piece;
        if (truth === got) ok++;
        else {
          const key = `${truth ?? '--'} -> ${got ?? '--'}`;
          confusions[key] = (confusions[key] || 0) + 1;
        }
      }
      st.squares += 64;
      st.squaresOk += ok;
      if (ok === 64) st.boardsOk++;
      if (res.flipped === sample.flipped) st.orientOk++;
      if (i >= 2) {
        st2.detected++;
        st2.squares += 64;
        st2.squaresOk += ok;
        if (ok === 64) st2.boardsOk++;
      }
      if (learnTo && i < 2) {
        res.cells.forEach((c, k) => {
          const t = sample.pieces[k];
          if (t && !c.feature.empty) learned.push({ type: t[1], set: 'learned', shape: c.feature.shape, aspect: c.feature.aspect });
        });
      }
    }
    summary.push(st);
    log(formatRow(st));
    if (learnTo) {
      st.after = st2;
      const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + '%' : '-');
      log(`            after confirming 2 scans: squares ${pct(st2.squaresOk, st2.squares)}  perfect boards ${pct(st2.boardsOk, st2.detected)}`);
    }
  }

  const tot = summary.reduce(
    (a, s) => {
      for (const k of ['n', 'detected', 'squares', 'squaresOk', 'boardsOk', 'orientOk', 'ms']) a[k] += s[k];
      return a;
    },
    { set: 'TOTAL', n: 0, detected: 0, squares: 0, squaresOk: 0, boardsOk: 0, orientOk: 0, ms: 0 }
  );
  log('-'.repeat(78));
  log(formatRow(tot));
  log('\nMost common mistakes (truth -> predicted):');
  Object.entries(confusions)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .forEach(([k, v]) => log(`  ${k.padEnd(12)} ${v}`));
  return { summary, total: tot, confusions };
}

function formatRow(s) {
  const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + '%' : '-').padStart(7);
  return (
    s.set.padEnd(11) +
    ` detect ${pct(s.detected, s.n)}` +
    `  squares ${pct(s.squaresOk, s.squares)}` +
    `  perfect boards ${pct(s.boardsOk, s.detected)}` +
    `  orientation ${pct(s.orientOk, s.detected)}` +
    `  ${(s.ms / Math.max(1, s.n)).toFixed(0)}ms/scan`
  );
}

// ---- synthetic screenshot ----

function makeScreenshot(rand, imgs) {
  const W = 1280, H = 800;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const pick = (a) => a[Math.floor(rand() * a.length)];

  // page + clutter
  ctx.fillStyle = pick(PAGE_BGS);
  ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < 25; i++) {
    ctx.fillStyle = `hsl(${rand() * 360}, ${rand() * 60}%, ${20 + rand() * 60}%)`;
    ctx.fillRect(rand() * W, rand() * H, 20 + rand() * 300, 10 + rand() * 120);
  }
  ctx.fillStyle = rand() < 0.5 ? '#222' : '#ddd';
  ctx.font = '14px sans-serif';
  for (let i = 0; i < 30; i++) ctx.fillText('Lorem ipsum 1. e4 e5 2. Nf3 Nc6 blitz 3+2', rand() * W, rand() * H);

  // board
  const size = Math.round(260 + rand() * 380);
  const bx = Math.round(rand() * (W - size)), by = Math.round(rand() * (H - size));
  const sq = size / 8;
  const [light, dark] = pick(THEMES);
  const flipped = rand() < 0.4;
  const fen = randomPosition(rand);
  const game = new Chess(fen);
  const board = game.board(); // rank 8 first

  const pieces = new Array(64).fill(null);
  for (let r = 0; r < 8; r++)
    for (let c = 0; c < 8; c++) {
      const x = bx + c * sq, y = by + r * sq;
      // display (r, c) -> board coordinates
      const br = flipped ? 7 - r : r, bc = flipped ? 7 - c : c;
      ctx.fillStyle = `rgb(${(br + bc) % 2 === 0 ? light : dark})`;
      ctx.fillRect(x, y, Math.ceil(sq), Math.ceil(sq));
      const p = board[br][bc];
      if (p) pieces[r * 8 + c] = p.color + p.type.toUpperCase();
    }
  // last-move highlight
  if (rand() < 0.6) {
    ctx.fillStyle = 'rgba(255, 255, 0, 0.4)';
    for (let i = 0; i < 2; i++) ctx.fillRect(bx + Math.floor(rand() * 8) * sq, by + Math.floor(rand() * 8) * sq, sq, sq);
  }
  // coordinates inside the edge squares
  if (rand() < 0.6) {
    ctx.font = `bold ${Math.round(sq * 0.2)}px sans-serif`;
    for (let i = 0; i < 8; i++) {
      const rank = flipped ? i + 1 : 8 - i;
      const file = 'abcdefgh'[flipped ? 7 - i : i];
      ctx.fillStyle = `rgb(${i % 2 === 0 ? dark : light})`;
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      ctx.fillText(String(rank), bx + 3, by + i * sq + 2);
      ctx.fillStyle = `rgb(${i % 2 === 0 ? light : dark})`;
      ctx.textBaseline = 'bottom';
      ctx.textAlign = 'right';
      ctx.fillText(file, bx + (i + 1) * sq - 3, by + size - 2);
    }
  }
  // pieces
  const scale = 0.85 + rand() * 0.15;
  for (let k = 0; k < 64; k++) {
    const p = pieces[k];
    if (!p) continue;
    const x = bx + (k % 8) * sq, y = by + Math.floor(k / 8) * sq;
    const ps = sq * scale, off = (sq - ps) / 2;
    ctx.drawImage(imgs[p], x + off, y + off, ps, ps);
  }

  return { canvas, rect: { x: bx, y: by, w: size, h: size }, pieces, flipped };
}

function randomPosition(rand) {
  const g = new Chess();
  const plies = Math.floor(rand() * 70);
  for (let i = 0; i < plies && !g.isGameOver(); i++) {
    const moves = g.moves({ verbose: true });
    const caps = moves.filter((m) => m.captured);
    const pool = caps.length && rand() < 0.4 ? caps : moves;
    g.move(pool[Math.floor(rand() * pool.length)]);
  }
  return g.fen();
}

async function loadSet(set) {
  const out = {};
  await Promise.all(
    ['w', 'b'].flatMap((c) =>
      ['K', 'Q', 'R', 'B', 'N', 'P'].map(
        (t) =>
          new Promise((res, rej) => {
            const img = new Image();
            img.onload = () => {
              out[c + t] = img;
              res();
            };
            img.onerror = rej;
            img.src = `vendor/pieces/${set}/${c}${t}.svg`;
          })
      )
    )
  );
  return out;
}

function jpegRoundTrip(canvas, q) {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => res(img);
    img.src = canvas.toDataURL('image/jpeg', q);
  });
}

function iou(a, b) {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / (a.w * a.h + b.w * b.h - inter);
}

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
