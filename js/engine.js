// Thin wrapper around Stockfish running in a Web Worker, speaking UCI.
//
// Usage:
//   const engine = new Engine();
//   await engine.ready();
//   engine.analyze(fen, { depth: 20, multiPV: 3 }, (lines, done) => { ... });
//
// `lines` is an array (one per MultiPV line, best first) of
//   { multipv, depth, scoreCp, mate, pv: [uci moves...] }
// Scores are from WHITE's point of view, so the UI never has to flip them.

const WASM_SUPPORTED = typeof WebAssembly === 'object';

export class Engine {
  constructor() {
    const script = WASM_SUPPORTED ? 'vendor/stockfish.js' : 'vendor/stockfish.asm.js';
    this.worker = new Worker(script);
    this.worker.onmessage = (e) => this._onLine(String(e.data));
    this.worker.onerror = (e) => console.error('Stockfish worker error', e);

    this._readyResolvers = [];
    this._isReady = false;
    this._searching = false;   // a "go" is in flight
    this._stopping = false;    // we sent "stop" and are waiting for "bestmove"
    this._queued = null;       // analysis request waiting for the current search to end
    this._current = null;      // { fen, whiteToMove, lines, onUpdate }

    this._send('uci');
  }

  ready() {
    if (this._isReady) return Promise.resolve();
    return new Promise((res) => this._readyResolvers.push(res));
  }

  analyze(fen, { depth = 20, multiPV = 3 } = {}, onUpdate) {
    const req = { fen, depth, multiPV, onUpdate };
    if (this._searching) {
      // Stop the old search; start this one once "bestmove" arrives.
      this._queued = req;
      if (!this._stopping) {
        this._stopping = true;
        this._send('stop');
      }
    } else {
      this._start(req);
    }
  }

  stop() {
    this._queued = null;
    if (this._searching && !this._stopping) {
      this._stopping = true;
      this._send('stop');
    }
  }

  // ---- internals ----

  _send(cmd) {
    this.worker.postMessage(cmd);
  }

  _start({ fen, depth, multiPV, onUpdate }) {
    this._current = {
      fen,
      whiteToMove: fen.split(' ')[1] !== 'b',
      lines: [],
      onUpdate,
    };
    this._searching = true;
    this._stopping = false;
    this._send(`setoption name MultiPV value ${multiPV}`);
    this._send(`position fen ${fen}`);
    this._send(`go depth ${depth}`);
  }

  _onLine(line) {
    if (line === 'uciok') {
      this._send('setoption name Hash value 32');
      this._send('isready');
      return;
    }
    if (line === 'readyok') {
      this._isReady = true;
      this._readyResolvers.splice(0).forEach((r) => r());
      return;
    }
    if (line.startsWith('bestmove')) {
      const finished = this._current;
      this._searching = false;
      const wasStopping = this._stopping;
      this._stopping = false;
      if (finished && !wasStopping) finished.onUpdate?.(finished.lines, true);
      if (this._queued) {
        const next = this._queued;
        this._queued = null;
        this._start(next);
      }
      return;
    }
    if (line.startsWith('info') && line.includes(' pv ') && this._current && !this._stopping) {
      const info = parseInfo(line, this._current.whiteToMove);
      if (!info) return;
      const lines = this._current.lines;
      lines[info.multipv - 1] = info;
      this._current.onUpdate?.(lines.filter(Boolean), false);
    }
  }
}

function parseInfo(line, whiteToMove) {
  const t = line.split(' ');
  const get = (key) => {
    const i = t.indexOf(key);
    return i >= 0 ? t[i + 1] : undefined;
  };
  // Ignore lower/upper-bound lines; they are only partial results.
  if (t.includes('lowerbound') || t.includes('upperbound')) return null;

  const depth = parseInt(get('depth'), 10);
  const multipv = parseInt(get('multipv') ?? '1', 10);
  const scoreIdx = t.indexOf('score');
  if (scoreIdx < 0) return null;
  const kind = t[scoreIdx + 1];
  let value = parseInt(t[scoreIdx + 2], 10);
  if (!whiteToMove) value = -value; // convert to White's perspective

  const pv = t.slice(t.indexOf('pv') + 1);
  return {
    multipv,
    depth,
    scoreCp: kind === 'cp' ? value : null,
    mate: kind === 'mate' ? value : null,
    pv,
  };
}
