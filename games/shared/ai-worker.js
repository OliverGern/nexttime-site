// Runs the computer opponent off the main thread so the page never freezes while it thinks.
importScripts('engine.js', 'ai.js');
onmessage = function (e) {
  var move = null;
  try { move = TideAI.chooseMove(e.data.state, e.data.level); } catch (err) { move = null; }
  postMessage({ id: e.data.id, move: move });
};
