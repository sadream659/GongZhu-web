const app = document.querySelector("#app");
const notice = document.querySelector("#notice");
const recordsDialog = document.querySelector("#records");
const recordsTitle = document.querySelector("#records-title");
const recordsContent = document.querySelector("#records-content");
const chatPanel = document.querySelector("#chat-panel");
const chatLog = document.querySelector("#chat-log");
const chatEmpty = document.querySelector("#chat-empty");
const chatForm = document.querySelector("#chat-form");
const chatMessage = document.querySelector("#chat-message");
const chatAnnouncement = document.querySelector("#chat-announcement");
const chatBubbles = new Map();
const CHAT_BUBBLE_DURATION = 5000;
const seats = ["南家", "东家", "北家", "西家"];
const names = {solo:"个人赛", open:"明伙伴", dark:"暗伙伴"};
const modes = {solo:"四个座位各自计分。", open:"南北一队，东西一队，按队累计分数。", dark:"庄家叫牌确定搭档。每局合计搭档得分，分别记入两人的个人累计。"};
const suits = ["♠","♥","♦","♣"];
const suitOrder = [0,1,3,2];
const ranks = ["2","3","4","5","6","7","8","9","10","J","Q","K","A"];
const specials = [10,25,35,47];
const sideRows = {4:[-1,1],5:[-1,1],6:[-1,0,1],7:[-1,0,1],8:[-1,0,1],9:[-1,-.33,.33,1],10:[-1,-.33,.33,1]};
const centerRows = {2:[-.9,.9],3:[-.95,0,.95],5:[0],7:[-.5],8:[-.5,.5],9:[0],10:[-.66,.66]};
const face = card => suits[Math.floor(card / 13)] + ranks[card % 13];
const points = value => value > 0 ? "+" + value : String(value).replace("-", "−");
const escapeHTML = value => String(value).replace(/[&<>"']/g, char =>
  ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[char]);
let room = null;
let token = "";
let mode = "solo";
let roomInput = location.hash.slice(1).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
let selected = new Set();
let callSuit = 0;
let pending = false;
const queuedLobbyActions = [];
let toastTimer;
let animatedCard = null;
let nicknameDraft = null;
let limitDraft = null;
let recordKind = "";
let chatSeen = 0;

function namedSeat(seat) {
  const name = room.names?.[seat];
  return seats[seat] + (name ? " · " + escapeHTML(name) : "");
}

function toast(message) {
  clearTimeout(toastTimer);
  notice.hidden = false;
  notice.textContent = message;
  toastTimer = setTimeout(() => notice.hidden = true, 4300);
}

function cardMarkup(card, {action, disabled = false, picked = false, small = false, locked = false} = {}) {
  const number = card % 13 + 2;
  const rank = ranks[number - 2];
  const suit = suits[Math.floor(card / 13)];
  const color = suit === "♥" || suit === "♦" ? " red" : "";
  const corner = '<span class="corner">' + rank + '<small>' + suit + '</small></span>';
  let center = "";
  if (small) center = face(card);
  else if (number === 14) center = '<span class="pips">' + suit + '</span>';
  else if (number > 10) center = '<span class="court">' + rank + suit + '</span>';
  else {
    const pip = (x,y) => '<span class="pip" style="left:' + x + '%;top:' + (50 + y * 30) + '%;rotate:' + (y > 0 ? 180 : 0) + 'deg">' + suit + '</span>';
    center = (sideRows[number] || []).flatMap(row => [pip(35,row),pip(65,row)]).join("") +
      (centerRows[number] || []).map(row => pip(50,row)).join("");
  }
  const cls = "card" + color + (picked ? " selected" : "") + (locked ? " locked" : "") + (disabled && !action ? " unavailable" : "");
  if (!action) return '<span class="' + cls + '" aria-label="' + face(card) + '">' + corner + center + corner + '</span>';
  const mark = locked ? '<span class="locked-mark" aria-hidden="true">亮</span>' : "";
  return '<button type="button" class="' + cls + '" aria-label="' + face(card) +
    (locked ? "，已亮，该花色首次首引禁出" : "") + '" data-action="' + action +
    '" data-card="' + card + '"' + (disabled ? " disabled" : "") +
    (action === "choose-reveal" ? ' aria-pressed="' + picked + '"' : "") + ">" + corner + center + mark + corner + "</button>";
}

function header() {
  const controls = room ? '<button data-action="leave">离开房间</button>' : "";
  const chat = canChat() ? '<button id="chat-toggle" data-action="chat-toggle" aria-controls="chat-panel">聊天</button>' : "";
  const activeRoom = room && room.phase !== "lobby";
  const invite = activeRoom ? '<button data-action="invite">复制邀请链接</button>' : "";
  const spectator = activeRoom && room.seat < 0 ? ' <small class="spectator-label">旁观中</small>' : "";
  return '<header class="sitehead"><span class="brand"><span class="wordmark">♠</span> 拱猪牌桌' + spectator +
    '</span><div class="actions"><button data-action="rules">玩法</button>' + chat + invite + controls + '</div></header>';
}

function canChat() {
  return room?.seat >= 0 && room.phase !== "lobby";
}

function renderChatBubbles() {
  for (const seat of app.querySelectorAll(".felt .seat")) {
    const entry = chatBubbles.get(Number(seat.dataset.seat));
    let bubble = seat.querySelector(".chat-bubble");
    if (!entry) {
      bubble?.remove();
      continue;
    }
    if (!bubble) {
      bubble = document.createElement("span");
      bubble.className = "chat-bubble";
      bubble.setAttribute("aria-hidden", "true");
      bubble.append(document.createElement("span"));
      seat.append(bubble);
    }
    bubble.firstElementChild.textContent = entry.message;
  }
}

function queueChatBubbles(messages, afterId) {
  const announcements = [];
  for (const entry of messages) {
    if (entry.id <= afterId) continue;
    clearTimeout(chatBubbles.get(entry.seat)?.timer);
    chatBubbles.set(entry.seat, {
      message: entry.message,
      timer: setTimeout(() => {
        chatBubbles.delete(entry.seat);
        renderChatBubbles();
      }, CHAT_BUBBLE_DURATION),
    });
    if (chatPanel.hidden) announcements.push(seats[entry.seat] + "：" + entry.message);
  }
  if (announcements.length) chatAnnouncement.textContent = announcements.join("。");
}

function clearChatBubbles() {
  for (const entry of chatBubbles.values()) clearTimeout(entry.timer);
  chatBubbles.clear();
  chatAnnouncement.textContent = "";
}

function renderChat() {
  if (!canChat()) {
    chatPanel.hidden = true;
    return;
  }
  renderChatBubbles();
  const messages = room.chat ?? [];
  const last = messages.at(-1)?.id ?? 0;
  const toggle = document.querySelector("#chat-toggle");
  toggle.setAttribute("aria-expanded", String(!chatPanel.hidden));
  toggle.textContent = chatPanel.hidden && last > chatSeen ? "聊天 · " + (last - chatSeen) : "聊天";
  if (chatPanel.hidden) return;
  chatSeen = Math.max(last, chatSeen);
  const atBottom = chatLog.scrollHeight - chatLog.scrollTop - chatLog.clientHeight < 24;
  const first = messages[0]?.id;
  while (chatLog.firstElementChild && (!first || Number(chatLog.firstElementChild.dataset.id) < first)) {
    chatLog.firstElementChild.remove();
  }
  const rendered = Number(chatLog.lastElementChild?.dataset.id ?? 0);
  for (const entry of messages) {
    if (entry.id <= rendered) continue;
    const line = document.createElement("article");
    const sender = document.createElement("strong");
    const text = document.createElement("p");
    line.dataset.id = entry.id;
    sender.textContent = seats[entry.seat] + " · " + entry.nickname;
    text.textContent = entry.message;
    line.append(sender, text);
    chatLog.append(line);
  }
  chatEmpty.hidden = messages.length > 0;
  if (atBottom) chatLog.scrollTop = chatLog.scrollHeight;
}

function home() {
  const fan = [10,25,35,47].map((card, i) => cardMarkup(card).replace('class="card', 'style="--angle:' +
    [-13,-5,5,13][i] + 'deg;--lift:' + [13,0,0,13][i] + 'px" class="card')).join("");
  const tabs = Object.entries(names).map(([key, text]) => '<button data-action="mode" data-mode="' + key +
    '" aria-pressed="' + (mode === key) + '">' + text + '</button>').join("");
  return '<section class="lobby"><div class="hero"><h1>拱猪</h1><p>一副牌，四个座位</p><div class="fan">' + fan +
    '</div><div class="home-credits"><span>作者：sadream659</span><span>特别鸣谢：菊温</span></div></div><div class="entry"><h2>开桌</h2><div><p>选择玩法</p><div class="modes">' + tabs +
    '</div></div><p class="muted">' + modes[mode] + '</p><button class="primary" data-action="create">创建联机房</button>' +
    '<form id="join" class="join"><label for="code">已有房间号</label><div class="form-row"><input id="code" name="code" maxlength="6" value="' +
    roomInput + '" placeholder="输入 6 位房间号" required autocomplete="off" spellcheck="false"><button>加入房间</button></div></form></div></section>';
}

function waiting() {
  const members = room.seats.map((human, i) => {
    const mine = room.seat === i;
    const status = mine ? "你的座位" : human ? (room.host === i ? "房主" : "已入座") : "选择座位";
    const label = human && room.names[i] ? escapeHTML(room.names[i]) + " · " + status : status;
    return '<button type="button" class="room-seat' + (mine ? ' mine' : '') + '" data-position="' + i +
      '" data-action="seat" data-card="' + i + '"' + (human || !room.nickname ? ' disabled' : '') + '><strong>' +
      seats[i] + '</strong><span>' + label + '</span></button>';
  }).join("");
  const seated = room.seats.filter(Boolean).length;
  const ready = room.isHost && room.seat >= 0 && room.missingNames === 0;
  const status = !room.nickname ? "先保存昵称" : room.seat < 0 ? "点一个空座位入座" :
    room.waitingCount ? room.waitingCount + " 人未入座，发牌后会旁观" : "发牌时空位由人机补齐";
  const start = !room.isHost ? "等待房主发牌" : !ready ? "房主入座后可发牌" : "开始发牌";
  const stand = room.seat >= 0 ? '<button data-action="seat" data-card="-1">让出座位</button>' : "";
  const nickname = '<form id="nickname-form" class="room-setting"><label for="nickname">你的昵称</label>' +
    '<div class="form-row"><input id="nickname" maxlength="32" value="' + escapeHTML(nicknameDraft ?? room.nickname) +
    '" placeholder="输入 1 到 16 个字符" required autocomplete="off"><button>保存昵称</button></div></form>';
  const limit = room.isHost ? '<form id="limit-form" class="room-setting"><label for="loss-limit">负分线</label>' +
    '<div class="form-row"><input id="loss-limit" inputmode="numeric" maxlength="8" value="' +
    escapeHTML(limitDraft ?? -room.lossLimit) + '" required><button>保存分数限制</button></div>' +
    '<p class="muted">当前负分线 ' + points(-room.lossLimit) + ' 分</p></form>' :
    '<p class="room-setting muted">负分线 ' + points(-room.lossLimit) + ' 分</p>';
  return '<section class="room"><h1>选座开桌</h1><p>房间号 <strong class="code">' + room.code +
    '</strong> · ' + names[room.mode] + '</p>' + nickname + limit + '<div class="rooms-seats">' + members +
    '<div class="room-seat-status"><strong>' + seated + ' / 4 位已入座</strong><span>' + status +
    '</span></div></div><div class="actions"><button data-action="invite">复制邀请链接</button>' +
    stand + '<button class="primary" data-action="start"' + (ready ? '' : ' disabled') + '>' + start + '</button></div></section>';
}

function scoreBar() {
  const entries = seats.map((_, i) => '<span><small>' + namedSeat(i) + '</small> ' + points(room.opening[i]) + '</span>').join("");
  return '<div class="scores"><div><strong>局前累计</strong><small>负分线 ' + points(-room.lossLimit) + '</small></div>' + entries + '</div>';
}

function recordButtons() {
  return '<div class="table-records"><button data-action="previous-trick">上一轮四张牌</button>' +
    '<button data-action="scoring-piles">本局各家分牌</button></div>';
}

function renderRecords() {
  if (!room || room.phase === "lobby") {
    if (recordsDialog.open) recordsDialog.close();
    return;
  }
  if (recordKind === "previous-trick") {
    const previous = room.previousTrick;
    recordsTitle.textContent = previous ? "第 " + previous.number + " 轮出牌" : "上一轮四张牌";
    recordsContent.innerHTML = previous ?
      '<p class="muted">' + namedSeat(previous.winner) + ' 拿下这一轮。按出牌顺序排列。</p><div class="record-cards">' +
      previous.plays.map(([seat, card]) => '<div>' + cardMarkup(card) + '<small>' + namedSeat(seat) +
        '</small></div>').join("") + '</div>' : '<p class="muted">第一轮打完后可回看。</p>';
  } else {
    recordsTitle.textContent = "本局各家分牌";
    recordsContent.innerHTML = '<div class="scoring-records">' + seats.map((_, seat) => {
      const cards = room.scoringPiles?.[seat] ?? [];
      const entries = cards.map(([card, value, multiplier]) => {
        const score = multiplier ? "变压器 +" + 25 * multiplier + " 或 ×" + multiplier : value ? points(value) : "";
        const red = [1,2].includes(Math.floor(card / 13));
        return '<li class="' + (red ? "red" : "") + '">' + face(card) +
          (score ? ' <span>' + score + '</span>' : '') + '</li>';
      }).join("");
      const total = room.scoringTotals?.[seat] ?? 0;
      return '<section><h3>' + namedSeat(seat) + '</h3><p class="pile-total">本局暂计 ' + points(total) + ' 分</p>' + (entries ?
        '<ul>' + entries + '</ul>' : '<p class="muted">暂无分牌</p>') + '</section>';
    }).join("") + '</div><p class="muted">分牌按点数从大到小排列。暂计分按目前收牌结算，随收牌更新。</p>';
  }
}

function board() {
  const positionOf = seat => (seat - Math.max(0, room.seat) + 4) % 4;
  const members = room.seats.map((human, i) => {
    const active = room.turn === i && ["call","reveal","play"].includes(room.phase);
    const details = [room.seat === i ? "你" : human ? "玩家" : "人机"];
    if (room.dealer === i) details.push("庄家");
    if (room.teams) details.push(room.teams[i] === 0 ? "甲队" : "乙队");
    return '<div class="seat' + (active ? ' active' : '') + '" data-seat="' + i + '" data-position="' +
      positionOf(i) + '"><strong>' + namedSeat(i) + '</strong><small>' + details.join(" · ") +
      ' · ' + room.counts[i] + ' 张</small></div>';
  }).join("");
  const laid = room.trick.map(([seat, card]) => '<div class="played' +
    (room.phase === "trick" && seat === room.lastWinner ? " won" : "") +
    (card === animatedCard ? " arriving" : "") + '" data-seat="' + seat + '" data-position="' + positionOf(seat) + '">' +
    cardMarkup(card) + '</div>').join("");
  const history = seats.map((_, seat) => {
    const shown = room.shown.filter(([, owner]) => owner === seat).map(([card]) => {
      const number = Number(card);
      const automatic = number === room.autoShown;
      return '<span class="revealed-card">' + face(number) + (automatic ? ' <small>自动</small>' : '') + '</span>';
    }).join("");
    return shown ? '<span class="reveal-seat"><strong>' + namedSeat(seat) + '</strong>' + shown + '</span>' : "";
  }).join("");
  const called = room.called == null ? "" : '<span class="reveal-call">叫牌 ' + face(room.called) + '</span>';
  let status;
  if (room.phase === "deal") status = "发牌中";
  if (room.phase === "call") status = namedSeat(room.turn) + "叫伙伴";
  if (room.phase === "reveal") status = "亮牌 " + room.revealCount + " / 4";
  if (room.phase === "play") status = "第 " + room.number + " / 13 轮";
  if (room.phase === "trick") status = namedSeat(room.lastWinner) + "拿牌";
  return '<div class="board-head">' + scoreBar() + recordButtons() + '<div class="reveal">第 ' + room.round + ' 局 · ' +
    names[room.mode] + '<div class="reveal-groups"><span>已亮</span>' + (history || '<span>—</span>') +
    called + '</div></div></div>' +
    '<div class="felt">' + members + laid + '<div class="table-status">' + status + '</div></div>' +
    (room.seat < 0 ? '<p class="spectator-note muted">房主返回选座后即可入座。</p>' : handMarkup());
}

function handMarkup() {
  const myTurn = room.turn === room.seat && ["call","reveal","play"].includes(room.phase);
  const revealed = new Set(room.shown.map(([card]) => Number(card)));
  const set = room.phase === "reveal" ? specials.filter(card => !revealed.has(card)) : room.legal;
  let instruction = namedSeat(room.turn) + "正在操作";
  if (room.phase === "deal") instruction = "四家抽完牌后开始亮牌";
  if (room.phase === "trick") instruction = namedSeat(room.lastWinner) + "拿下这一轮";
  if (myTurn && room.phase === "call") instruction = "从其他座位持有的牌里选择一张";
  if (myTurn && room.phase === "reveal") instruction = "选牌后确认，也可以跳过";
  const leadSuit = room.trick.length ? Math.floor(room.trick[0][1] / 13) : null;
  const locked = new Set(room.hand.filter(card => {
    const suit = Math.floor(card / 13);
    return !room.legal.includes(card) && revealed.has(card) && !room.ledSuits.includes(suit) && (leadSuit === null || suit === leadSuit);
  }));
  if (myTurn && room.phase === "play") {
    const lead = room.trick.length ? face(room.trick[0][1])[0] : "";
    instruction = !lead ? "点击一张牌首出" : room.legal.some(card => face(card)[0] === lead) ?
      "请跟 " + lead : "可以垫其他花色";
    if (locked.size) instruction += " · 亮牌在该花色首次首引时禁出";
  }
  if (room.isPartner) instruction += " · 你是庄家的搭档";
  const reveal = myTurn && room.phase === "reveal" ? '<button class="primary" data-action="reveal">' +
    (selected.size ? "确认亮牌" : "跳过亮牌") + '</button>' : "";
  const interactive = myTurn && ["reveal","play"].includes(room.phase);
  const cards = suitOrder.map(suit => {
    const group = room.hand.filter(card => Math.floor(card / 13) === suit).sort((a,b) => b-a);
    if (!group.length) return "";
    return '<div class="suit-group">' + group.map(card => cardMarkup(card, {
      action: interactive ? room.phase === "reveal" ? "choose-reveal" : "play" : null,
      disabled: !interactive || !set.includes(card), picked: interactive && selected.has(card), locked: room.phase === "play" && locked.has(card),
    })).join("") + '</div>';
  }).join("");
  const calls = myTurn && room.phase === "call" ? '<div class="suits">' + suits.map((symbol, i) =>
    '<button data-action="call-suit" data-card="' + i + '" aria-pressed="' + (i === callSuit) + '">' + symbol + '</button>').join("") +
    '</div><div class="cards call-options">' + ranks.map((_, i) => {
      const card = callSuit * 13 + i;
      return cardMarkup(card, {action:"call", disabled:room.hand.includes(card), small:true});
    }).join("") + '</div>' : "";
  return '<section class="hand"><div class="hand-head"><p><strong>' + namedSeat(room.seat) + ' · 你的手牌</strong>　<span class="muted">' +
    instruction + '</span></p>' + reveal + '</div><div class="cards hand-cards">' + cards + '</div>' + calls + '</section>';
}

function result() {
  const lost = room.losers.length > 0;
  const summary = lost ? room.losers.map(namedSeat).join("、") + " 判负" : "下一局由 " + namedSeat(room.nextDealer ?? room.dealer) + " 坐庄";
  const rows = room.result.map((entry, seat) => {
    const team = room.mode === "solo" ? null : room.teams?.[seat];
    const teamLabel = team === 0 ? "甲队" : team === 1 ? "乙队" : "";
    return '<tr' + (room.losers.includes(seat) ? ' class="loser"' : '') +
      (teamLabel ? ' data-team="' + team + '"' : '') + '><td>' +
      (teamLabel ? '<span class="result-team">' + teamLabel + '</span>' : '') +
      namedSeat(seat) + (entry.label ? " · " + entry.label : "") +
      '</td><td>' + points(entry.total) + '</td><td>' + points(entry.roundScore) + '</td><td>' +
      points(room.totals[seat]) + '</td></tr>';
  }).join("");
  const controls = room.isHost && room.seat >= 0 ? '<button data-action="lobby">返回房间</button><button class="primary" data-action="next">' +
    (lost ? "再开一场" : "下一局") + '</button>' : '<p class="muted">等待房主继续</p>';
  const roundColumn = room.mode === "solo" ? "本局记分" : "本局搭档合计";
  return scoreBar() + recordButtons() + '<section class="result"><h1>' + (lost ? "全场结算" : "第 " + room.round + " 局结算") +
    '</h1><p>' + summary + '</p><table><thead><tr><th>座位</th><th>个人得分</th><th>' + roundColumn + '</th><th>累计</th></tr></thead><tbody>' +
    rows + '</tbody></table><div class="actions">' + controls + '</div></section>';
}

function render() {
  const handScroll = app.querySelector(".hand-cards")?.scrollLeft || 0;
  const active = document.activeElement;
  const editing = ["code","nickname","loss-limit"].includes(active?.id) ? [active.id,active.selectionStart,active.selectionEnd] : null;
  app.innerHTML = '<main class="shell">' + header() +
    (room ? room.phase === "lobby" ? waiting() : room.phase === "result" ? result() : board() : home()) + '</main>';
  if (handScroll) app.querySelector(".hand-cards")?.scrollTo(handScroll, 0);
  if (editing) {
    const field = document.getElementById(editing[0]);
    field?.focus({preventScroll:true});
    field?.setSelectionRange(editing[1], editing[2]);
  }
  if (recordsDialog.open) renderRecords();
  renderChat();
  animatedCard = null;
}

async function send(path, data) {
  const headers = token ? {Authorization:"Bearer " + token} : {};
  if (data) headers["Content-Type"] = "application/json";
  const res = await fetch(path, {method:data ? "POST" : "GET", headers, body:data && JSON.stringify(data), cache:"no-store", signal:AbortSignal.timeout(8500)});
  const payload = await res.json();
  if (!res.ok) throw Object.assign(new Error(payload.error || "无法连接到房间服务。"), {status:res.status});
  return payload;
}

function receive(payload) {
  if (room?.round === payload.round && payload.trick?.length && payload.trick.length > (room?.trick?.length || 0)) {
    animatedCard = payload.trick.at(-1)[1];
  }
  if (payload.token) token = payload.token;
  if (!room || room.step !== payload.step || room.phase !== payload.phase) selected.clear();
  if (room?.code === payload.code && payload.phase !== "lobby" &&
      (room.chat?.at(-1)?.id ?? 0) > (payload.chat?.at(-1)?.id ?? 0)) {
    payload.chat = room.chat;
  }
  const changed = JSON.stringify(room) !== JSON.stringify(payload);
  if (payload.token) delete payload.token;
  const previousRoom = room;
  room = payload;
  if (previousRoom?.code === room.code && previousRoom.phase !== "lobby" && canChat()) {
    queueChatBubbles(room.chat ?? [], previousRoom.chat?.at(-1)?.id ?? 0);
  } else if (chatBubbles.size) {
    clearChatBubbles();
  }
  sessionStorage.setItem("gongzhu-seat", JSON.stringify({token, code:room.code}));
  if (changed) render();
}

async function command(kind, value) {
  if (pending) {
    if (room?.phase === "lobby" && ["nickname","loss-limit","seat","start","leave"].includes(kind)) {
      const last = queuedLobbyActions.at(-1);
      if (queuedLobbyActions.length < 8 && (last?.kind !== kind || last?.value !== value)) {
        queuedLobbyActions.push({kind,value});
      }
    }
    return;
  }
  pending = true;
  try {
    if (kind === "create") receive(await send("/api/rooms", {mode}));
    else if (kind === "join") receive(await send("/api/rooms/" + roomInput, {kind}));
    else if (kind === "leave") {
      const code = room.code;
      forgetRoom();
      await send("/api/rooms/" + code, {kind});
      token = "";
    } else {
      const next = await send("/api/rooms/" + room.code, {kind, value, step:room.step});
      if (kind === "nickname") nicknameDraft = null;
      if (kind === "loss-limit") limitDraft = null;
      receive(next);
    }
  } catch (error) {
    toast(error.message);
    if (room?.phase === "lobby") queuedLobbyActions.length = 0;
    if (kind === "leave") token = "";
  } finally {
    pending = false;
    const next = queuedLobbyActions.shift();
    if (next && room?.phase === "lobby") void command(next.kind, next.value);
    else queuedLobbyActions.length = 0;
  }
}

function forgetRoom() {
  room = null;
  clearChatBubbles();
  chatSeen = 0;
  chatMessage.value = "";
  chatLog.replaceChildren();
  nicknameDraft = null;
  limitDraft = null;
  queuedLobbyActions.length = 0;
  sessionStorage.removeItem("gongzhu-seat");
  if (location.hash) history.replaceState(null, "", location.pathname);
  render();
}

chatForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (!canChat()) return;
  const button = chatForm.querySelector("button");
  if (button.disabled) return;
  const draft = chatMessage.value;
  const message = draft.trim();
  if (!message || [...message].length > 200) return toast("请输入 1 到 200 个字符的消息。");
  const code = room.code;
  const senderToken = token;
  button.disabled = true;
  try {
    const payload = await send("/api/rooms/" + code, {kind:"chat", value:message});
    if (room?.code !== code || token !== senderToken) return;
    if (chatMessage.value === draft) chatMessage.value = "";
    if (canChat() && (payload.chat?.at(-1)?.id ?? 0) > (room.chat?.at(-1)?.id ?? 0)) {
      queueChatBubbles(payload.chat, room.chat?.at(-1)?.id ?? 0);
      room.chat = payload.chat;
      renderChat();
    }
  } catch (error) {
    if (room?.code === code && token === senderToken) toast(error.message);
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#chat-close").addEventListener("click", () => {
  chatPanel.hidden = true;
  renderChat();
  document.querySelector("#chat-toggle")?.focus();
});

async function poll() {
  try {
    if (room && !pending) {
      const current = room.code;
      const payload = await send("/api/rooms/" + current);
      if (room?.code === current && !pending && payload.step >= room.step) receive(payload);
    }
  } catch (error) {
    if (error.status === 401 || error.status === 404) {
      token = "";
      forgetRoom();
    }
    toast(error.message);
  } finally {
    setTimeout(poll, room?.phase === "lobby" ? 1150 : 650);
  }
}

app.addEventListener("input", event => {
  if (event.target.id === "code") roomInput = event.target.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
  if (event.target.id === "nickname") nicknameDraft = event.target.value;
  if (event.target.id === "loss-limit") limitDraft = event.target.value;
});
app.addEventListener("submit", event => {
  if (!["join","nickname-form","limit-form"].includes(event.target.id)) return;
  event.preventDefault();
  if (event.target.id === "nickname-form") return command("nickname", document.querySelector("#nickname").value);
  if (event.target.id === "limit-form") {
    const raw = document.querySelector("#loss-limit").value.trim().replace(/^−/, "-");
    if (!/^-?\d+$/.test(raw)) return toast("请输入整数，例如 −500。");
    return command("loss-limit", Number(raw));
  }
  if (roomInput.length !== 6) return toast("请输入完整的 6 位房间号。");
  command("join");
});
app.addEventListener("click", async event => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const kind = button.dataset.action;
  const card = Number(button.dataset.card);
  if (kind === "rules") document.querySelector("#rules").showModal();
  else if (kind === "chat-toggle") {
    chatPanel.hidden = !chatPanel.hidden;
    renderChat();
    if (!chatPanel.hidden) {
      chatLog.scrollTop = chatLog.scrollHeight;
      chatMessage.focus({preventScroll: true});
    }
  }
  else if (kind === "previous-trick" || kind === "scoring-piles") {
    recordKind = kind;
    renderRecords();
    recordsDialog.showModal();
  }
  else if (kind === "mode") {
    mode = button.dataset.mode;
    render();
  } else if (kind === "invite") {
    const link = location.origin + location.pathname + "#" + room.code;
    try {
      await navigator.clipboard.writeText(link);
      toast("邀请链接已复制");
    } catch {
      toast(link);
    }
  } else if (kind === "choose-reveal") {
    if (selected.has(card)) selected.delete(card);
    else selected.add(card);
    render();
  } else if (kind === "call-suit") {
    callSuit = card;
    render();
  } else {
    command(kind, kind === "reveal" ? [...selected] : card);
  }
});

render();
try {
  const saved = JSON.parse(sessionStorage.getItem("gongzhu-seat"));
  if (saved && (!roomInput || roomInput === saved.code)) {
    token = saved.token;
    receive(await send("/api/rooms/" + saved.code));
  }
} catch {
  token = "";
  sessionStorage.removeItem("gongzhu-seat");
}
setTimeout(poll, 850);
