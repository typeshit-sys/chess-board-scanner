import { Chess, validateFen, DEFAULT_POSITION } from '../vendor/chess.js';
import { Engine } from './engine.js';
import { Board } from './board.js';
import { openScanner, preloadScanner } from './scan-ui.js';
import { isExtension, initExtension } from './extension.js';

const $ = (id) => document.getElementById(id);

const state = {
  game: new Chess(),
  history: [], // FENs before each move, for undo
  analysisOn: true,
  lastLines: [],
};

const board = new Board($('board'), {
  getGame: () => state.game,
  onMove: (from, to) => playMove({ from, to, promotion: 'q' }),
});

const engine = new Engine();
setStatus('Loading engine…');
engine.ready().then(() => {
  setStatus('Engine ready');
  refresh();
});

// ---------- actions ----------

function playMove(move) {
  const before = state.game.fen();
  let result;
  try {
    result = state.game.move(move);
  } catch {
    return; // illegal
  }
  state.history.push(before);
  board.setLastMove({ from: result.from, to: result.to });
  refresh();
}

function loadFen(fen) {
  fen = fen.trim();
  const check = validateFen(fen);
  if (!check.ok) {
    showFenError(check.error);
    return false;
  }
  showFenError('');
  state.game = new Chess(fen);
  state.history = [];
  board.setLastMove(null);
  board.clearSelection();
  refresh();
  return true;
}

function undo() {
  const prev = state.history.pop();
  if (!prev) return;
  state.game = new Chess(prev);
  board.setLastMove(null);
  board.clearSelection();
  refresh();
}

// ---------- rendering ----------

function refresh() {
  board.render();
  $('fen').value = state.game.fen();
  $('turn').textContent = state.game.turn() === 'w' ? 'White to move' : 'Black to move';
  $('undo').disabled = state.history.length === 0;
  runAnalysis();
}

function runAnalysis() {
  board.setArrows([]);
  renderLines([]);

  if (state.game.isGameOver()) {
    engine.stop();
    let msg = 'Game over';
    if (state.game.isCheckmate()) msg = `Checkmate — ${state.game.turn() === 'w' ? 'Black' : 'White'} wins`;
    else if (state.game.isStalemate()) msg = 'Stalemate';
    else if (state.game.isDraw()) msg = 'Draw';
    setStatus(msg);
    setEval(state.game.isCheckmate() ? (state.game.turn() === 'w' ? -1 : 1) * 10000 : 0, null);
    return;
  }
  if (state.guardPaused) {
    engine.stop();
    setStatus('Off on game pages');
    return;
  }
  if (!state.analysisOn) {
    engine.stop();
    setStatus('Analysis paused');
    return;
  }

  const fen = state.game.fen();
  const depth = parseInt($('depth').value, 10);
  const multiPV = parseInt($('lines').value, 10);
  setStatus('Thinking…');
  engine.analyze(fen, { depth, multiPV }, (lines, done) => {
    if (fen !== state.game.fen()) return; // stale result
    state.lastLines = lines;
    renderLines(lines);
    const best = lines[0];
    if (best) {
      setEval(best.scoreCp, best.mate);
      board.setArrows(
        lines
          .filter((l) => l.pv.length)
          .map((l, i) => ({ from: l.pv[0].slice(0, 2), to: l.pv[0].slice(2, 4), kind: i === 0 ? 'best' : 'alt' }))
      );
      setStatus(done ? `Done · depth ${best.depth}` : `Thinking… depth ${best.depth}`);
    }
  });
}

function renderLines(lines) {
  const ol = $('pv-lines');
  if (!lines.length) {
    ol.innerHTML = '<li class="empty">No analysis yet</li>';
    return;
  }
  ol.innerHTML = lines
    .map((l, i) => {
      const san = uciLineToSan(state.game.fen(), l.pv, 10);
      return `<li data-index="${i}" title="Click to play the first move">
        <span class="score ${scoreClass(l)}">${formatScore(l.scoreCp, l.mate)}</span>
        <span class="moves">${san}</span>
      </li>`;
    })
    .join('');
}

function setEval(cp, mate) {
  // map score to white's share of the bar (0..100)
  let pct;
  if (mate !== null && mate !== undefined) pct = mate > 0 ? 100 : 0;
  else pct = 50 + 50 * (2 / (1 + Math.exp(-cp / 400)) - 1);
  $('eval-fill').style.height = `${pct}%`;
  $('eval-text').textContent = formatScore(cp, mate);
}

function setStatus(text) {
  $('status').textContent = text;
}

function showFenError(msg) {
  $('fen-error').textContent = msg;
}

// ---------- helpers ----------

function formatScore(cp, mate) {
  if (mate !== null && mate !== undefined) return `${mate > 0 ? '' : '-'}M${Math.abs(mate)}`;
  if (cp === null || cp === undefined) return '…';
  const v = cp / 100;
  return (v > 0 ? '+' : '') + v.toFixed(2);
}

function scoreClass(l) {
  const v = l.mate ? Math.sign(l.mate) * 1e6 : l.scoreCp;
  return v > 30 ? 'good-white' : v < -30 ? 'good-black' : 'even';
}

function uciLineToSan(fen, pv, max) {
  const g = new Chess(fen);
  const out = [];
  for (const uci of pv.slice(0, max)) {
    const moveNo = g.moveNumber();
    const white = g.turn() === 'w';
    let m;
    try {
      m = g.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    } catch {
      break;
    }
    if (white) out.push(`${moveNo}. ${m.san}`);
    else out.push(out.length === 0 ? `${moveNo}… ${m.san}` : m.san);
  }
  return out.join(' ');
}

// ---------- wire up controls ----------

$('fen-form').addEventListener('submit', (e) => {
  e.preventDefault();
  loadFen($('fen').value);
});
$('copy-fen').addEventListener('click', () => navigator.clipboard?.writeText(state.game.fen()));
$('reset').addEventListener('click', () => loadFen(DEFAULT_POSITION));
$('undo').addEventListener('click', undo);
$('flip').addEventListener('click', () => board.setFlipped(!board.flipped));
$('toggle-analysis').addEventListener('click', (e) => {
  state.analysisOn = !state.analysisOn;
  e.currentTarget.textContent = state.analysisOn ? 'Pause analysis' : 'Resume analysis';
  runAnalysis();
});
$('depth').addEventListener('input', () => ($('depth-value').textContent = $('depth').value));
$('depth').addEventListener('change', runAnalysis);
$('lines').addEventListener('change', runAnalysis);
$('pv-lines').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-index]');
  const line = li && state.lastLines[+li.dataset.index];
  if (line?.pv[0]) {
    const u = line.pv[0];
    playMove({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || 'q' });
  }
});
document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.key === 'ArrowLeft' || (e.key === 'z' && (e.ctrlKey || e.metaKey))) undo();
  if (e.key === 'f') board.setFlipped(!board.flipped);
});

// ---------- screenshot scanning ----------

let canScan = null; // set in the browser extension (fair-play guard)

async function scan(blob) {
  if (canScan && !(await canScan())) return;
  openScanner(blob, {
    onAnalyze: (fen, blackAtBottom) => {
      if (loadFen(fen)) board.setFlipped(blackAtBottom);
    },
  });
}

const imageFrom = (items) => [...(items || [])].find((f) => f.type?.startsWith('image/'));

$('scan-pick').addEventListener('click', () => $('scan-file').click());
$('scan-file').addEventListener('change', (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) scan(f);
});
document.addEventListener('paste', (e) => {
  if (e.target.tagName === 'INPUT' && e.target.type === 'text') return; // pasting a FEN
  const f = imageFrom(e.clipboardData?.files);
  if (f) {
    e.preventDefault();
    scan(f);
  }
});
document.addEventListener('dragover', (e) => {
  if ([...(e.dataTransfer?.items || [])].some((i) => i.kind === 'file')) {
    e.preventDefault();
    $('scan-drop').classList.add('dragover');
  }
});
document.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) $('scan-drop').classList.remove('dragover');
});
document.addEventListener('drop', (e) => {
  $('scan-drop').classList.remove('dragover');
  const f = imageFrom(e.dataTransfer?.files);
  if (f) {
    e.preventDefault();
    scan(f);
  }
});

board.render();
preloadScanner();

if (isExtension) {
  initExtension({
    scan,
    pause: () => {
      state.guardPaused = true;
      runAnalysis();
    },
    resume: () => {
      state.guardPaused = false;
      runAnalysis();
    },
  }).then((guard) => (canScan = guard));
}
