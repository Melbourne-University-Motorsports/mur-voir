// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../lite/static/", import.meta.url));
const option = (name, fallback) => process.argv[process.argv.indexOf(name) + 1] ?? fallback;
const port = process.argv.includes("--port") ? Number(option("--port", "5808")) : 5808;
const host = process.argv.includes("--host") ? option("--host", "0.0.0.0") : "0.0.0.0";
const backend = new URL(process.argv.includes("--backend") ? option("--backend") : "http://127.0.0.1:8090");
// mediamtx's WHEP server for the car camera, next to the telemetry backend unless --video says otherwise
const video = new URL(
  process.argv.includes("--video") ? option("--video") : `${backend.protocol}//${backend.hostname}:8889`
);
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png"
};

const agent = new http.Agent({ keepAlive: true, maxSockets: 64, maxFreeSockets: 16 });

function proxy(req, res, target) {
  const upstream = http.request(
    new URL(req.url, target),
    { agent, method: req.method, headers: { ...req.headers, host: target.host } },
    (reply) => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
      reply.on("error", () => res.destroy());
    }
  );
  res.on("close", () => {
    if (!res.writableEnded) upstream.destroy();
  });
  req.on("error", () => upstream.destroy());
  upstream.on("error", () => {
    if (!res.headersSent) {
      res.writeHead(502);
      res.end("Backend unavailable");
    } else {
      res.destroy();
    }
  });
  req.pipe(upstream);
}

const server = http.createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    if (pathname.startsWith("/api/")) return proxy(req, res, backend);
    if (pathname.startsWith("/video/")) return proxy(req, res, video);
    // This server never browses the host filesystem.
    if (pathname === "/logs") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end("[]");
    }
    const relative = pathname.slice(1) || "index.html";
    const filename = path.resolve(root, relative);
    if (!filename.startsWith(root)) {
      res.writeHead(403);
      return res.end();
    }
    const info = await stat(filename);
    if (!info.isFile()) throw new Error("Not a file");
    res.writeHead(200, {
      "Content-Type": types[path.extname(filename)] ?? "application/octet-stream",
      "Content-Length": info.size
    });
    createReadStream(filename).pipe(res);
  } catch {
    res.writeHead(404);
    res.end("Not found");
  }
});
function formatHeaders(headers) {
  return Object.entries(headers)
    .flatMap(([key, value]) => (Array.isArray(value) ? value.map((v) => `${key}: ${v}`) : `${key}: ${value}`))
    .join("\r\n");
}

server.on("upgrade", (req, socket, head) => {
  if (!req.url.startsWith("/api/")) return socket.destroy();
  const upstream = http.request(new URL(req.url, backend), {
    agent: false,
    headers: { ...req.headers, host: backend.host }
  });
  let peer = null;
  let closed = false;
  const abort = () => {
    if (closed) return;
    closed = true;
    peer?.destroy();
    socket.destroy();
    upstream.destroy();
  };
  const onReadable = () => {};
  socket.on("readable", onReadable);
  socket.on("end", abort);
  socket.on("close", abort);
  socket.on("error", abort);
  upstream.on("error", abort);
  upstream.on("response", (reply) => {
    socket.off("readable", onReadable);
    if (closed || socket.destroyed) {
      reply.destroy();
      return abort();
    }
    const statusLine = `HTTP/1.1 ${reply.statusCode} ${reply.statusMessage ?? ""}`;
    socket.write(`${statusLine}\r\n${formatHeaders(reply.headers)}\r\n\r\n`);
    reply.pipe(socket);
    reply.on("error", abort);
    reply.on("close", abort);
  });
  upstream.on("upgrade", (reply, peerSocket, peerHead) => {
    socket.off("readable", onReadable);
    if (closed || socket.destroyed) {
      peerSocket.destroy();
      return abort();
    }
    peer = peerSocket;
    peer.on("error", abort);
    peer.on("close", abort);
    socket.write(`HTTP/1.1 101 Switching Protocols\r\n${formatHeaders(reply.headers)}\r\n\r\n`);
    if (peerHead.length) socket.write(peerHead);
    if (head.length) peer.write(head);
    socket.pipe(peer).pipe(socket);
  });
  upstream.end();
});
server.listen(port, host, () =>
  console.log(
    `mur-voir Lite: http://${host === "0.0.0.0" ? "localhost" : host}:${port} (MUR backend ${backend}, video ${video})`
  )
);
