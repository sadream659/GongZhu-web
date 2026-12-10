import { act, advance, DEFAULT_LOSS_LIMIT, ledHistory, legalPlay, points, POWER, score, startHand, suit } from "./game.mjs";

const ROOM = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/;
const MODES = ["solo", "open", "dark"];
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const HEARTBEAT = 15000;
const SEAT_TIMEOUT = 95000;
const MAX_BODY = 2048;
const CHAT_HISTORY_LIMIT = 30;
const WAITING_LIMIT = 32;
const response = (body, status = 200) => Response.json(body, {status, headers: {"Cache-Control": "no-store"}});
const error = (message, status) => response({error: message}, status);

function roomCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), byte => ALPHABET[byte % ALPHABET.length]).join("");
}

function player() {
  return {token: crypto.randomUUID(), last: Date.now()};
}

function playerView(room, code, seat, participant) {
  const game = room.game;
  const lobby = game.phase === "lobby";
  const dealing = game.phase === "deal";
  const hand = lobby || dealing || seat < 0 ? [] : game.hands[seat];
  const piles = game.piles ?? [];
  const showLowHearts = piles.filter(pile => pile.some(card => suit(card) === 1)).length <= 1;
  return {
    code, seat, host: room.players.findIndex(p => p?.token === room.hostToken), isHost: participant.token === room.hostToken,
    nickname: participant.nickname ?? "", names: (!lobby && game.names) || room.players.map(p => p?.nickname ?? ""),
    missingNames: room.players.filter(p => p && !p.nickname).length,
    lossLimit: (lobby ? room.lossLimit : game.lossLimit) ?? DEFAULT_LOSS_LIMIT,
    seats: room.players.map(Boolean), waitingCount: room.waiting.length, mode: game.mode, phase: game.phase, step: game.step,
    round: game.round, totals: game.totals, opening: game.opening, shown: Object.entries(game.shown || {}),
    autoShown: game.autoShown ?? null, ledSuits: ledHistory(game),
    dealer: game.dealer, nextDealer: game.nextDealer, turn: game.turn, number: game.number, trick: game.trick, lastWinner: game.lastWinner,
    called: game.called, teams: game.mode === "open" || game.publicTeams || game.phase === "result" ? game.teams : null,
    isPartner: game.called != null && hand.includes(game.called),
    counts: lobby ? [] : game.hands.map(cards => cards.length), hand, revealCount: game.revealCount,
    legal: seat === game.turn && game.phase === "play" ? legalPlay(game, seat) : [],
    result: game.result, losers: game.losers,
    previousTrick: game.previousTrick ?? null,
    chat: !lobby && seat >= 0 ? (room.chat ?? []) : [],
    scoringTotals: piles.map(pile => score(pile, game.shown).total),
    scoringPiles: piles.map(pile => pile.flatMap(card => {
      if (card === POWER) return [[card, 0, Object.hasOwn(game.shown, POWER) ? 4 : 2]];
      const value = points(card, game.shown);
      const lowHeart = suit(card) === 1 && card % 13 < 3;
      return value || (showLowHearts && lowHeart) ? [[card, value]] : [];
    }).sort(([a], [b]) => b % 13 - a % 13 || a - b)),
  };
}

async function parseBody(request) {
  const text = await request.text();
  if (text.length > MAX_BODY) throw new Error("body");
  const data = JSON.parse(text);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("body");
  return data;
}

async function createRoom(db, data) {
  const creator = player();
  const mode = MODES.includes(data.mode) ? data.mode : "solo";
  const room = {hostToken:creator.token, waiting:[creator], players:[null, null, null, null],
    game:{phase:"lobby", mode, step:0}};
  for (let retry = 0; retry < 6; retry++) {
    const code = roomCode();
    const write = await db.prepare("INSERT OR IGNORE INTO rooms (code, updated, state) VALUES (?, ?, ?)")
      .bind(code, Date.now(), JSON.stringify(room)).run();
    if (write.meta.changes) return response({...playerView(room, code, -1, creator), token:creator.token}, 201);
  }
  return error("创建房间失败，请再试一次。", 503);
}

function assignHost(room) {
  const active = [...room.players.filter(Boolean), ...room.waiting];
  if (!active.some(p => p.token === room.hostToken)) room.hostToken = active[0]?.token ?? null;
}

function updateRoom(room, now) {
  const waitingBefore = room.waiting.length;
  room.waiting = room.waiting.filter(p => now - p.last < SEAT_TIMEOUT);
  let changed = room.waiting.length !== waitingBefore;
  room.players.forEach((seat, index) => {
    if (seat && now - seat.last >= SEAT_TIMEOUT) {
      room.players[index] = null;
      changed = true;
    }
  });
  assignHost(room);
  if (changed && room.game.phase === "lobby") room.game.step++;
  return advance(room.game, now, seat => Boolean(room.players[seat])) || changed;
}

function seatsAction(room, seat, participant, data, now) {
  const game = room.game;
  if (data.kind === "leave") {
    if (seat >= 0) room.players[seat] = null;
    else room.waiting = room.waiting.filter(p => p !== participant);
    assignHost(room);
    if (game.phase === "lobby") game.step++;
    return true;
  }
  if (seat < 0 && game.phase !== "lobby") return false;
  if (participant.token === room.hostToken) {
    if (data.kind === "mode" && game.phase === "lobby" && MODES.includes(data.value)) {
      game.mode = data.value;
      return true;
    }
    if (data.kind === "start" && game.phase === "lobby" && seat >= 0) {
      game.lossLimit = room.lossLimit ?? DEFAULT_LOSS_LIMIT;
      game.names = room.players.map(p => p?.nickname ?? "");
      startHand(game, now, true);
      return true;
    }
    if (data.kind === "next" && game.phase === "result") {
      startHand(game, now, game.losers.length > 0);
      return true;
    }
    if (data.kind === "lobby" && game.phase === "result") {
      room.game = {phase: "lobby", mode: game.mode, step: game.step + 1};
      return true;
    }
  }
  return data.step === game.step && game.turn === seat && act(game, data.kind, data.value, now);
}

async function syncRoom(request, db, code, data) {
  const now = Date.now();
  const joining = data?.kind === "join";
  const token = request.headers.get("Authorization")?.match(/^Bearer ([0-9a-f-]{36})$/i)?.[1];
  for (let retry = 0; retry < 5; retry++) {
    const row = await db.prepare("SELECT version, updated, state FROM rooms WHERE code = ?").bind(code).first();
    if (!row || now - row.updated > 12 * 3600000) return error("房间不存在或已经关闭。", 404);
    const room = JSON.parse(row.state);
    room.waiting ??= [];
    room.hostToken ??= room.players[room.host]?.token ?? null;
    let seat = token ? room.players.findIndex(p => p?.token === token) : -1;
    let participant = seat >= 0 ? room.players[seat] : room.waiting.find(p => p.token === token);
    if (!joining && !participant) return error("你已离开这张牌桌，请重新加入。", 401);
    let changed = false, newToken;
    if (participant && participant.last <= now - HEARTBEAT) {
      participant.last = now;
      changed = true;
    }
    changed = updateRoom(room, now) || changed;
    if (joining && !participant) {
      if (room.waiting.length >= WAITING_LIMIT) return error("房间的旁观人数已满。", 409);
      participant = player();
      room.waiting.push(participant);
      newToken = participant.token;
      assignHost(room);
      if (room.game.phase === "lobby") room.game.step++;
      changed = true;
    } else if (data?.kind === "chat") {
      if (room.game.phase === "lobby" || seat < 0 || !participant.nickname) {
        return error("开局后，已入座的玩家可以聊天。", 403);
      }
      const message = typeof data.value === "string" ? data.value.trim() : "";
      if (!message || [...message].length > 200 || /[\p{Cc}\p{Bidi_Control}]/u.test(message)) {
        return error("请输入 1 到 200 个字符的单行消息。", 400);
      }
      if (participant.lastChat != null && now - participant.lastChat < 700) {
        return error("消息发得太快了，请稍等再发。", 429);
      }
      const chat = room.chat ??= [];
      chat.push({id: (chat.at(-1)?.id ?? 0) + 1, seat, nickname: participant.nickname, message});
      if (chat.length > CHAT_HISTORY_LIMIT) chat.shift();
      participant.lastChat = now;
      changed = true;
    } else if (data?.kind === "nickname") {
      if (room.game.phase !== "lobby") return error("发牌后暂时不能改昵称。", 409);
      const nickname = typeof data.value === "string" ? data.value.trim().normalize("NFKC") : "";
      if (!nickname || [...nickname].length > 16 || /[\p{Cc}\p{Bidi_Control}]/u.test(nickname)) {
        return error("请输入 1 到 16 个字符的昵称。", 400);
      }
      if ([...room.players, ...room.waiting].some(p => p && p !== participant && p.nickname?.toLowerCase() === nickname.toLowerCase())) {
        return error("这个昵称已有人使用，请换一个。", 409);
      }
      participant.nickname = nickname;
      room.game.step++;
      changed = true;
    } else if (data?.kind === "loss-limit") {
      if (participant.token !== room.hostToken) return error("只有房主可以设置负分线。", 403);
      if (room.game.phase !== "lobby") return error("发牌前才可以设置负分线。", 409);
      if (!Number.isSafeInteger(data.value) || Math.abs(data.value) < 1 || Math.abs(data.value) > 1000000) {
        return error("请输入 1 到 1000000 之间的整数，可带负号。", 400);
      }
      room.lossLimit = Math.abs(data.value);
      room.game.step++;
      changed = true;
    } else if (data?.kind === "seat") {
      if (room.game.phase !== "lobby") return error("发牌后不能换座。", 409);
      const target = data.value;
      if (!Number.isInteger(target) || target < -1 || target > 3) return error("请选择有效的座位。", 400);
      if (target >= 0 && !participant.nickname) return error("请先保存昵称，再选座。", 409);
      if (target !== seat) {
        if (target >= 0 && room.players[target]) return error("这个座位已有人，请选其他空位。", 409);
        if (seat >= 0) room.players[seat] = null;
        else room.waiting = room.waiting.filter(p => p !== participant);
        if (target >= 0) room.players[target] = participant;
        else room.waiting.push(participant);
        seat = target;
        room.game.step++;
        changed = true;
      }
    } else if (data && !joining) {
      if (data.kind === "start" && participant.token === room.hostToken && room.game.phase === "lobby" &&
          (seat < 0 || room.players.some(p => p && !p.nickname))) {
        return error("房主入座后即可发牌，未入座的玩家会进入旁观。", 409);
      }
      if (!seatsAction(room, seat, participant, data, now)) return error("这一步已经变化，请按牌桌当前提示操作。", 409);
      changed = true;
    }
    if (changed) {
      const write = await db.prepare("UPDATE rooms SET state = ?, updated = ?, version = version + 1 WHERE code = ? AND version = ?")
        .bind(JSON.stringify(room), now, code, row.version).run();
      if (!write.meta.changes) continue;
    }
    if (data?.kind === "leave") return response({left: true});
    return response({...playerView(room, code, seat, participant), ...(newToken ? {token: newToken} : {})});
  }
  return error("几位玩家同时操作，请再试一次。", 409);
}

export function buildWorker(assets) {
  return {
    async fetch(request, env) {
      const path = new URL(request.url).pathname;
      if (request.method === "GET" && assets[path]) {
        const [type, body] = assets[path];
        return new Response(body, {headers: {"Content-Type": type, "Cache-Control": "no-cache"}});
      }
      if (path === "/favicon.ico") return new Response(null, {status: 204});
      const code = path.startsWith("/api/rooms/") ? path.slice(11) : "";
      if (path !== "/api/rooms" && !ROOM.test(code)) return error("页面不存在。", 404);
      if (!["GET", "POST"].includes(request.method)) return error("请求方法不可用。", 405);
      let data = null;
      if (request.method === "POST") {
        try {
          data = await parseBody(request);
        } catch {
          return error("请求内容无效。", 400);
        }
      }
      if (!env.DB) return error("房间服务尚未连接数据库。", 503);
      if (!code) return data ? createRoom(env.DB, data) : error("请选择创建房间或输入房间号。", 405);
      return syncRoom(request, env.DB, code, data);
    },
  };
}
