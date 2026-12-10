// レスバトル・キーボード音楽 サーバー
// 起動: npm start  →  スマホ: http://<host>:3000/   会場PC: http://<host>:3000/stage.html?key=<STAGE_KEY>
//
// 流れ: 最初の1打目から打鍵と投稿をすべて記録する（会場PCは音だけ鳴らし、画面には何も映さない）。
//       最初の投稿から DURATION 秒たつとスマホは「このスレッドは削除されました」になる。
//       その REPLAY_DELAY 後に、会場PCが記録を最初の1打目から同じ時間どおりに再現する（音とスレッド）。
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const PORT = process.env.PORT || 3000;
const STAGE_KEY = process.env.STAGE_KEY || "stage"; // 会場PC用の合言葉（本番では必ず変える）
const DURATION = (+process.env.DURATION || 120) * 1000; // 最初の投稿から削除までの長さ（既定2分）
const REPLAY_DELAY = 5000; // 削除から再現までの間（5秒）

const app = express();
app.use(express.static(__dirname + "/public"));
const server = http.createServer(app);
const io = new Server(server);

let nextId = 1;
let postNo = 0; // レス番号
const messages = []; // スマホに見せている投稿
const online = new Map(); // id -> {id,name,os}
const MAX_MESSAGES = 500;

// "open": 書き込める / "gone": 削除済み（会場PCでリセットするまで何もできない）
let state = "open";
let timer = null;
let startedAt = 0; // 最初の1打目の時刻（記録の始まり）
let postAt = 0; // 最初の投稿の時刻（2分の計測の始まり）
let events = []; // 記録 [{t, k:"char"|"delete"|"enter", id, os}] と [{t, msg}]
let recording = null; // 削除時に確定した記録 {events, duration}
let replayTimer = null;

function beginRecording(now) {
  if (!startedAt) startedAt = now;
}
function beginTimer(now) {
  if (postAt) return;
  postAt = now;
  timer = setTimeout(goGone, DURATION);
  io.to("stage").emit("started", { elapsed: 0, duration: DURATION });
}
function wipe() {
  messages.length = 0;
  postNo = 0;
  if (timer) { clearTimeout(timer); timer = null; }
  startedAt = 0;
  postAt = 0;
  events = [];
}
function goGone() {
  recording = { events, duration: Date.now() - startedAt }; // 最初の1打目から削除の瞬間まで
  wipe();
  state = "gone";
  io.emit("gone");
  replayTimer = setTimeout(() => { replayTimer = null; io.to("stage").emit("replay", recording); }, REPLAY_DELAY);
}
function reset() {
  wipe();
  if (replayTimer) { clearTimeout(replayTimer); replayTimer = null; }
  recording = null;
  state = "open";
  io.emit("reset");
}

io.on("connection", (socket) => {
  const isStage = socket.handshake.auth && socket.handshake.auth.key === STAGE_KEY;

  if (isStage) {
    socket.join("stage");
    socket.emit("init", { state, hasRecording: !!recording, duration: DURATION, elapsed: postAt ? Date.now() - postAt : null });
    socket.on("reset", reset);
    socket.on("replayAgain", () => { if (recording) socket.emit("replay", recording); });
    return;
  }

  // 参加者
  const user = { id: nextId++, os: "other", keyCount: 0, keyWindow: Date.now(), lastMsg: 0 };
  socket.emit("init", { messages, state, id: user.id });

  socket.on("hello", (info) => {
    const os = info && info.os;
    user.os = os === "ios" || os === "android" ? os : "other";
    online.set(user.id, { id: user.id, os: user.os });
  });

  // 入力イベント: type = "char" | "delete" | "enter"
  socket.on("k", (type) => {
    if (state !== "open") return;
    if (type !== "char" && type !== "delete" && type !== "enter") return;
    const now = Date.now();
    // 1人あたり毎秒30回までに制限
    if (now - user.keyWindow > 1000) { user.keyWindow = now; user.keyCount = 0; }
    if (++user.keyCount > 30) return;
    beginRecording(now);
    events.push({ t: now - startedAt, k: type, id: user.id, os: user.os });
    io.to("stage").emit("k", { id: user.id, os: user.os, t: type }); // 生の2分も会場PCで鳴らす
  });

  socket.on("msg", (text) => {
    if (state !== "open") return;
    const now = Date.now();
    if (now - user.lastMsg < 800) return; // 連投制限
    user.lastMsg = now;
    text = String(text || "").trim().slice(0, 140);
    if (!text) return;
    beginRecording(now);
    beginTimer(now);
    const m = { id: now + "-" + user.id, no: ++postNo, uid: user.id, os: user.os, text, at: now };
    messages.push(m);
    if (messages.length > MAX_MESSAGES) messages.shift();
    events.push({ t: now - startedAt, msg: m });
    io.emit("msg", m);
  });

  socket.on("disconnect", () => {
    online.delete(user.id);
  });
});

server.listen(PORT, () => {
  console.log(`起動しました: http://localhost:${PORT}/`);
  console.log(`会場PC用: http://localhost:${PORT}/stage.html?key=${STAGE_KEY}`);
});
