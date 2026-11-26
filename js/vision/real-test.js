// Accuracy on real screenshots (open test.html?real).
// Reads samples/truth.json and, if present, samples/private/truth.json
// (git-ignored: screenshots of other sites aren't ours to publish):
//   [{ "file": "x.jpg", "fen": "<placement>", "flipped": false }, ...]

import { scanImage, piecesToPlacement } from './scan.js';

export async function runRealTest({ log, verbose = false }) {
  const sets = [];
  for (const dir of ['samples', 'samples/private']) {
    try {
      const r = await fetch(`${dir}/truth.json`);
      if (r.ok) sets.push(...(await r.json()).map((s) => ({ ...s, file: `${dir}/${s.file}` })));
    } catch {}
  }
  let squares = 0, ok = 0, boards = 0, orient = 0;
  const confusions = {};
  for (const s of sets) {
    const img = new Image();
    img.src = s.file;
    await img.decode();
    const res = await scanImage(img, { useLearned: false });
    if (!res) {
      log(`${s.file.padEnd(32)} NO BOARD`);
      continue;
    }
    // compare in board coordinates using the TRUE orientation, so a wrong
    // orientation guess doesn't hide piece errors
    const got = expand(piecesToPlacement(res.cells.map((c) => c.piece), s.flipped));
    const want = expand(s.fen);
    const wrong = [];
    for (let i = 0; i < 64; i++)
      if (got[i] !== want[i]) {
        const sq = 'abcdefgh'[i % 8] + (8 - Math.floor(i / 8));
        wrong.push(`${sq}:${want[i]}>${got[i]}`);
        const key = `${want[i]} -> ${got[i]}`;
        confusions[key] = (confusions[key] || 0) + 1;
      }
    squares += 64;
    ok += 64 - wrong.length;
    if (!wrong.length) boards++;
    if (res.flipped === s.flipped) orient++;
    log(
      `${s.file.padEnd(32)} ${String(64 - wrong.length).padStart(2)}/64` +
        `${res.flipped === s.flipped ? '' : '  ORIENTATION WRONG'}  ${wrong.join(' ')}`
    );
  }
  const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + '%' : '-');
  log('-'.repeat(60));
  log(`squares ${pct(ok, squares)}  perfect boards ${boards}/${sets.length}  orientation ${orient}/${sets.length}`);
  if (verbose)
    Object.entries(confusions)
      .sort((a, b) => b[1] - a[1])
      .forEach(([k, v]) => log(`  ${k} ${v}`));
  return { squares, ok, boards, n: sets.length };
}

function expand(placement) {
  return placement
    .split('/')
    .map((r) => r.replace(/\d/g, (d) => '.'.repeat(+d)))
    .join('');
}
