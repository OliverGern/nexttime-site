/* Computer opponent for all three variants: alpha-beta search over the shared engine.
 * The engine already knows the tide, walls and drops, so the search needs no variant-specific code
 * except a little evaluation (reserve pieces count as material).
 */
(function (root, factory) {
  var T = (typeof module === 'object' && module.exports) ? require('./engine.js') : root.TideChess;
  var api = factory(T);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TideAI = api;
})(typeof self !== 'undefined' ? self : this, function (T) {
  'use strict';

  var VAL = T.VALUE, MATE = 100000, INF = 1e9;
  var LEVELS = {
    easy:   { depth: 2, time: 700,  noise: 90 },
    medium: { depth: 3, time: 1500, noise: 18 },
    hard:   { depth: 6, time: 2600, noise: 0 }
  };
  var deadline = 0, nodes = 0, aborted = false;

  function evaluate(state) {
    var b = state.board, score = 0;
    for (var i = 0; i < 64; i++) {
      var p = b[i];
      if (!p || p[0] === 'x') continue;
      var color = p[0], t = p[1], r = i >> 3, c = i & 7;
      var v = VAL[t];
      var cdist = Math.abs(c - 3.5) + Math.abs(r - 3.5);
      if (t === 'P') {
        var adv = color === 'w' ? 6 - r : r - 1;
        v += adv * 7 + ((c === 3 || c === 4) ? adv * 3 : 0);
      } else if (t === 'N' || t === 'B') {
        v += (7 - cdist) * 4;
      } else if (t === 'Q') {
        v += (7 - cdist) * 1.5;
      } else if (t === 'K') {
        var home = color === 'w' ? 7 : 0;
        if (r === home) v += (c === 6 || c === 2) ? 24 : 8;
      }
      score += color === 'w' ? v : -v;
    }
    if (state.variant === 'relay' && state.reserve) {
      var k;
      for (k = 0; k < state.reserve.w.length; k++) score += VAL[state.reserve.w[k]] * 0.8;
      for (k = 0; k < state.reserve.b.length; k++) score -= VAL[state.reserve.b[k]] * 0.8;
    }
    return state.turn === 'w' ? score : -score;
  }

  function victimValue(state, m) {
    if (m.ep) return VAL.P;
    var q = state.board[m.to];
    return q && q[0] !== 'x' ? VAL[q[1]] : 0;
  }
  function orderScore(state, m) {
    var s = 0;
    if (m.capture) s += 1000 + 10 * victimValue(state, m) - VAL[m.piece[1]] / 10;
    if (m.promo) s += 800 + VAL[m.promo];
    if (m.drop) s += 30 + VAL[m.drop] / 20;
    if (m.castle) s += 40;
    return s;
  }
  function ordered(state, moves) {
    var scored = moves.map(function (m) { return { m: m, s: orderScore(state, m) + Math.random() }; });
    scored.sort(function (a, b) { return b.s - a.s; });
    return scored.map(function (x) { return x.m; });
  }

  function tick() {
    if ((++nodes & 255) === 0 && nodes > 2000 && Date.now() > deadline) aborted = true;
    return aborted;
  }

  function quiesce(state, alpha, beta, ply, qd) {
    if (tick()) return 0;
    var stand = evaluate(state);
    if (qd >= 4) return stand;
    if (stand >= beta) return stand;
    if (stand > alpha) alpha = stand;
    var moves = T.legalMoves(state), list = [];
    for (var i = 0; i < moves.length; i++) if (moves[i].capture || moves[i].promo) list.push(moves[i]);
    list = ordered(state, list);
    for (var j = 0; j < list.length; j++) {
      var sc = -quiesce(T.applyMove(state, list[j]), -beta, -alpha, ply + 1, qd + 1);
      if (aborted) return 0;
      if (sc >= beta) return sc;
      if (sc > alpha) alpha = sc;
    }
    return alpha;
  }

  function negamax(state, depth, alpha, beta, ply) {
    if (tick()) return 0;
    var moves = T.legalMoves(state);
    if (!moves.length) return T.inCheck(state) ? -MATE + ply : 0;
    if (state.halfmove >= 100) return 0;
    if (depth <= 0) return quiesce(state, alpha, beta, ply, 0);
    moves = ordered(state, moves);
    var best = -INF;
    for (var i = 0; i < moves.length; i++) {
      var sc = -negamax(T.applyMove(state, moves[i]), depth - 1, -beta, -alpha, ply + 1);
      if (aborted) return 0;
      if (sc > best) best = sc;
      if (sc > alpha) alpha = sc;
      if (alpha >= beta) break;
    }
    return best;
  }

  function chooseMove(state, level) {
    var cfg = LEVELS[level] || LEVELS.medium;
    deadline = Date.now() + cfg.time; nodes = 0; aborted = false;
    var root = T.legalMoves(state);
    if (!root.length) return null;
    if (root.length === 1) return root[0];
    root = ordered(state, root);
    var best = root[0], i, sc;

    if (cfg.noise > 0) {
      var top = -INF;
      for (i = 0; i < root.length; i++) {
        sc = -negamax(T.applyMove(state, root[i]), cfg.depth - 1, -INF, INF, 1);
        if (aborted && i > 0) break;
        sc += (Math.random() * 2 - 1) * cfg.noise;
        if (sc > top) { top = sc; best = root[i]; }
      }
      return best;
    }

    for (var d = 1; d <= cfg.depth; d++) {
      var depthBest = null, alpha = -INF, bestScore = -INF;
      for (i = 0; i < root.length; i++) {
        sc = -negamax(T.applyMove(state, root[i]), d - 1, -INF, -alpha, 1);
        if (aborted) break;
        if (sc > bestScore) { bestScore = sc; depthBest = root[i]; }
        if (sc > alpha) alpha = sc;
      }
      if (aborted) break;
      best = depthBest;
      // search the best move first next iteration
      root.splice(root.indexOf(best), 1); root.unshift(best);
      if (bestScore > MATE - 100) break; // forced mate found
    }
    return best;
  }

  // Fortress: pick wall squares for the computer.
  function chooseWalls(color) {
    var pool = T.wallSquares(color).slice(), out = [];
    while (out.length < T.WALLS_PER_SIDE) out.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    return out;
  }

  return { chooseMove: chooseMove, chooseWalls: chooseWalls, evaluate: evaluate, LEVELS: LEVELS };
});
