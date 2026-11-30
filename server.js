// Local / Docker runtime for KathaBarta.
//
// Mirrors the Cloudflare deployment (wrangler.jsonc) without wrangler:
//   - /api/*  -> the unmodified Cloudflare Worker in ./worker.js
//   - else    -> static files from this directory (same exclusions as .assetsignore)
//
// Zero dependencies: Node 20+ ships fetch, Request, Response, FormData, Blob,
// atob and btoa, which is everything worker.js uses.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import worker from "./worker.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || "0.0.0.0";

// Never serve these, even if they end up in the image.
const BLOCKED = new Set(
  fs
    .readFileSync(path.join(ROOT, ".assetsignore"), "utf8")
    .split("\n")
    .map((l) => l.trim().replace(/\/$/, ""))
    .filter(Boolean)
);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8"
};

// The worker reads env.X like Cloudflare bindings; hand it process.env.
const env = {
  SARVAM_API_KEY: process.env.SARVAM_API_KEY || "",
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || ""
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      // Worker rejects > 10 MB itself; stop buffering well past that.
      if (size > 12 * 1024 * 1024) {
        reject(Object.assign(new Error("Payload too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function handleApi(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const body = hasBody ? await readBody(req) : undefined;

  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
    else if (v != null) headers.set(k, v);
  }

  const request = new Request(url, { method: req.method, headers, body });
  const response = await worker.fetch(request, env);

  const out = {};
  response.headers.forEach((v, k) => (out[k] = v));
  res.writeHead(response.status, out);
  res.end(Buffer.from(await response.arrayBuffer()));
}

function serveStatic(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, "http://x").pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }

  const rel = path.normalize(pathname).replace(/^[/\\]+/, "");
  const top = rel.split(/[/\\]/)[0];
  if (rel.includes("..") || BLOCKED.has(rel) || BLOCKED.has(top) || top.startsWith(".")) {
    res.writeHead(404).end("Not found");
    return;
  }

  let file = path.join(ROOT, rel || "index.html");
  try {
    if (fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
  } catch {
    // Cloudflare assets default to a 404 for unknown paths; match that.
    res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
    return;
  }

  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
      return;
    }
    const ext = path.extname(file).toLowerCase();
    const type = MIME[ext] || "application/octet-stream";
    // HTML and the service worker must revalidate, or offline updates stall.
    const noCache = ext === ".html" || path.basename(file) === "sw.js" || ext === ".json";
    // app.js + index.html + styles.css are ~690 KB raw; gzip takes them to ~150 KB,
    // which matters on the 2G/3G links this app is built for.
    const gzip =
      /^(text\/|application\/json|image\/svg)/.test(type) &&
      /\bgzip\b/.test(req.headers["accept-encoding"] || "");
    const headers = {
      "Content-Type": type,
      "Cache-Control": noCache ? "no-cache" : "public, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      Vary: "Accept-Encoding"
    };
    if (gzip) headers["Content-Encoding"] = "gzip";
    else headers["Content-Length"] = stat.size;
    res.writeHead(200, headers);
    if (req.method === "HEAD") return res.end();
    const stream = fs.createReadStream(file);
    if (gzip) stream.pipe(zlib.createGzip({ level: 6 })).pipe(res);
    else stream.pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  res.on("finish", () => {
    if (req.url.startsWith("/api/") || res.statusCode >= 400) {
      console.log(`${req.method} ${req.url} ${res.statusCode} ${Date.now() - started}ms`);
    }
  });
  try {
    if (req.url.startsWith("/api/")) await handleApi(req, res);
    else serveStatic(req, res);
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(err.status || 500, { "Content-Type": "application/json" });
    }
    res.end(JSON.stringify({ error: String(err.message || err) }));
  }
});

server.listen(PORT, HOST, () => {
  console.log(
    `KathaBarta on http://${HOST}:${PORT}  sarvam=${Boolean(env.SARVAM_API_KEY)} gemini=${Boolean(env.GEMINI_API_KEY)}`
  );
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => server.close(() => process.exit(0)));
}
