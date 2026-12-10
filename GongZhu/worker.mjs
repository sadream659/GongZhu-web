import { act, advance, ledHistory, legalPlay, startHand } from "./game.mjs";

const ROOM = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/;
const MODES = ["solo", "open", "dark"];
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const HEARTBEAT = 15000;
const SEAT_TIMEOUT = 95000;
const MAX_BODY = 2048;
const response = (body, status = 200) => Response.json(body, {status, headers: {"Cache-Control": "no-store"}});
const error = (message, status) => response({error: message}, status);

function roomCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), byte => ALPHABET[byte % ALPHABET.length]).join("");
}

function player() {
  return {token: crypto.randomUUID(), last: Date.now()};
}

function playerView(room, code, seat) {
  const game = room.game;
  const lobby = game.phase === "lobby";
  const dealing = game.phase === "deal";
  const hand = lobby || dealing ? [] : game.hands[seat];
  return {
    code, seat, host: room.host, seats: room.players.map(Boolean), mode: game.mode, phase: game.phase, step: game.step,
    round: game.round, totals: game.totals, opening: game.opening, shown: Object.entries(game.shown || {}),
    autoShown: game.autoShown ?? null, ledSuits: ledHistory(game),
    dealer: game.dealer, nextDealer: game.nextDealer, turn: game.turn, number: game.number, trick: game.trick, lastWinner: game.lastWinner,
    called: game.called, teams: game.mode === "open" || game.publicTeams || game.phase === "result" ? game.teams : null,
    isPartner: game.called != null && hand.includes(game.called),
    counts: lobby ? [] : game.hands.map(cards => cards.length), hand, revealCount: game.revealCount,
    legal: seat === game.turn && game.phase === "play" ? legalPlay(game, seat) : [],
    result: game.result, losers: game.losers,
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
  const seat = player();
  const mode = MODES.includes(data.mode) ? data.mode : "solo";
  const room = {host: 0, players: [seat, null, null, null], game: {phase: "lobby", mode, step: 0}};
  for (let retry = 0; retry < 6; retry++) {
    const code = roomCode();
    const write = await db.prepare("INSERT OR IGNORE INTO rooms (code, updated, state) VALUES (?, ?, ?)")
      .bind(code, Date.now(), JSON.stringify(room)).run();
    if (write.meta.changes) return response({...playerView(room, code, 0), token: seat.token}, 201);
  }
  return error("创建房间失败，请再试一次。", 503);
}

function updateRoom(room, now) {
  let changed = false;
  room.players.forEach((seat, index) => {
    if (seat && now - seat.last >= SEAT_TIMEOUT) {
      room.players[index] = null;
      changed = true;
    }
  });
  if (!room.players[room.host]) room.host = room.players.findIndex(Boolean);
  return advance(room.game, now, seat => Boolean(room.players[seat])) || changed;
}

function seatsAction(room, seat, data, now) {
  const game = room.game;
  if (data.kind === "leave") {
    room.players[seat] = null;
    if (room.host === seat) room.host = room.players.findIndex(Boolean);
    return true;
  }
  if (seat === room.host) {
    if (data.kind === "mode" && game.phase === "lobby" && MODES.includes(data.value)) {
      game.mode = data.value;
      return true;
    }
    if (data.kind === "start" && game.phase === "lobby") {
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
    let seat = token ? room.players.findIndex(p => p?.token === token) : -1;
    if (!joining && seat < 0) return error("你已离开这张牌桌，请重新加入。", 401);
    let changed = false, newToken;
    if (seat >= 0 && room.players[seat].last <= now - HEARTBEAT) {
      room.players[seat].last = now;
      changed = true;
    }
    changed = updateRoom(room, now) || changed;
    if (joining && seat < 0) {
      seat = room.players.findIndex(p => p === null);
      if (room.game.phase !== "lobby") return error("这一场已经开打，请等房主返回大厅。", 409);
      if (seat < 0) return error("房间已满，四个座位均已入座。", 409);
      room.players[seat] = player();
      newToken = room.players[seat].token;
      if (room.host < 0) room.host = seat;
      changed = true;
    } else if (data && !joining) {
      if (!seatsAction(room, seat, data, now)) return error("这一步已经变化，请按牌桌当前提示操作。", 409);
      changed = true;
    }
    if (changed) {
      const write = await db.prepare("UPDATE rooms SET state = ?, updated = ?, version = version + 1 WHERE code = ? AND version = ?")
        .bind(JSON.stringify(room), now, code, row.version).run();
      if (!write.meta.changes) continue;
    }
    if (data?.kind === "leave") return response({left: true});
    return response({...playerView(room, code, seat), ...(newToken ? {token: newToken} : {})});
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
