// "Check the scanned position" dialog: shows the screenshot with the detected
// board outline next to an editable board, then hands a FEN to the app.

import { Chess, validateFen } from '../vendor/chess.js';
import { scanImage, piecesToPlacement, inferCastling } from './vision/scan.js';
import { addLearned, learnedCount, clearLearned, builtinTemplates } from './vision/templates.js';
import { pieceUrl } from './board.js';

const $ = (id) => document.getElementById(id);
const PALETTE = ['wK', 'wQ', 'wR', 'wB', 'wN', 'wP', 'bK', 'bQ', 'bR', 'bB', 'bN', 'bP', null];
const LOW_CONF = 0.35;

let dlg, ui;

/**
 * Open the dialog for an image (File/Blob) and call onAnalyze(fen, blackAtBottom)
 * when the user confirms.
 */
export async function openScanner(blob, { onAnalyze }) {
  setup();
  ui.onAnalyze = onAnalyze;
  ui.bitmap?.close?.();
  try {
    ui.bitmap = await createImageBitmap(blob);
  } catch {
    alert('That file could not be read as an image.');
    return;
  }
  ui.result = null;
  ui.pieces = new Array(64).fill(null);
  if (!dlg.open) dlg.showModal();
  await rescan(null);
}

// warm up the template library in the background
export function preloadScanner() {
  builtinTemplates();
}

// ---------------------------------------------------------------------------

function setup() {
  if (dlg) return;
  dlg = $('scan-dialog');
  ui = { tool: undefined, flipped: false };

  // palette
  const pal = $('scan-palette');
  pal.innerHTML = PALETTE.map(
    (p, i) =>
      `<button type="button" data-i="${i}" title="${p ? describe(p) : 'Empty square'}">${
        p ? `<img src="${pieceUrl(p[0], p[1])}" alt="${describe(p)}">` : '<span class="eraser">✕</span>'
      }</button>`
  ).join('');
  pal.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-i]');
    if (!b) return;
    const tool = PALETTE[+b.dataset.i];
    ui.tool = ui.tool === tool ? undefined : tool;
    pal.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b && ui.tool !== undefined));
  });

  // board editing
  const grid = $('scan-board');
  grid.addEventListener('click', (e) => {
    const sq = e.target.closest('[data-i]');
    if (!sq || ui.tool === undefined) return;
    ui.pieces[+sq.dataset.i] = ui.tool;
    ui.edited.add(+sq.dataset.i);
    afterEdit();
  });
  grid.addEventListener('contextmenu', (e) => {
    const sq = e.target.closest('[data-i]');
    if (!sq) return;
    e.preventDefault();
    ui.pieces[+sq.dataset.i] = null;
    ui.edited.add(+sq.dataset.i);
    afterEdit();
  });

  // orientation / side to move
  dlg.querySelectorAll('input[name="scan-bottom"]').forEach((r) =>
    r.addEventListener('change', () => {
      ui.flipped = $('scan-bottom-black').checked;
      setCastling(inferCastling(ui.pieces, ui.flipped));
      renderBoard();
      validate();
    })
  );
  dlg.querySelectorAll('input[name="scan-turn"], .castle input').forEach((r) =>
    r.addEventListener('change', validate)
  );

  // redraw the board outline by dragging on the image
  setupOutlineDrawing($('scan-canvas'));

  $('scan-cancel').addEventListener('click', () => dlg.close());
  $('scan-close').addEventListener('click', () => dlg.close());
  $('scan-forget').addEventListener('click', () => {
    if (confirm('Forget all piece shapes learned from your corrections?')) {
      clearLearned();
      updateLearnedInfo();
    }
  });
  $('scan-analyze').addEventListener('click', analyze);
}

async function rescan(rect) {
  $('scan-status').textContent = 'Scanning…';
  $('scan-analyze').disabled = true;
  // let the status paint before the (synchronous-ish) heavy work
  await new Promise((r) => setTimeout(r, 30));
  const result = await scanImage(ui.bitmap, rect ? { rect } : {});
  ui.result = result;
  ui.edited = new Set();
  if (!result) {
    ui.pieces = new Array(64).fill(null);
    $('scan-status').textContent = "Couldn't find a board. Drag on the image to outline it.";
  } else {
    ui.pieces = result.cells.map((c) => c.piece);
    ui.flipped = result.flipped;
    $('scan-bottom-black').checked = ui.flipped;
    $('scan-bottom-white').checked = !ui.flipped;
    // most screenshots are taken from the player's own side, who is usually to move
    $('scan-turn-b').checked = ui.flipped;
    $('scan-turn-w').checked = !ui.flipped;
    setCastling(inferCastling(ui.pieces, ui.flipped));
    const unsure = result.cells.filter((c) => c.conf < LOW_CONF).length;
    $('scan-status').textContent =
      (result.detectConfidence !== null && result.detectConfidence < 1.2
        ? 'Board outline may be off — check it. '
        : '') + (unsure ? `${unsure} square${unsure > 1 ? 's' : ''} marked as unsure.` : 'Looks good — please double-check.');
  }
  drawImage();
  renderBoard();
  validate();
  updateLearnedInfo();
}

function afterEdit() {
  setCastling(inferCastling(ui.pieces, ui.flipped));
  renderBoard();
  validate();
}

function renderBoard() {
  const cells = ui.result?.cells;
  const html = [];
  for (let i = 0; i < 64; i++) {
    const r = i >> 3, c = i & 7;
    const p = ui.pieces[i];
    const cls = ['sq', (r + c) % 2 === 0 ? 'light' : 'dark'];
    if (cells && !ui.edited.has(i) && cells[i].conf < LOW_CONF) cls.push('unsure');
    if (ui.edited.has(i)) cls.push('edited');
    html.push(
      `<div class="${cls.join(' ')}" data-i="${i}">${
        p ? `<img class="piece" src="${pieceUrl(p[0], p[1])}" alt="${describe(p)}" draggable="false">` : ''
      }</div>`
    );
  }
  $('scan-board').innerHTML = `<div class="board-grid">${html.join('')}</div>`;
}

function setCastling(str) {
  for (const ch of 'KQkq') $(`scan-castle-${ch === ch.toUpperCase() ? 'w' : 'b'}${ch.toLowerCase()}`).checked = str.includes(ch);
}

function currentFen() {
  const placement = piecesToPlacement(ui.pieces, ui.flipped);
  const turn = $('scan-turn-b').checked ? 'b' : 'w';
  let castle = '';
  if ($('scan-castle-wk').checked) castle += 'K';
  if ($('scan-castle-wq').checked) castle += 'Q';
  if ($('scan-castle-bk').checked) castle += 'k';
  if ($('scan-castle-bq').checked) castle += 'q';
  // only keep rights that the piece placement allows
  const allowed = inferCastling(ui.pieces, ui.flipped);
  castle = [...castle].filter((c) => allowed.includes(c)).join('') || '-';
  return `${placement} ${turn} ${castle} - 0 1`;
}

function validate() {
  const warn = $('scan-warn');
  const fen = currentFen();
  let problem = '';
  const count = (p) => ui.pieces.filter((x) => x === p).length;
  if (count('wK') !== 1 || count('bK') !== 1) problem = 'Each side needs exactly one king.';
  else {
    const v = validateFen(fen);
    if (!v.ok) problem = v.error.replace(/^Invalid FEN: /, '');
    else {
      // the side NOT to move must not be in check
      const parts = fen.split(' ');
      parts[1] = parts[1] === 'w' ? 'b' : 'w';
      try {
        if (new Chess(parts.join(' ')).inCheck())
          problem = `${parts[1] === 'w' ? 'White' : 'Black'} is in check but it's not their move — is the side to move right?`;
      } catch {
        /* ignore */
      }
    }
  }
  warn.textContent = problem;
  $('scan-analyze').disabled = !!problem || !ui.result && ui.pieces.every((p) => !p);
  $('scan-fen').textContent = fen;
  return !problem;
}

function analyze() {
  if (!validate()) return;
  // learn from every confirmed piece so future scans of this style improve
  if (ui.result) {
    const samples = [];
    ui.result.cells.forEach((cell, i) => {
      const p = ui.pieces[i];
      if (p && !cell.feature.empty) samples.push({ type: p[1], feature: cell.feature });
    });
    addLearned(samples);
  }
  dlg.close();
  ui.onAnalyze?.(currentFen(), ui.flipped);
}

function updateLearnedInfo() {
  const n = learnedCount();
  $('scan-learned').textContent = n ? `Learned ${n} piece shape${n > 1 ? 's' : ''} from your scans.` : '';
  $('scan-forget').hidden = !n;
}

// ---- image + outline ----

function drawImage() {
  const canvas = $('scan-canvas');
  const bmp = ui.bitmap;
  const maxW = Math.min(560, window.innerWidth - 48);
  const maxH = Math.min(520, window.innerHeight * 0.6);
  const scale = Math.min(maxW / bmp.width, maxH / bmp.height, 1);
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  ui.viewScale = scale;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  if (ui.result) drawOutline(ctx, ui.result.rect, '#2fd36b');
}

function drawOutline(ctx, rect, color) {
  const s = ui.viewScale;
  const x = rect.x * s, y = rect.y * s, w = rect.w * s, h = rect.h * s;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.strokeRect(x, y, w, h);
  ctx.globalAlpha = 0.5;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let k = 1; k < 8; k++) {
    ctx.moveTo(x + (k * w) / 8, y);
    ctx.lineTo(x + (k * w) / 8, y + h);
    ctx.moveTo(x, y + (k * h) / 8);
    ctx.lineTo(x + w, y + (k * h) / 8);
  }
  ctx.stroke();
  ctx.restore();
}

function setupOutlineDrawing(canvas) {
  let start = null;
  const pos = (e) => {
    const r = canvas.getBoundingClientRect();
    return [
      ((e.clientX - r.left) * canvas.width) / r.width,
      ((e.clientY - r.top) * canvas.height) / r.height,
    ];
  };
  const squareRect = (a, b) => {
    const size = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
    return {
      x: b[0] >= a[0] ? a[0] : a[0] - size,
      y: b[1] >= a[1] ? a[1] : a[1] - size,
      w: size,
      h: size,
    };
  };
  canvas.addEventListener('pointerdown', (e) => {
    start = pos(e);
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!start) return;
    drawImage();
    const r = squareRect(start, pos(e));
    const s = ui.viewScale;
    drawOutline(canvas.getContext('2d'), { x: r.x / s, y: r.y / s, w: r.w / s, h: r.h / s }, '#ffb020');
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!start) return;
    const r = squareRect(start, pos(e));
    start = null;
    if (r.w < 24) {
      drawImage();
      return;
    }
    const s = ui.viewScale;
    rescan({ x: r.x / s, y: r.y / s, w: r.w / s, h: r.h / s });
  });
}

function describe(p) {
  const names = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', P: 'pawn' };
  return `${p[0] === 'w' ? 'White' : 'Black'} ${names[p[1]]}`;
}
