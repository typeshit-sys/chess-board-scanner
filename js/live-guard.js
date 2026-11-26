// Fair-play guard for the browser extension.
//
// The side panel sits next to whatever page is open, so it switches itself
// off on pages where a game against other people may be in progress. Engine
// help in those games breaks chess.com's and lichess's rules.
// The check is deliberately broad: a finished game's page looks the same as
// a running one, so those are covered too (use the site's Analysis / Game
// Review page instead, which is allowed).

// lichess pages whose path happens to look like an 8-letter game id
const LICHESS_NOT_GAMES = new Set([
  'analysis', 'practice', 'features', 'streamer', 'settings', 'insights', 'download',
  'coaching', 'variants', 'tutorial', 'calendar', 'opponent',
]);

/**
 * @param {string} url
 * @returns {string|null} why the page is blocked (shown to the user), or null if allowed
 */
export function blockedReason(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  // drop a language prefix such as /de/ or /pt-br/
  const path = u.pathname.replace(/^\/[a-z]{2}(-[a-z]{2})?(?=\/)/i, '');
  const first = path.split('/')[1]?.toLowerCase() ?? '';

  if (host === 'chess.com' || host.endsWith('.chess.com')) {
    if (['play', 'game', 'live', 'daily', 'puzzles', 'puzzle', 'daily-chess-puzzle', 'variants'].includes(first)) {
      return 'chess.com game or puzzle page';
    }
    return null;
  }

  if (host === 'lichess.org' || host.endsWith('.lichess.org')) {
    if (['training', 'storm', 'racer', 'streak'].includes(first)) return 'lichess puzzle page';
    // games: /AbCd1234, /AbCd1234wxyz, optionally /white or /black
    if (/^\/[A-Za-z0-9]{8}([A-Za-z0-9]{4})?(\/(white|black))?\/?$/.test(path) && !LICHESS_NOT_GAMES.has(first)) {
      return 'lichess game page';
    }
    return null;
  }

  return null;
}
