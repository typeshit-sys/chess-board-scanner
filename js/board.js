// Simple click-to-move chessboard rendered with CSS grid + an SVG arrow overlay.
// No dependencies besides a chess.js instance passed in from the app.

const FILES = 'abcdefgh';
export const pieceUrl = (color, type) => `vendor/pieces/cburnett/${color}${type.toUpperCase()}.svg`;

export class Board {
  /**
   * @param {HTMLElement} el      container element
   * @param {object} opts
   * @param {() => import('../vendor/chess.js').Chess} opts.getGame
   * @param {(from: string, to: string) => void} opts.onMove
   */
  constructor(el, { getGame, onMove }) {
    this.el = el;
    this.getGame = getGame;
    this.onMove = onMove;
    this.flipped = false;
    this.selected = null;
    this.lastMove = null;
    this.arrows = []; // [{ from, to, kind: 'best' | 'alt' }]

    this.grid = document.createElement('div');
    this.grid.className = 'board-grid';
    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.setAttribute('viewBox', '0 0 8 8');
    this.svg.classList.add('board-arrows');
    this.el.append(this.grid, this.svg);

    this.grid.addEventListener('click', (e) => {
      const sq = e.target.closest('[data-square]')?.dataset.square;
      if (sq) this._click(sq);
    });
  }

  setFlipped(flipped) {
    this.flipped = flipped;
    this.render();
  }

  setLastMove(move) {
    this.lastMove = move; // { from, to } or null
  }

  setArrows(arrows) {
    this.arrows = arrows;
    this._renderArrows();
  }

  clearSelection() {
    this.selected = null;
  }

  render() {
    const game = this.getGame();
    const board = game.board(); // rank 8 first
    const targets = new Set(
      this.selected ? game.moves({ square: this.selected, verbose: true }).map((m) => m.to) : []
    );
    const checkSquare = game.inCheck() ? findKing(board, game.turn()) : null;

    const cells = [];
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const row = this.flipped ? 7 - r : r;
        const col = this.flipped ? 7 - f : f;
        const square = FILES[col] + (8 - row);
        const piece = board[row][col];
        const classes = ['sq', (row + col) % 2 === 0 ? 'light' : 'dark'];
        if (square === this.selected) classes.push('selected');
        if (this.lastMove && (square === this.lastMove.from || square === this.lastMove.to))
          classes.push('last');
        if (square === checkSquare) classes.push('check');
        if (targets.has(square)) classes.push(piece ? 'capture' : 'target');

        let inner = '';
        if (piece) {
          inner += `<img class="piece" src="${pieceUrl(piece.color, piece.type)}" alt="${piece.color}${piece.type}" draggable="false">`;
        }
        // coordinate labels on the edge squares
        if (f === 0) inner += `<span class="coord rank">${8 - row}</span>`;
        if (r === 7) inner += `<span class="coord file">${FILES[col]}</span>`;
        cells.push(`<div class="${classes.join(' ')}" data-square="${square}">${inner}</div>`);
      }
    }
    this.grid.innerHTML = cells.join('');
    this._renderArrows();
  }

  _click(square) {
    const game = this.getGame();
    const piece = game.get(square);
    if (this.selected) {
      const legal = game.moves({ square: this.selected, verbose: true }).some((m) => m.to === square);
      if (legal) {
        const from = this.selected;
        this.selected = null;
        this.onMove(from, square);
        return;
      }
    }
    // (re)select own piece, or deselect
    this.selected = piece && piece.color === game.turn() && square !== this.selected ? square : null;
    this.render();
  }

  _center(square) {
    let x = FILES.indexOf(square[0]);
    let y = 8 - parseInt(square[1], 10);
    if (this.flipped) {
      x = 7 - x;
      y = 7 - y;
    }
    return [x + 0.5, y + 0.5];
  }

  _renderArrows() {
    const parts = [
      `<defs>
        <marker id="head-best" markerWidth="4" markerHeight="4" refX="2" refY="2" orient="auto" markerUnits="strokeWidth">
          <path d="M0,0 L4,2 L0,4 z" class="arrow-best-head"/></marker>
        <marker id="head-alt" markerWidth="4" markerHeight="4" refX="2" refY="2" orient="auto" markerUnits="strokeWidth">
          <path d="M0,0 L4,2 L0,4 z" class="arrow-alt-head"/></marker>
      </defs>`,
    ];
    // draw alternatives first so the best move arrow sits on top
    for (const a of [...this.arrows].reverse()) {
      const [x1, y1] = this._center(a.from);
      const [x2, y2] = this._center(a.to);
      // shorten so the arrow head doesn't cover the target piece entirely
      const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy);
      const ex = x2 - (dx / len) * 0.3, ey = y2 - (dy / len) * 0.3;
      parts.push(
        `<line x1="${x1}" y1="${y1}" x2="${ex}" y2="${ey}" class="arrow-${a.kind}" marker-end="url(#head-${a.kind})"/>`
      );
    }
    this.svg.innerHTML = parts.join('');
  }
}

function findKing(board, color) {
  for (let r = 0; r < 8; r++)
    for (let f = 0; f < 8; f++) {
      const p = board[r][f];
      if (p && p.type === 'k' && p.color === color) return FILES[f] + (8 - r);
    }
  return null;
}
