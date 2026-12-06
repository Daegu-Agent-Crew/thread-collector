#!/usr/bin/env node
/**
 * Thread Collector — web server
 *
 *   node server.js            # http://localhost:8787
 *   PORT=3000 node server.js
 *
 * 정적 프런트엔드와 POST /api/collect 를 한 프로세스에서 같이 서비스한다.
 * 외부 의존성 없음 (Node 18+ 내장 모듈만 사용).
 */

import http from 'node:http';
import { createReadStream } from 'node:fs';
import { stat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collect, CollectorError, formatTimestamp } from './src/collector.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const MAX_BODY_BYTES = 64 * 1024;
const ALLOW_FIXTURE = process.env.ALLOW_FIXTURE === '1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', CORS_ORIGIN);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload, null, 2);
  setCors(res);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new CollectorError('payload_too_large', '요청 본문이 너무 큽니다.', { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handleCollect(req, res, url) {
  let payload = {};
  try {
    const raw = await readBody(req);
    if (raw.trim()) payload = JSON.parse(raw);
  } catch (err) {
    if (err instanceof CollectorError) return sendJson(res, err.status, { ok: false, error: errorBody(err) });
    return sendJson(res, 400, {
      ok: false,
      error: { code: 'invalid_json', message: '요청 본문이 올바른 JSON이 아닙니다.' },
    });
  }

  const demo =
    payload.demo === true ||
    payload.demo === '1' ||
    url.searchParams.get('demo') === '1';

  try {
    const result = await collect({
      url: payload.url,
      autoContinue: payload.autoContinue ?? payload.follow ?? true,
      maxPages: payload.maxPages,
      demo,
      fixture: ALLOW_FIXTURE && typeof payload.fixture === 'string' ? payload.fixture : undefined,
      cookie: process.env.THREADS_COOKIE || undefined,
    });
    return sendJson(res, 200, result);
  } catch (err) {
    if (err instanceof CollectorError) {
      return sendJson(res, err.status, { ok: false, url: payload.url || null, error: errorBody(err) });
    }
    console.error('[collect] unexpected error:', err);
    return sendJson(res, 500, {
      ok: false,
      error: { code: 'internal_error', message: '수집 중 알 수 없는 오류가 발생했습니다.' },
    });
  }
}

function errorBody(err) {
  return {
    code: err.code,
    message: err.message,
    ...(err.hint ? { hint: err.hint } : {}),
  };
}

async function serveStatic(req, res, pathname) {
  const rel = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
  const filePath = path.join(PUBLIC_DIR, path.normalize(rel));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== path.join(PUBLIC_DIR, 'index.html')) {
    return sendJson(res, 403, { ok: false, error: { code: 'forbidden', message: '접근할 수 없는 경로입니다.' } });
  }
  let info;
  try {
    info = await stat(filePath);
  } catch {
    // SPA 폴백
    const indexPath = path.join(PUBLIC_DIR, 'index.html');
    try {
      const body = await readFile(indexPath);
      res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-cache' });
      return res.end(body);
    } catch {
      return sendJson(res, 404, { ok: false, error: { code: 'not_found', message: '파일이 없습니다.' } });
    }
  }
  if (info.isDirectory()) return serveStatic(req, res, path.join(rel, 'index.html'));

  res.writeHead(200, {
    'content-type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
    'content-length': info.size,
    'cache-control': filePath.endsWith('index.html') ? 'no-cache' : 'public, max-age=300',
  });
  createReadStream(filePath).pipe(res);
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    if (req.method === 'OPTIONS') {
      setCors(res);
      res.writeHead(204);
      return res.end();
    }

    if (url.pathname === '/api/collect') {
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST, OPTIONS');
        return sendJson(res, 405, { ok: false, error: { code: 'method_not_allowed', message: 'POST로 요청해 주세요.' } });
      }
      return handleCollect(req, res, url);
    }

    if (url.pathname === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        service: 'thread-collector',
        version: '1.0.0',
        time: new Date().toISOString(),
      });
    }

    if (url.pathname === '/api/demo') {
      return sendJson(res, 200, await collect({ demo: true, timeZone: 'Asia/Seoul' }).catch((err) => ({
        ok: false,
        error: { code: err.code || 'demo_failed', message: err.message },
      })));
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendJson(res, 405, { ok: false, error: { code: 'method_not_allowed', message: '지원하지 않는 메서드입니다.' } });
    }

    return serveStatic(req, res, url.pathname);
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const server = createServer();
  server.listen(PORT, HOST, () => {
    const shown = HOST === '0.0.0.0' ? 'localhost' : HOST;
    console.log(`🧵 Thread Collector  http://${shown}:${PORT}`);
    console.log(`   API   POST /api/collect   (데모: {"demo":true})`);
    console.log(`   시각  ${formatTimestamp(new Date().toISOString())} KST`);
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
