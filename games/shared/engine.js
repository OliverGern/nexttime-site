/* Open Current chess-variant engine. One rules module for three games:
 *   tide     - standard chess plus a shifting tide (details below)
 *   fortress - each side secretly places 3 walls on its own half; walls block everything but knights
 *   relay    - captured pieces return to the capturer one step weaker and can be dropped on the home ranks
 *
 * Walls are stored on the board as the pseudo-piece 'xW' (color 'x'): they block sliders, pawns, kings and
 * knight landings, and are never capturable.
 *
 * Tide rules:
 * Board: 64-element array, index = row * 8 + col, row 0 is rank 8 (top), col 0 is file a.
 * Pieces are two-character strings: color ('w' | 'b') + type ('K','Q','R','B','N','P').
 *
 * Tide rule: the tide is HIGH for 4 plies, LOW for 4 plies, starting LOW (plies 0-3).
 * While HIGH, any piece on ranks 4 or 5 (rows 3 and 4) is submerged: it cannot
 * capture and cannot be captured. It can still move to empty squares and it still blocks.
 * Check is judged against the tide of the opponent's next ply.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TideChess = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var FILES = 'abcdefgh';
  var KNIGHT = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
  var KINGD = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
  var ROOKD = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  var BISHD = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  var CORNERS = { 56: 'wQ', 63: 'wK', 0: 'bQ', 7: 'bK' };
  var DEMOTE = { Q: 'R', R: 'B', B: 'N', N: 'P' };
  var VALUE = { P: 100, N: 320, B: 330, R: 500, Q: 900, K: 0 };
  var WALL_ROWS = { w: [4, 5], b: [2, 3] };   // ranks 4,3 for White; ranks 6,5 for Black
  var WALLS_PER_SIDE = 3;

  function wallSquares(color) {
    var out = [];
    WALL_ROWS[color].forEach(function (r) { for (var c = 0; c < 8; c++) out.push(r * 8 + c); });
    return out;
  }
  function validWalls(color, walls) {
    if (!Array.isArray(walls) || walls.length !== WALLS_PER_SIDE) return false;
    var ok = wallSquares(color), seen = {};
    for (var i = 0; i < walls.length; i++) {
      if (ok.indexOf(walls[i]) < 0 || seen[walls[i]]) return false;
      seen[walls[i]] = true;
    }
    return true;
  }

  function sqName(sq) { return FILES[sq & 7] + (8 - (sq >> 3)); }
  function other(c) { return c === 'w' ? 'b' : 'w'; }
  function tideHigh(ply, enabled) { return enabled !== false && Math.floor(ply / 4) % 2 === 1; }
  function onTideRow(sq) { var r = sq >> 3; return r === 3 || r === 4; }
  function isSubmerged(state, sq) {
    return !!state.board[sq] && tideHigh(state.ply, state.tide) && onTideRow(sq);
  }

  function newGame(opts) {
    var variant = (opts && opts.variant) || 'tide';
    var b = new Array(64).fill(null);
    var back = ['R', 'N', 'B', 'Q', 'K', 'B', 'N', 'R'];
    for (var c = 0; c < 8; c++) {
      b[c] = 'b' + back[c];
      b[8 + c] = 'bP';
      b[48 + c] = 'wP';
      b[56 + c] = 'w' + back[c];
    }
    if (variant === 'fortress' && opts && opts.walls) {
      for (var wi = 0; wi < opts.walls.length; wi++) b[opts.walls[wi]] = 'xW';
    }
    return {
      board: b, turn: 'w',
      castling: { wK: true, wQ: true, bK: true, bQ: true },
      ep: -1, ply: 0, halfmove: 0, fullmove: 1,
      variant: variant,
      tide: variant === 'tide' && !(opts && opts.tide === false),
      reserve: { w: [], b: [] }
    };
  }

  function fromFEN(fen, opts) {
    var parts = fen.split(' ');
    var b = new Array(64).fill(null);
    var rows = parts[0].split('/');
    for (var r = 0; r < 8; r++) {
      var c = 0;
      for (var i = 0; i < rows[r].length; i++) {
        var ch = rows[r][i];
        if (ch >= '1' && ch <= '8') { c += +ch; continue; }
        var color = ch === ch.toUpperCase() ? 'w' : 'b';
        b[r * 8 + c] = color + ch.toUpperCase();
        c++;
      }
    }
    var cs = parts[2] || '-';
    var ep = -1;
    if (parts[3] && parts[3] !== '-') ep = (8 - +parts[3][1]) * 8 + FILES.indexOf(parts[3][0]);
    return {
      board: b, turn: parts[1] === 'b' ? 'b' : 'w',
      castling: { wK: cs.indexOf('K') >= 0, wQ: cs.indexOf('Q') >= 0, bK: cs.indexOf('k') >= 0, bQ: cs.indexOf('q') >= 0 },
      ep: ep, ply: (opts && opts.ply) || 0,
      halfmove: +(parts[4] || 0), fullmove: +(parts[5] || 1),
      variant: (opts && opts.variant) || 'tide',
      tide: ((opts && opts.variant) || 'tide') === 'tide' && !(opts && opts.tide === false),
      reserve: { w: [], b: [] }
    };
  }

  function squareAttacked(board, sq, by, high) {
    var r = sq >> 3, c = sq & 7, i, rr, cc, s, p, d;
    function live(x) { return !(high && onTideRow(x)); }
    var pr = by === 'w' ? r + 1 : r - 1;
    if (pr >= 0 && pr < 8) {
      for (d = -1; d <= 1; d += 2) {
        cc = c + d;
        if (cc >= 0 && cc < 8) {
          s = pr * 8 + cc;
          if (board[s] === by + 'P' && live(s)) return true;
        }
      }
    }
    for (i = 0; i < 8; i++) {
      rr = r + KNIGHT[i][0]; cc = c + KNIGHT[i][1];
      if (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) {
        s = rr * 8 + cc;
        if (board[s] === by + 'N' && live(s)) return true;
      }
      rr = r + KINGD[i][0]; cc = c + KINGD[i][1];
      if (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) {
        s = rr * 8 + cc;
        if (board[s] === by + 'K' && live(s)) return true;
      }
    }
    for (i = 0; i < 4; i++) {
      rr = r + ROOKD[i][0]; cc = c + ROOKD[i][1];
      while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) {
        s = rr * 8 + cc; p = board[s];
        if (p) {
          if ((p === by + 'R' || p === by + 'Q') && live(s)) return true;
          break;
        }
        rr += ROOKD[i][0]; cc += ROOKD[i][1];
      }
      rr = r + BISHD[i][0]; cc = c + BISHD[i][1];
      while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) {
        s = rr * 8 + cc; p = board[s];
        if (p) {
          if ((p === by + 'B' || p === by + 'Q') && live(s)) return true;
          break;
        }
        rr += BISHD[i][0]; cc += BISHD[i][1];
      }
    }
    return false;
  }

  function findKing(board, color) {
    for (var i = 0; i < 64; i++) if (board[i] === color + 'K') return i;
    return -1;
  }

  function kingExposed(board, color, high) {
    var ks = findKing(board, color);
    if (ks < 0) return false;
    if (high && onTideRow(ks)) return false; // a submerged king cannot be captured
    return squareAttacked(board, ks, other(color), high);
  }

  // Is the side to move in check, i.e. could the opponent capture the king on their next ply?
  function inCheck(state) {
    return kingExposed(state.board, state.turn, tideHigh(state.ply + 1, state.tide));
  }

  function capOK(board, color, sub, high, to) {
    var q = board[to];
    return !!q && q[0] !== 'x' && q[0] !== color && !sub && !(high && onTideRow(to));
  }

  function pushPawn(moves, from, to, piece, promo, capture) {
    if (promo) {
      var types = ['Q', 'R', 'B', 'N'];
      for (var i = 0; i < 4; i++) moves.push({ from: from, to: to, piece: piece, capture: capture, promo: types[i] });
    } else {
      moves.push({ from: from, to: to, piece: piece, capture: capture });
    }
  }

  function pseudoMoves(state) {
    var board = state.board, color = state.turn, moves = [];
    var high = tideHigh(state.ply, state.tide);
    var dir = color === 'w' ? -1 : 1;
    var startRow = color === 'w' ? 6 : 1;
    var promoRow = color === 'w' ? 0 : 7;
    for (var from = 0; from < 64; from++) {
      var p = board[from];
      if (!p || p[0] !== color) continue;
      var t = p[1], r = from >> 3, c = from & 7, i, rr, cc, to, q;
      var sub = high && onTideRow(from);
      if (t === 'P') {
        var r1 = r + dir;
        if (r1 < 0 || r1 > 7) continue;
        to = r1 * 8 + c;
        if (!board[to]) {
          pushPawn(moves, from, to, p, r1 === promoRow, false);
          if (r === startRow) {
            var to2 = (r + 2 * dir) * 8 + c;
            if (!board[to2]) moves.push({ from: from, to: to2, piece: p, capture: false, double: true });
          }
        }
        for (var dc = -1; dc <= 1; dc += 2) {
          cc = c + dc;
          if (cc < 0 || cc > 7) continue;
          to = r1 * 8 + cc;
          if (capOK(board, color, sub, high, to)) {
            pushPawn(moves, from, to, p, r1 === promoRow, true);
          } else if (to === state.ep && !board[to] && !sub) {
            var capSq = r * 8 + cc;
            if (board[capSq] === other(color) + 'P' && !(high && onTideRow(capSq))) {
              moves.push({ from: from, to: to, piece: p, capture: true, ep: true });
            }
          }
        }
      } else if (t === 'N' || t === 'K') {
        var dirs = t === 'N' ? KNIGHT : KINGD;
        for (i = 0; i < 8; i++) {
          rr = r + dirs[i][0]; cc = c + dirs[i][1];
          if (rr < 0 || rr > 7 || cc < 0 || cc > 7) continue;
          to = rr * 8 + cc; q = board[to];
          if (!q) moves.push({ from: from, to: to, piece: p, capture: false });
          else if (capOK(board, color, sub, high, to)) moves.push({ from: from, to: to, piece: p, capture: true });
        }
        if (t === 'K' && from === (color === 'w' ? 60 : 4)) {
          var base = (color === 'w' ? 7 : 0) * 8;
          if ((state.castling[color + 'K'] || state.castling[color + 'Q']) && !inCheck(state)) {
            var highN = tideHigh(state.ply + 1, state.tide), opp = other(color);
            if (state.castling[color + 'K'] && board[base + 7] === color + 'R' &&
                !board[base + 5] && !board[base + 6] &&
                !squareAttacked(board, base + 5, opp, highN) && !squareAttacked(board, base + 6, opp, highN)) {
              moves.push({ from: from, to: base + 6, piece: p, capture: false, castle: 'K' });
            }
            if (state.castling[color + 'Q'] && board[base] === color + 'R' &&
                !board[base + 1] && !board[base + 2] && !board[base + 3] &&
                !squareAttacked(board, base + 3, opp, highN) && !squareAttacked(board, base + 2, opp, highN)) {
              moves.push({ from: from, to: base + 2, piece: p, capture: false, castle: 'Q' });
            }
          }
        }
      } else {
        var sd = [];
        if (t === 'R' || t === 'Q') sd = sd.concat(ROOKD);
        if (t === 'B' || t === 'Q') sd = sd.concat(BISHD);
        for (i = 0; i < sd.length; i++) {
          rr = r + sd[i][0]; cc = c + sd[i][1];
          while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) {
            to = rr * 8 + cc; q = board[to];
            if (!q) {
              moves.push({ from: from, to: to, piece: p, capture: false });
            } else {
              if (capOK(board, color, sub, high, to)) moves.push({ from: from, to: to, piece: p, capture: true });
              break;
            }
            rr += sd[i][0]; cc += sd[i][1];
          }
        }
      }
    }
    if (state.variant === 'relay' && state.reserve && state.reserve[color].length) {
      var seen = {}, res = state.reserve[color], homeRows = color === 'w' ? [6, 7] : [1, 0];
      for (var ri = 0; ri < res.length; ri++) {
        var dt = res[ri];
        if (seen[dt]) continue;
        seen[dt] = true;
        var rows = dt === 'P' ? [color === 'w' ? 6 : 1] : homeRows;
        for (var rj = 0; rj < rows.length; rj++) {
          for (var cj = 0; cj < 8; cj++) {
            var dto = rows[rj] * 8 + cj;
            if (!board[dto]) moves.push({ from: -1, to: dto, piece: color + dt, capture: false, drop: dt });
          }
        }
      }
    }
    return moves;
  }

  function playBoard(board, m) {
    if (m.drop) { var d = board.slice(); d[m.to] = m.piece; return d; }
    var b = board.slice(), p = b[m.from], color = p[0];
    b[m.from] = null;
    if (m.ep) b[(m.from >> 3) * 8 + (m.to & 7)] = null;
    if (m.castle) {
      var base = (m.from >> 3) * 8;
      if (m.castle === 'K') { b[base + 5] = b[base + 7]; b[base + 7] = null; }
      else { b[base + 3] = b[base]; b[base] = null; }
    }
    b[m.to] = m.promo ? color + m.promo : p;
    return b;
  }

  function legalMoves(state) {
    var ps = pseudoMoves(state), out = [];
    var highN = tideHigh(state.ply + 1, state.tide);
    for (var i = 0; i < ps.length; i++) {
      if (!kingExposed(playBoard(state.board, ps[i]), state.turn, highN)) out.push(ps[i]);
    }
    return out;
  }

  function applyMove(state, m) {
    var p = m.drop ? m.piece : state.board[m.from], color = p[0], t = p[1];
    var reserve = state.reserve || { w: [], b: [] };
    if (state.variant === 'relay') {
      if (m.drop) {
        var arr = reserve[color].slice();
        arr.splice(arr.indexOf(m.drop), 1);
        reserve = { w: reserve.w, b: reserve.b }; reserve[color] = arr;
      } else if (m.capture) {
        var capSq = m.ep ? (m.from >> 3) * 8 + (m.to & 7) : m.to;
        var weaker = DEMOTE[state.board[capSq][1]];
        if (weaker) {
          var arr2 = reserve[color].concat([weaker]);
          reserve = { w: reserve.w, b: reserve.b }; reserve[color] = arr2;
        }
      }
    }
    var ns = {
      board: playBoard(state.board, m), turn: other(color),
      castling: { wK: state.castling.wK, wQ: state.castling.wQ, bK: state.castling.bK, bQ: state.castling.bQ },
      ep: -1, ply: state.ply + 1,
      halfmove: (t === 'P' || m.capture) ? 0 : state.halfmove + 1,
      fullmove: state.fullmove + (color === 'b' ? 1 : 0),
      variant: state.variant, tide: state.tide, reserve: reserve
    };
    if (t === 'K') { ns.castling[color + 'K'] = false; ns.castling[color + 'Q'] = false; }
    if (CORNERS[m.from]) ns.castling[CORNERS[m.from]] = false;
    if (CORNERS[m.to]) ns.castling[CORNERS[m.to]] = false;
    if (m.double) ns.ep = (m.from + m.to) / 2;
    return ns;
  }

  function insufficient(board) {
    var rest = [];
    for (var i = 0; i < 64; i++) if (board[i] && board[i][0] !== 'x' && board[i][1] !== 'K') rest.push(board[i][1]);
    if (rest.length === 0) return true;
    return rest.length === 1 && (rest[0] === 'B' || rest[0] === 'N');
  }

  function status(state) {
    var moves = legalMoves(state), chk = inCheck(state);
    if (!moves.length) {
      return chk ? { over: true, result: 'checkmate', winner: other(state.turn), check: true }
                 : { over: true, result: 'stalemate', winner: null, check: false };
    }
    if (state.halfmove >= 100) return { over: true, result: 'fifty', winner: null, check: chk };
    var held = state.variant === 'relay' && state.reserve && (state.reserve.w.length || state.reserve.b.length);
    if (!held && insufficient(state.board)) return { over: true, result: 'material', winner: null, check: chk };
    return { over: false, check: chk, moves: moves.length };
  }

  function moveToText(state, m, next) {
    var txt;
    if (m.drop) txt = m.drop + '@' + sqName(m.to);
    else if (m.castle) txt = m.castle === 'K' ? 'O-O' : 'O-O-O';
    else {
      var letter = m.piece[1] === 'P' ? '' : m.piece[1];
      txt = letter + sqName(m.from) + (m.capture ? 'x' : '-') + sqName(m.to) +
            (m.promo ? '=' + m.promo : '') + (m.ep ? ' e.p.' : '');
    }
    var st = status(next);
    if (st.over && st.result === 'checkmate') txt += '#';
    else if (st.check) txt += '+';
    return txt;
  }

  function perft(state, depth) {
    if (depth === 0) return 1;
    var moves = legalMoves(state);
    if (depth === 1) return moves.length;
    var n = 0;
    for (var i = 0; i < moves.length; i++) n += perft(applyMove(state, moves[i]), depth - 1);
    return n;
  }

  return {
    newGame: newGame, fromFEN: fromFEN, legalMoves: legalMoves, applyMove: applyMove,
    status: status, inCheck: inCheck, moveToText: moveToText, perft: perft,
    tideHigh: tideHigh, onTideRow: onTideRow, isSubmerged: isSubmerged, sqName: sqName, other: other,
    wallSquares: wallSquares, validWalls: validWalls, WALLS_PER_SIDE: WALLS_PER_SIDE,
    DEMOTE: DEMOTE, VALUE: VALUE
  };
});
