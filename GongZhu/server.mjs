import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { buildWorker } from "./worker.mjs";

const address = process.env.GONGZHU_BIND || "0.0.0.0";
const port = Number(process.env.PORT || 8080);
const databasePath = resolve(process.env.GONGZHU_DB || "data/rooms.sqlite");
const maxRequestBytes = 4096;
await mkdir(dirname(databasePath), {recursive:true});
const sqlite = new DatabaseSync(databasePath);
sqlite.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;");
if (!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'rooms'").get()) {
  const schema = await readFile(new URL("./drizzle/0000_rooms.sql", import.meta.url), "utf8");
  sqlite.exec("BEGIN IMMEDIATE");
  try {
    sqlite.exec(schema);
    sqlite.exec("COMMIT");
  } catch (error) {
    sqlite.exec("ROLLBACK");
    throw error;
  }
}
const DB = {
  prepare(text) {
    const statement = sqlite.prepare(text);
    return {
      bind(...params) {
        return {
          async first() { return statement.get(...params); },
          async run() { return {meta:{changes:Number(statement.run(...params).changes)}}; },
        };
      },
    };
  },
};
const assets = await Promise.all([
  ["/", "index.html", "text/html"],
  ["/style.css", "style.css", "text/css"],
  ["/app.js", "app.js", "text/javascript"],
].map(async ([url, file, type]) => [url, [type + "; charset=utf-8", await readFile(new URL("./public/" + file, import.meta.url))]]));
const worker = buildWorker(Object.fromEntries(assets));
const expired = sqlite.prepare("DELETE FROM rooms WHERE updated < ?");
const housekeeping = setInterval(() => expired.run(Date.now() - 12 * 3600 * 1000), 30 * 60 * 1000);
housekeeping.unref();

const server = createServer(async (incoming, outgoing) => {
  try {
    if (incoming.method === "GET" && incoming.url === "/healthz") {
      outgoing.writeHead(200, {"Content-Type":"text/plain; charset=utf-8", "Cache-Control":"no-store"}).end("ok");
      return;
    }
    const chunks = [];
    let length = 0;
    for await (const chunk of incoming.iterator({destroyOnReturn:false})) {
      length += chunk.length;
      if (length > maxRequestBytes) {
        outgoing.writeHead(413, {"Content-Type":"application/json", Connection:"close"}).end(JSON.stringify({error:"请求内容过大。"}));
        return;
      }
      chunks.push(chunk);
    }
    const url = new URL("http://localhost");
    const rawPath = (incoming.url || "/").split("?", 1)[0];
    url.pathname = rawPath;
    const headers = new Headers();
    if (incoming.headers.authorization) headers.set("Authorization", incoming.headers.authorization);
    if (incoming.headers["content-type"]) headers.set("Content-Type", incoming.headers["content-type"]);
    const request = new Request(url, {method:incoming.method, headers, body:incoming.method === "POST" ? Buffer.concat(chunks) : undefined});
    const response = await worker.fetch(request, {DB});
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error(error.message);
    if (!outgoing.headersSent) outgoing.writeHead(500, {"Content-Type":"application/json"});
    outgoing.end(JSON.stringify({error:"房间服务暂时不可用，请稍后重试。"}));
  }
});
server.listen(port, address, () => console.log("拱猪已启动，端口 " + server.address().port));

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    clearInterval(housekeeping);
    server.close(() => sqlite.close());
    server.closeIdleConnections();
  });
}
