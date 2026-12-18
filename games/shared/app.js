/* Shared game screen for Tide, Fortress and Relay chess.
 * Modes: pass-and-play, vs computer (Web Worker), online (WebRTC via PeerJS; the public broker only introduces the phones).
 * Each page sets window.GAME = { variant, key, titleA, titleB, rules } before loading this file.
 */
(function () {
  'use strict';
  var T = window.TideChess, AI = window.TideAI, GM = window.GAME, V = GM.variant;
  var GLYPH = { K: '\u265A', Q: '\u265B', R: '\u265C', B: '\u265D', N: '\u265E', P: '\u265F' };
  var VS = '\uFE0E';
  var KEY = GM.key + '.v2';
  var $ = function (id) { return document.getElementById(id); };
  var other = T.other;

  document.body.classList.add('v-' + V);
  document.title = GM.titleA + ' ' + GM.titleB + ' | Open Current';

  // ---------------------------------------------------------------- DOM
  $('app').innerHTML =
    '<div class="wrap">' +
    '<header><h1>' + GM.titleA + ' <span>' + GM.titleB + '</span></h1><a href="../">All games</a></header>' +
    '<div class="status"><div class="turn"><span class="dot w" id="dot"></span><span id="turnText"></span></div><div class="chk" id="chk"></div></div>' +
    '<div class="netline" id="netline" hidden></div>' +
    '<div class="infobar" id="tidebar" hidden>' +
    '<div class="row"><span class="name low" id="tideName">LOW TIDE</span><span class="count" id="tideCount"></span></div>' +
    '<div class="pips" id="pips"><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div></div>' +
    '<div class="hint-line" id="tideHint"></div></div>' +
    '<div class="infobar" id="varbar" hidden><div class="plain" id="varText"></div></div>' +
    '<div class="tray" id="trayTop" hidden></div>' +
    '<div class="board" id="board" aria-label="Chess board"></div>' +
    '<div class="tray" id="trayBot" hidden></div>' +
    '<div class="setupbar" id="setupbar" hidden><p id="setupText"></p><div class="btns"><button class="primary" id="wallOk">Confirm walls</button><button id="wallClear">Clear</button></div></div>' +
    '<div class="controls"><button id="undo">Undo</button><button id="flip">Flip</button><button id="rules">Rules</button><button id="newgame">New game</button>' +
    '<label class="toggle"><input type="checkbox" id="autoflip"> Auto-flip</label></div>' +
    '<div class="moves" id="moves"></div></div>' +

    '<div class="overlay" id="promoOv"><div class="card"><h2>Promote to</h2><div class="promo" id="promoBtns"></div></div></div>' +

    '<div class="overlay" id="endOv"><div class="card"><h2 id="endTitle"></h2><p id="endText"></p>' +
    '<div class="btns"><button class="primary" id="endNew">New game</button><button id="endClose">Look at the board</button></div></div></div>' +

    '<div class="overlay" id="rulesOv"><div class="card"><h2>How ' + GM.titleA + ' ' + GM.titleB + ' works</h2>' + GM.rules +
    '<div class="btns"><button class="primary" id="rulesClose">Got it</button></div></div></div>' +

    '<div class="overlay" id="modeOv"><div class="card"><h2>New game</h2>' +
    '<button class="big" id="mLocal">Pass and play<small>Two players, one device</small></button>' +
    '<button class="big" id="mBotOpen">Play the computer<small>Pick your side and a difficulty</small></button>' +
    '<div id="botOpts" hidden><h3>You play</h3><div class="seg" id="segSide"><button data-v="w" class="on">White</button><button data-v="b">Black</button><button data-v="r">Random</button></div>' +
    '<h3>Difficulty</h3><div class="seg" id="segLevel"><button data-v="easy">Easy</button><button data-v="medium" class="on">Medium</button><button data-v="hard">Hard</button></div>' +
    '<div class="btns"><button class="primary" id="mBotGo">Start</button></div></div>' +
    '<button class="big" id="mOnline">Play online<small>Two phones, a 5-letter code</small></button>' +
    '<div class="btns"><button id="mCancel">Cancel</button></div></div></div>' +

    '<div class="overlay" id="onlineOv"><div class="card"><h2>Play online</h2>' +
    '<div id="onMenu"><p>Play a friend on another phone. One of you creates a game, the other joins with the code. The host plays White.</p>' +
    '<div class="btns"><button class="primary" id="onCreate">Create game</button></div><p style="margin-top:16px">Or join with a code:</p>' +
    '<div class="btns"><input id="onCode" maxlength="5" placeholder="CODE" autocapitalize="characters" autocomplete="off" spellcheck="false"><button id="onJoin">Join</button></div></div>' +
    '<div id="onWait" hidden><p>Share this code with your friend:</p><div class="bigcode" id="onBig"></div>' +
    '<div class="btns" style="justify-content:center"><button class="primary" id="onShare">Share invite link</button></div></div>' +
    '<p class="note" id="onNote"></p><div class="btns"><button id="onCancel">Cancel</button></div></div></div>' +

    '<div class="overlay" id="handoffOv" style="background:#0e1319"><div class="card"><h2 id="hoTitle"></h2><p id="hoText"></p>' +
    '<div class="btns"><button class="primary" id="hoOk">Ready</button></div></div></div>';

  // ---------------------------------------------------------------- state
  var G, sel = -1, selDrop = null, targets = {}, flipped = false, autoFlip = false, endShown = false;
  var BOT = null, thinking = 0, botToken = 0, worker = null, workerFail = false, reqId = 0;
  var pending = [], placing = 'w';
  var NET = null, backup = null;
  var botSide = 'w', botLevel = 'medium';

  function freshG() {
    return { phase: V === 'fortress' ? 'setup' : 'play', state: T.newGame({ variant: V }), stack: [], log: [], last: null,
             setup: { w: null, b: null }, done: { w: false, b: false } };
  }
  G = freshG();

  function save() {
    if (NET) return;
    try { localStorage.setItem(KEY, JSON.stringify({ G: G, flipped: flipped, autoFlip: autoFlip, BOT: BOT, placing: placing })); } catch (e) {}
  }
  function load() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return;
      var d = JSON.parse(raw);
      if (d && d.G && d.G.state && d.G.state.board && d.G.state.board.length === 64 && d.G.state.variant === V) {
        G = d.G; flipped = !!d.flipped; autoFlip = !!d.autoFlip; BOT = d.BOT || null; placing = d.placing || 'w';
        if (!G.setup) G.setup = { w: null, b: null };
        if (!G.done) G.done = { w: false, b: false };
      }
    } catch (e) {}
  }

  // ---------------------------------------------------------------- helpers
  function setupColor() { return NET ? NET.color : BOT ? other(BOT.color) : placing; }
  function myTurnAllowed() {
    if (G.phase !== 'play') return false;
    var s = G.state;
    if (NET && (NET.status !== 'connected' || s.turn !== NET.color)) return false;
    if (BOT && (s.turn === BOT.color || thinking)) return false;
    return true;
  }
  function select(sq) {
    sel = sq; selDrop = null; targets = {};
    if (sq >= 0) T.legalMoves(G.state).forEach(function (m) { if (m.from === sq) (targets[m.to] = targets[m.to] || []).push(m); });
  }
  function selectDrop(type) {
    sel = -1; selDrop = type; targets = {};
    T.legalMoves(G.state).forEach(function (m) { if (m.drop === type) targets[m.to] = [m]; });
  }
  function clearSel() { sel = -1; selDrop = null; targets = {}; }

  // ---------------------------------------------------------------- render
  function render() {
    var s = G.state, setup = G.phase === 'setup';
    var st = setup ? { over: false, check: false } : T.status(s);
    var high = V === 'tide' && T.tideHigh(s.ply, s.tide);
    var board = $('board');
    board.className = 'board' + (high ? ' high' : '');
    var sc = setup ? setupColor() : null;
    var mine = setup ? (G.setup[sc] || pending) : [];
    var allowed = setup && !G.done[sc] ? T.wallSquares(sc) : [];
    var html = '';
    for (var i = 0; i < 64; i++) {
      var vr = i >> 3, vc = i & 7;
      var r = flipped ? 7 - vr : vr, c = flipped ? 7 - vc : vc;
      var sq = r * 8 + c, p = s.board[sq];
      var cls = ['sq', (r + c) % 2 ? 'dark' : 'light'];
      if (V === 'tide' && (r === 3 || r === 4)) cls.push('tide');
      if (p === 'xW') cls.push('wall');
      if (setup) {
        if (mine.indexOf(sq) >= 0) cls.push('wall', 'pend');
        else if (allowed.indexOf(sq) >= 0) cls.push('zone');
      } else {
        if (sq === sel) cls.push('sel');
        if (G.last && (sq === G.last.from || sq === G.last.to)) cls.push('last');
        if (targets[sq]) cls.push((p && p !== 'xW') || targets[sq][0].ep ? 'cap' : 'hint');
        if (st.check && p === s.turn + 'K') cls.push('check');
        if (V === 'tide' && p && high && (r === 3 || r === 4)) cls.push('sub');
      }
      html += '<div class="' + cls.join(' ') + '" data-sq="' + sq + '">';
      if (vc === 0) html += '<span class="coord r">' + (8 - r) + '</span>';
      if (vr === 7) html += '<span class="coord f">' + 'abcdefgh'[c] + '</span>';
      if (p && p !== 'xW') html += '<span class="piece ' + p[0] + '">' + GLYPH[p[1]] + VS + '</span>';
      html += '</div>';
    }
    if (V === 'tide') html += '<div class="waves"><i></i><i></i></div>';
    board.innerHTML = html;

    // status
    var white = s.turn === 'w';
    $('dot').className = 'dot ' + (setup ? sc : s.turn);
    var txt;
    if (setup) {
      var nm = sc === 'w' ? 'White' : 'Black';
      txt = (NET || BOT) ? (G.done[sc] ? 'Walls locked in' : 'Place your walls') : nm + ': place your walls';
    } else if (st.over) {
      txt = st.result === 'checkmate' ? (st.winner === 'w' ? 'White wins' : 'Black wins') : 'Draw';
    } else if (NET) {
      txt = (s.turn === NET.color ? 'Your move' : "Opponent's move") + ' (' + (white ? 'White' : 'Black') + ')';
    } else if (BOT) {
      txt = thinking ? 'Computer is thinking...' : (s.turn === BOT.color ? "Computer's move" : 'Your move') + ' (' + (white ? 'White' : 'Black') + ')';
    } else {
      txt = white ? 'White to move' : 'Black to move';
    }
    $('turnText').textContent = txt;
    $('chk').textContent = setup ? '' : st.over ? (st.result === 'checkmate' ? 'Checkmate' : '') : (st.check ? 'Check' : '');

    renderInfo(setup, high);
    renderTrays(setup);
    renderSetupBar(setup, sc);

    var m = G.log, mh = '';
    for (var j = 0; j < m.length; j += 2) {
      mh += '<div><span class="n">' + (j / 2 + 1) + '.</span><span class="m">' + m[j] + '</span><span class="m">' + (m[j + 1] || '') + '</span></div>';
    }
    var box = $('moves');
    box.innerHTML = mh || '<span class="empty">Moves will show up here.</span>';
    box.scrollTop = box.scrollHeight;
    $('undo').disabled = G.stack.length === 0 || !!NET || setup;
    renderNet();

    if (!setup && st.over && !endShown) { endShown = true; showEnd(st); }
    if (setup || !st.over) endShown = false;
  }

  function renderInfo(setup, high) {
    var tb = $('tidebar'), vb = $('varbar');
    if (V === 'tide') {
      tb.hidden = false; vb.hidden = true;
      var s = G.state, into = s.ply % 4, left = 4 - into;
      $('tideName').textContent = high ? 'HIGH TIDE' : 'LOW TIDE';
      $('tideName').className = 'name ' + (high ? 'high' : 'low');
      $('tideCount').textContent = left === 1 ? 'Changes after this move' : left + ' turns until ' + (high ? 'low' : 'high') + ' tide';
      var pips = $('pips').children;
      for (var k = 0; k < 4; k++) pips[k].className = 'pip' + (k <= into ? ' on ' + (high ? 'high' : 'low') : '');
      var hint = $('tideHint');
      if (high) hint.textContent = 'Pieces on the blue squares are submerged: they cannot capture or be captured.';
      else hint.textContent = left === 1 ? 'Last turn of low tide. Pieces on the blue squares will be submerged next.' : 'Everything is vulnerable. The tide rises in ' + left + ' turns.';
      hint.className = 'hint-line' + (!high && left === 1 ? ' warn' : '');
    } else if (V === 'relay') {
      tb.hidden = true; vb.hidden = false;
      $('varText').textContent = 'Captured pieces come back to you one step weaker. Tap a piece in your tray, then an empty square on your first two ranks.';
    } else {
      tb.hidden = true; vb.hidden = setup;
      $('varText').textContent = 'Walls block everything except knights. They cannot be captured or moved.';
    }
  }

  function renderTrays(setup) {
    var show = V === 'relay' && !setup;
    $('trayTop').hidden = !show; $('trayBot').hidden = !show;
    if (!show) return;
    var topColor = flipped ? 'w' : 'b';
    fillTray($('trayTop'), topColor);
    fillTray($('trayBot'), other(topColor));
  }
  function fillTray(el, color) {
    var res = G.state.reserve[color], counts = {}, order = ['Q', 'R', 'B', 'N', 'P'], h = '';
    res.forEach(function (t) { counts[t] = (counts[t] || 0) + 1; });
    var usable = G.state.turn === color && myTurnAllowed();
    h += '<span class="tlabel">' + (color === 'w' ? 'White' : 'Black') + ' reserve</span>';
    var any = false;
    order.forEach(function (t) {
      if (!counts[t]) return;
      any = true;
      h += '<button class="chip ' + color + (selDrop === t && usable ? ' sel' : '') + '" data-drop="' + t + '"' + (usable ? '' : ' disabled') + '>' +
           GLYPH[t] + VS + (counts[t] > 1 ? '<span class="cnt">' + counts[t] + '</span>' : '') + '</button>';
    });
    if (!any) h += '<span class="empty">Empty. Captures fill it.</span>';
    el.innerHTML = h;
  }

  function renderSetupBar(setup, sc) {
    var bar = $('setupbar');
    bar.hidden = !setup;
    if (!setup) return;
    var n = G.setup[sc] ? T.WALLS_PER_SIDE : pending.length, locked = G.done[sc];
    var msg;
    if (locked) msg = NET ? 'Your walls are locked in. Waiting for your friend to finish...' : 'Walls locked in.';
    else msg = 'Tap ' + T.WALLS_PER_SIDE + ' squares on your half to place walls (' + n + '/' + T.WALLS_PER_SIDE + '). Walls block everything except knights. Your opponent cannot see them until the game starts.';
    $('setupText').textContent = msg;
    $('wallOk').disabled = locked || pending.length !== T.WALLS_PER_SIDE;
    $('wallClear').disabled = locked || !pending.length;
    $('wallOk').parentNode.hidden = locked;
  }

  function showEnd(st) {
    var title, text;
    if (st.result === 'checkmate') {
      title = (st.winner === 'w' ? 'White' : 'Black') + ' wins';
      text = 'Checkmate on move ' + G.state.fullmove + '.';
    } else {
      title = 'Draw';
      text = { stalemate: 'Stalemate: the player to move has no legal move and is not in check.',
        fifty: 'Fifty moves without a capture or pawn move.',
        material: 'Not enough material left to checkmate.' }[st.result];
    }
    $('endTitle').textContent = title; $('endText').textContent = text;
    $('endOv').classList.add('show');
  }

  // ---------------------------------------------------------------- playing
  function play(m, remote) {
    var prev = G.state, next = T.applyMove(prev, m), text = T.moveToText(prev, m, next);
    G.stack.push({ state: prev, last: G.last, text: text });
    G.log.push(text);
    G.state = next; G.last = { from: m.from, to: m.to };
    clearSel();
    if (autoFlip && !NET && !BOT) flipped = next.turn === 'b';
    if (NET) { NET.note = ''; if (!remote) send({ t: 'move', from: m.from, to: m.to, promo: m.promo || null, drop: m.drop || null, ply: prev.ply }); }
    save(); render(); maybeBot();
  }

  function onSquare(sq) {
    if (G.phase === 'setup') return onSetupSquare(sq);
    var s = G.state;
    if (T.status(s).over || !myTurnAllowed()) return;
    if ((sel >= 0 || selDrop) && targets[sq]) {
      var ms = targets[sq];
      if (ms.length > 1 || ms[0].promo) return askPromo(ms);
      return play(ms[0]);
    }
    var p = s.board[sq];
    if (p && p !== 'xW' && p[0] === s.turn && sq !== sel) { select(sq); render(); }
    else { clearSel(); render(); }
  }

  function askPromo(ms) {
    var box = $('promoBtns'); box.innerHTML = '';
    ms.forEach(function (m) {
      var b = document.createElement('button');
      b.className = G.state.turn;
      b.textContent = GLYPH[m.promo] + VS;
      b.setAttribute('aria-label', 'Promote to ' + m.promo);
      b.onclick = function () { $('promoOv').classList.remove('show'); play(m); };
      box.appendChild(b);
    });
    $('promoOv').classList.add('show');
  }

  // ---------------------------------------------------------------- fortress setup
  function onSetupSquare(sq) {
    var c = setupColor();
    if (G.done[c] || T.wallSquares(c).indexOf(sq) < 0) return;
    var i = pending.indexOf(sq);
    if (i >= 0) pending.splice(i, 1);
    else if (pending.length < T.WALLS_PER_SIDE) pending.push(sq);
    render();
  }

  function confirmWalls() {
    var c = setupColor();
    if (pending.length !== T.WALLS_PER_SIDE || G.done[c]) return;
    if (NET && NET.status !== 'connected') { NET.note = 'Waiting for connection'; render(); return; }
    G.setup[c] = pending.slice(); G.done[c] = true; pending = [];
    if (NET) {
      if (NET.role === 'guest') { send({ t: 'walls', walls: G.setup[c] }); render(); return; }
      send({ t: 'sync', G: publicG() });
      if (G.setup.w && G.setup.b) { startFortress(); send({ t: 'sync', G: publicG() }); } else render();
    } else if (BOT) {
      G.setup[BOT.color] = AI.chooseWalls(BOT.color); G.done[BOT.color] = true;
      startFortress();
    } else if (c === 'w') {
      G.done.w = true; placing = 'b'; flipped = true; save(); render();
      handoff('Pass to Black', "White's walls are locked in. Hand the device to Black. Black, tap Ready when White is looking away.");
    } else {
      startFortress();
    }
    save();
  }

  function startFortress() {
    G.state = T.newGame({ variant: 'fortress', walls: G.setup.w.concat(G.setup.b) });
    G.phase = 'play'; G.setup = { w: null, b: null }; G.done = { w: false, b: false };
    G.log = []; G.stack = []; G.last = null; pending = []; clearSel();
    if (NET) flipped = NET.color === 'b'; else if (BOT) flipped = BOT.color === 'w'; else flipped = false;
    save(); render(); maybeBot();
  }

  function handoff(title, text) {
    $('hoTitle').textContent = title; $('hoText').textContent = text;
    $('handoffOv').classList.add('show');
  }

  // ---------------------------------------------------------------- computer
  function cancelBot() {
    botToken++; thinking = 0;
    if (worker) { try { worker.terminate(); } catch (e) {} worker = null; }
  }
  function runAI(state, level, cb) {
    var done = false, my = ++reqId;
    function finish(m) { if (done) return; done = true; cb(m); }
    function fallback() {
      setTimeout(function () {
        var m = null;
        try { m = AI.chooseMove(state, level); } catch (e) { m = null; }
        finish(m);
      }, 40);
    }
    if (window.Worker && /^https?:/.test(location.protocol) && !workerFail) {
      try {
        if (!worker) worker = new Worker('../shared/ai-worker.js');
        worker.onmessage = function (e) { if (e.data.id === my) finish(e.data.move); };
        worker.onerror = function () { workerFail = true; worker = null; fallback(); };
        worker.postMessage({ id: my, state: state, level: level });
        return;
      } catch (e) { workerFail = true; worker = null; }
    }
    fallback();
  }
  function maybeBot() {
    if (!BOT || G.phase !== 'play' || thinking || NET) return;
    var s = G.state;
    if (s.turn !== BOT.color || T.status(s).over) return;
    var token = ++botToken; thinking = token;
    render();
    runAI(s, BOT.level, function (m) {
      if (thinking !== token) return;
      thinking = 0;
      if (G.state !== s) { render(); return; }
      var legal = T.legalMoves(s), real = null;
      if (m) legal.forEach(function (x) {
        if (!real && x.from === m.from && x.to === m.to && (x.promo || null) === (m.promo || null) && (x.drop || null) === (m.drop || null)) real = x;
      });
      play(real || legal[0]);
    });
  }

  // ---------------------------------------------------------------- new game / modes
  function confirmDiscard() {
    var inProgress = G.phase === 'play' && G.log.length && !T.status(G.state).over;
    return !inProgress || confirm('Start a new game? The current game will be lost.');
  }
  function resetTo(g) {
    cancelBot(); G = g; clearSel(); pending = []; endShown = false;
    $('endOv').classList.remove('show');
  }
  function startLocal() {
    if (!confirmDiscard()) return;
    BOT = null; resetTo(freshG()); placing = 'w'; flipped = false;
    $('modeOv').classList.remove('show');
    if (V === 'fortress') handoff('White places first', 'Black, look away. White, tap Ready when you are the only one looking at the screen.');
    save(); render();
  }
  function startBot() {
    if (!confirmDiscard()) return;
    var human = botSide === 'r' ? (Math.random() < 0.5 ? 'w' : 'b') : botSide;
    BOT = { color: other(human), level: botLevel };
    resetTo(freshG()); flipped = human === 'b';
    $('modeOv').classList.remove('show');
    save(); render(); maybeBot();
  }
  function seg(id, apply) {
    var el = $(id);
    el.onclick = function (e) {
      var b = e.target.closest ? e.target.closest('button') : null;
      if (!b) return;
      Array.prototype.forEach.call(el.children, function (x) { x.classList.remove('on'); });
      b.classList.add('on'); apply(b.getAttribute('data-v'));
    };
  }
  seg('segSide', function (v) { botSide = v; });
  seg('segLevel', function (v) { botLevel = v; });

  // ---------------------------------------------------------------- online
  var ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  // TURN relay (Metered free tier) so the game still connects when a direct phone-to-phone link is blocked.
  var ICE = [
    { urls: 'stun:stun.relay.metered.ca:80' },
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'turn:global.relay.metered.ca:80', username: '585397aebc37380f184a27db', credential: 'HN1eUtj+ESVRO/Ua' },
    { urls: 'turn:global.relay.metered.ca:80?transport=tcp', username: '585397aebc37380f184a27db', credential: 'HN1eUtj+ESVRO/Ua' },
    { urls: 'turn:global.relay.metered.ca:443', username: '585397aebc37380f184a27db', credential: 'HN1eUtj+ESVRO/Ua' },
    { urls: 'turns:global.relay.metered.ca:443?transport=tcp', username: '585397aebc37380f184a27db', credential: 'HN1eUtj+ESVRO/Ua' }
  ];
  function genCode() { var c = ''; for (var i = 0; i < 5; i++) c += ALPHA[Math.floor(Math.random() * ALPHA.length)]; return c; }
  function peerCfg() {
    var q = new URLSearchParams(location.search), o = { config: { iceServers: ICE } };
    if (q.get('peerhost')) { o.host = q.get('peerhost'); o.port = +q.get('peerport') || 9000; o.path = '/'; o.secure = q.get('peersecure') === '1'; }
    return o;
  }
  function loadPeerJS(ok, fail) {
    if (window.Peer) return ok();
    var sc = document.createElement('script');
    sc.src = '../shared/vendor/peerjs.min.js'; sc.onload = ok; sc.onerror = fail;
    document.head.appendChild(sc);
  }
  function setNote(msg, err) { var n = $('onNote'); n.textContent = msg || ''; n.className = 'note' + (err ? ' err' : ''); }
  function showOnline(view) { $('onMenu').hidden = view !== 'menu'; $('onWait').hidden = view !== 'wait'; }
  function send(m) { try { if (NET && NET.conn && NET.conn.open) NET.conn.send(m); } catch (e) {} }
  function publicG() { var o = {}; for (var k in G) if (k !== 'setup') o[k] = G[k]; o.stack = []; return o; }

  function beginSession(role, code) {
    if (NET) endSession();
    cancelBot();
    backup = { G: G, flipped: flipped, BOT: BOT, placing: placing };
    BOT = null; G = freshG();
    NET = { role: role, code: code, color: role === 'host' ? 'w' : 'b', status: 'waiting', peer: null, conn: null, everConnected: false, note: '' };
    flipped = NET.color === 'b'; clearSel(); pending = []; endShown = false;
    $('endOv').classList.remove('show');
  }
  function endSession() {
    if (!NET) return;
    try { if (NET.conn) NET.conn.close(); } catch (e) {}
    try { if (NET.peer) NET.peer.destroy(); } catch (e) {}
    NET = null;
    if (backup) { G = backup.G; flipped = backup.flipped; BOT = backup.BOT; placing = backup.placing; backup = null; }
    clearSel(); pending = []; $('endOv').classList.remove('show');
    endShown = true; render(); endShown = G.phase === 'play' && T.status(G.state).over;
    maybeBot();
  }

  function createGame() {
    setNote(''); $('onCreate').disabled = true;
    loadPeerJS(function () { beginSession('host', genCode()); openHostPeer(); },
      function () { setNote('Could not load the online module. Check your connection.', true); $('onCreate').disabled = false; });
  }
  function openHostPeer() {
    var peer = new Peer('oc-' + V + '-' + NET.code, peerCfg());
    NET.peer = peer;
    peer.on('open', function () {
      $('onBig').textContent = NET.code; showOnline('wait');
      setNote('Waiting for your friend to join...'); $('onCreate').disabled = false; render();
    });
    peer.on('connection', function (conn) { setupConn(conn); });
    peer.on('disconnected', function () { try { peer.reconnect(); } catch (e) {} });
    peer.on('error', function (e) {
      if (e.type === 'unavailable-id') { NET.code = genCode(); try { peer.destroy(); } catch (x) {} openHostPeer(); }
      else setNote('Online error: ' + e.type, true);
    });
  }
  function joinGame(code) {
    code = (code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length !== 5) return setNote('Enter the 5-character code.', true);
    setNote('Connecting to game ' + code + '...');
    loadPeerJS(function () { beginSession('guest', code); openGuestPeer(); },
      function () { setNote('Could not load the online module. Check your connection.', true); });
  }
  function openGuestPeer() {
    var peer = new Peer(peerCfg());
    NET.peer = peer;
    peer.on('open', connectToHost);
    peer.on('disconnected', function () { try { peer.reconnect(); } catch (e) {} });
    peer.on('error', function (e) {
      if (e.type === 'peer-unavailable') failJoin('No game found with that code. Check it with your friend.');
      else setNote('Online error: ' + e.type, true);
    });
  }
  function connectToHost() {
    if (!NET) return;
    var conn = NET.peer.connect('oc-' + V + '-' + NET.code, { reliable: true });
    setupConn(conn);
    setTimeout(function () {
      if (NET && NET.conn !== conn) failJoin("Couldn't connect. Try again, or switch both phones to the same Wi-Fi.");
    }, 15000);
  }
  function failJoin(msg) {
    if (NET && NET.everConnected) { NET.status = 'lost'; render(); return; }
    endSession(); showOnline('menu'); $('onlineOv').classList.add('show'); setNote(msg, true);
  }
  function setupConn(conn) {
    if (!NET) { try { conn.close(); } catch (e) {} return; }
    conn.on('open', function () {
      if (!NET) return;
      if (NET.conn && NET.conn !== conn) { var old = NET.conn; NET.conn = conn; try { old.close(); } catch (e) {} }
      NET.conn = conn; NET.status = 'connected'; NET.everConnected = true;
      $('onlineOv').classList.remove('show');
      if (NET.role === 'host') send({ t: 'sync', G: publicG() }); else send({ t: 'hi' });
      render();
    });
    conn.on('data', function (d) { if (NET && NET.conn === conn) onNet(d); });
    var lost = function () { if (NET && NET.conn === conn) { NET.status = 'lost'; render(); } };
    conn.on('close', lost); conn.on('error', lost);
  }
  function validGameShape(g) {
    return g && g.state && g.state.board && g.state.board.length === 64 && g.state.variant === V && g.stack && g.log;
  }
  function onNet(d) {
    if (!d || !d.t) return;
    if (d.t === 'sync' && NET.role === 'guest') {
      if (validGameShape(d.G)) {
        var mine = G.setup || { w: null, b: null }, wasPlay = G.phase === 'play';
        G = d.G; G.setup = G.phase === 'play' ? { w: null, b: null } : mine;
        if (!G.done) G.done = { w: false, b: false };
        NET.note = ''; clearSel(); $('endOv').classList.remove('show'); endShown = false;
        if (G.phase === 'setup' && wasPlay) pending = [];
        if (G.phase === 'play') { pending = []; flipped = NET.color === 'b'; }
        render();
        if (G.phase === 'setup' && G.setup[NET.color] && !G.done[NET.color]) send({ t: 'walls', walls: G.setup[NET.color] });
      }
    } else if (d.t === 'hi' || d.t === 'resync') {
      if (NET.role === 'host') send({ t: 'sync', G: publicG() });
    } else if (d.t === 'walls' && NET.role === 'host') {
      if (G.phase === 'setup' && !G.done.b && T.validWalls('b', d.walls)) {
        G.setup.b = d.walls; G.done.b = true;
        if (G.setup.w) startFortress();
        send({ t: 'sync', G: publicG() }); render();
      }
    } else if (d.t === 'move') {
      var s = G.state, m = null;
      if (G.phase === 'play' && d.ply === s.ply) {
        m = T.legalMoves(s).filter(function (x) {
          return x.from === d.from && x.to === d.to && (x.promo || null) === (d.promo || null) && (x.drop || null) === (d.drop || null);
        })[0];
      }
      if (m) play(m, true);
      else send(NET.role === 'host' ? { t: 'sync', G: publicG() } : { t: 'resync' });
    } else if (d.t === 'new') {
      if (confirm('Your opponent wants to start a new game. Accept?')) {
        if (NET.role === 'host') resetOnline(); else send({ t: 'newok' });
      } else send({ t: 'newno' });
    } else if (d.t === 'newok' && NET.role === 'host') {
      resetOnline();
    } else if (d.t === 'newno') {
      NET.note = 'New game declined'; render();
    }
  }
  function resetOnline() {
    G = freshG(); clearSel(); pending = []; endShown = false; NET.note = '';
    $('endOv').classList.remove('show');
    send({ t: 'sync', G: publicG() }); render();
  }
  function requestNewOnline() {
    if (!NET || NET.status !== 'connected') return;
    send({ t: 'new' }); NET.note = 'Asked for a new game'; render();
  }
  function inviteLink() { return location.origin + location.pathname + '?join=' + NET.code; }
  function shareInvite() {
    if (!NET) return;
    var url = inviteLink();
    if (navigator.share) navigator.share({ title: GM.titleA + ' ' + GM.titleB, text: 'Join my game', url: url }).catch(function () {});
    else if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { setNote('Invite link copied.'); }, function () { prompt('Copy this link', url); });
    else prompt('Copy this link', url);
  }
  function renderNet() {
    var el = $('netline');
    if (!NET) { el.hidden = true; return; }
    el.hidden = false;
    var who = NET.color === 'w' ? 'White' : 'Black';
    var stt = NET.status === 'connected' ? 'Connected' : NET.status === 'lost' ? 'Disconnected'
      : (NET.role === 'host' ? 'Waiting for your friend' : 'Connecting...');
    var extra = NET.note ? ' &middot; ' + NET.note : '';
    el.innerHTML = '<span>Online &middot; you are ' + who + ' &middot; code <b>' + NET.code + '</b> &middot; ' + stt + extra + '</span><span class="nb"></span>';
    var nb = el.querySelector('.nb');
    function btn(label, fn) { var b = document.createElement('button'); b.textContent = label; b.onclick = fn; nb.appendChild(b); }
    if (NET.role === 'host' && NET.status !== 'connected') btn('Invite', shareInvite);
    if (NET.role === 'guest' && NET.status === 'lost') btn('Rejoin', connectToHost);
    btn('Leave', function () { if (confirm('Leave the online game?')) endSession(); });
  }

  // ---------------------------------------------------------------- events
  $('board').addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('.sq') : null;
    if (el) onSquare(+el.getAttribute('data-sq'));
  });
  function trayClick(e) {
    var b = e.target.closest ? e.target.closest('.chip') : null;
    if (!b || b.disabled || !myTurnAllowed()) return;
    var t = b.getAttribute('data-drop');
    if (selDrop === t) clearSel(); else selectDrop(t);
    render();
  }
  $('trayTop').addEventListener('click', trayClick);
  $('trayBot').addEventListener('click', trayClick);

  $('undo').onclick = function () {
    cancelBot();
    var top = G.stack.pop();
    if (!top) return;
    G.state = top.state; G.last = top.last; G.log.pop();
    if (BOT && G.state.turn === BOT.color && G.stack.length) { top = G.stack.pop(); G.state = top.state; G.last = top.last; G.log.pop(); }
    clearSel();
    if (autoFlip && !BOT) flipped = G.state.turn === 'b';
    $('endOv').classList.remove('show'); endShown = false;
    save(); render(); maybeBot();
  };
  $('flip').onclick = function () { flipped = !flipped; save(); render(); };
  $('autoflip').onchange = function () {
    autoFlip = this.checked;
    if (autoFlip && !NET && !BOT && G.phase === 'play') flipped = G.state.turn === 'b';
    save(); render();
  };
  $('rules').onclick = function () { $('rulesOv').classList.add('show'); };
  $('rulesClose').onclick = function () { $('rulesOv').classList.remove('show'); };
  $('newgame').onclick = function () { if (NET) requestNewOnline(); else $('modeOv').classList.add('show'); };
  $('endNew').onclick = function () { $('endOv').classList.remove('show'); if (NET) requestNewOnline(); else $('modeOv').classList.add('show'); };
  $('endClose').onclick = function () { $('endOv').classList.remove('show'); };
  $('mLocal').onclick = startLocal;
  $('mBotOpen').onclick = function () { $('botOpts').hidden = !$('botOpts').hidden; };
  $('mBotGo').onclick = startBot;
  $('mOnline').onclick = function () { $('modeOv').classList.remove('show'); showOnline('menu'); setNote(''); $('onlineOv').classList.add('show'); };
  $('mCancel').onclick = function () { $('modeOv').classList.remove('show'); };
  $('hoOk').onclick = function () { $('handoffOv').classList.remove('show'); render(); };
  $('wallOk').onclick = confirmWalls;
  $('wallClear').onclick = function () { pending = []; render(); };
  $('promoOv').addEventListener('click', function (e) { if (e.target === this) this.classList.remove('show'); });
  $('onCreate').onclick = createGame;
  $('onJoin').onclick = function () { joinGame($('onCode').value); };
  $('onShare').onclick = shareInvite;
  $('onCancel').onclick = function () {
    $('onlineOv').classList.remove('show');
    if (NET && NET.status !== 'connected' && !NET.everConnected) endSession();
  };

  // ---------------------------------------------------------------- start
  load();
  $('autoflip').checked = autoFlip;
  var seenKey = GM.key + '.seenRules', firstTime = false;
  try { firstTime = !localStorage.getItem(seenKey); localStorage.setItem(seenKey, '1'); } catch (e) {}
  render();
  var joinParam = new URLSearchParams(location.search).get('join');
  if (joinParam) {
    showOnline('menu'); $('onCode').value = joinParam.toUpperCase(); $('onlineOv').classList.add('show'); joinGame(joinParam);
  } else if (firstTime && !G.log.length) {
    $('rulesOv').classList.add('show');
  } else if (V === 'fortress' && G.phase === 'setup' && !BOT && !G.done.w && !pending.length && !G.log.length && placing === 'w') {
    // fresh pass-and-play fortress game: nothing special on a plain load
  }
  maybeBot();

  if ('serviceWorker' in navigator && /^https?:/.test(location.protocol)) {
    navigator.serviceWorker.getRegistrations().then(function (rs) {
      rs.forEach(function (r) { if (/\/tide-chess\/$/.test(r.scope)) r.unregister(); });
    }).catch(function () {});
    navigator.serviceWorker.register('../sw.js').catch(function () {});
  }
})();
