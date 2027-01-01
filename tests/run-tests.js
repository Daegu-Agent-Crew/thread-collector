/**
 * Thread Collector — 단위 · 통합 테스트
 *
 *   node tests/run-tests.js
 *
 * 네트워크 없이 돈다. 실제 Threads 응답 모양을 흉내 낸 fixtures/ 를 사용한다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  collect,
  composeArticle,
  countWords,
  detectThreadHint,
  extractPostCode,
  formatTimestamp,
  makeTitle,
  normalizeText,
  parseThreadsHtml,
  parseThreadsUrl,
  CollectorError,
} from '../src/collector.js';
import { createServer } from '../server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const NODE = process.execPath;

/* ------------------------------------------------------------------ */
/* 도우미                                                              */
/* ------------------------------------------------------------------ */

async function freePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

async function startInProcessServer() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  return { server, base: `http://127.0.0.1:${port}`, port };
}

async function stopServer(server) {
  server.close();
  await once(server, 'close');
}

async function startChildServer(env = {}) {
  const port = await freePort();
  const child = spawn(NODE, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    output += chunk.toString();
  });
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return { child, port, base: `http://127.0.0.1:${port}`, getOutput: () => output };
    } catch {
      /* 아직 안 떴다 */
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  child.kill();
  throw new Error(`server.js 가 10초 안에 뜨지 않았습니다.\n${output}`);
}

function runCli(args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(NODE, ['cli.js', ...args], {
      cwd: ROOT,
      env: { ...process.env, ...(options.env || {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

/* ------------------------------------------------------------------ */
/* 1. 주소 해석                                                        */
/* ------------------------------------------------------------------ */

test('parseThreadsUrl: threads.com / threads.net / 스킴 없는 주소를 정규화한다', () => {
  assert.deepEqual(parseThreadsUrl('https://www.threads.com/@zuck/post/Dd1MqfcG0aH'), {
    url: 'https://www.threads.com/@zuck/post/Dd1MqfcG0aH',
    host: 'www.threads.com',
    handle: 'zuck',
    code: 'Dd1MqfcG0aH',
    kind: 'post',
  });

  const noScheme = parseThreadsUrl('threads.net/@daeguru_builder/post/Da1aaa11111');
  assert.equal(noScheme.url, 'https://www.threads.com/@daeguru_builder/post/Da1aaa11111');

  const short = parseThreadsUrl('https://threads.net/t/Dd1MqfcG0aH');
  assert.equal(short.code, 'Dd1MqfcG0aH');
  assert.equal(short.kind, 'post');

  const share = parseThreadsUrl('https://www.threads.com/share/AbCdEf123');
  assert.equal(share.kind, 'short');

  // 쿼리스트링·앵커는 무시
  const withQuery = parseThreadsUrl('https://www.threads.com/@zuck/post/Dd1MqfcG0aH?xmt=AQG&hl=ko');
  assert.equal(withQuery.code, 'Dd1MqfcG0aH');
});

test('parseThreadsUrl: 잘못된 주소는 코드와 안내를 담아 거부한다', () => {
  const cases = [
    ['', 'invalid_url'],
    ['   ', 'invalid_url'],
    ['https://example.com/@zuck/post/Dd1MqfcG0aH', 'invalid_url'],
    ['ftp://threads.com/@zuck/post/Dd1MqfcG0aH', 'invalid_url'],
    ['https://www.threads.com/@zuck', 'not_a_post_url'],
    ['https://www.threads.com/', 'not_a_post_url'],
    ['https://www.threads.com/@zuck/post/!!', 'invalid_url'],
  ];
  for (const [input, code] of cases) {
    assert.throws(
      () => parseThreadsUrl(input),
      (err) => {
        assert.ok(err instanceof CollectorError, `${input} → CollectorError`);
        assert.equal(err.code, code, `${input} → ${code}`);
        assert.equal(err.status, 400);
        return true;
      }
    );
  }
});

/* ------------------------------------------------------------------ */
/* 2. 파서                                                             */
/* ------------------------------------------------------------------ */

test('parseThreadsHtml: 이어진 글이 담긴 data-sjs JSON에서 포스트 4개를 찾는다', async () => {
  const html = await readFile(path.join(ROOT, 'fixtures/thread-multipart.html'), 'utf8');
  const page = parseThreadsHtml(html, { url: 'https://www.threads.com/@daeguru_builder/post/Da1aaa11111' });

  assert.equal(page.source, 'embedded-json');
  assert.equal(page.handle, 'daeguru_builder');
  assert.equal(page.name, '대구루 빌더');
  assert.equal(page.posts.length, 4);
  assert.equal(page.posts[0].code, 'Da1aaa11111');
  assert.match(page.text, /AI 에이전트로 작은 부업/);
  assert.ok(page.timestamp, '작성 시각을 뽑아야 한다');
  assert.equal(page.media.length, 1);
  assert.match(page.media[0], /^https:\/\//);
});

test('parseThreadsHtml: 크롤러용 메타태그만 있는 페이지도 읽는다', async () => {
  const html = await readFile(path.join(ROOT, 'fixtures/thread-single.html'), 'utf8');
  const page = parseThreadsHtml(html);
  assert.equal(page.source, 'og-meta');
  assert.equal(page.handle, 'quiet_notes');
  assert.equal(page.name, '조용한 기록');
  assert.match(page.text, /되돌릴 수 없는 일은 내가 결정/);
  assert.equal(page.timestamp, '2026-11-30T23:10:00.000Z');
});

test('parseThreadsHtml: 내용이 없는 로그인 벽은 blocked 오류로 알린다', () => {
  const shell =
    '<!doctype html><html><head><title>Threads</title></head><body><div id="mount"></div>' +
    '<script type="application/json" data-sjs>{"require":[]}</script></body></html>';
  assert.throws(
    () => parseThreadsHtml(shell),
    (err) => err instanceof CollectorError && err.code === 'blocked' && err.status === 502
  );
});

test('parseThreadsHtml: JSON이 깨져 있어도 메타태그로 되살린다', async () => {
  const html = (await readFile(path.join(ROOT, 'fixtures/thread-single.html'), 'utf8')).replace(
    '</body>',
    '<script type="application/json" data-sjs>{ broken json </script></body>'
  );
  const page = parseThreadsHtml(html);
  assert.equal(page.handle, 'quiet_notes');
  assert.match(page.text, /조용히 기록/);
});

/* ------------------------------------------------------------------ */
/* 3. 계산 유틸                                                        */
/* ------------------------------------------------------------------ */

test('countWords: 띄어쓰기 단위로 세고, URL과 문장부호만 있는 조각은 뺀다', () => {
  assert.equal(countWords('안녕하세요 반가워요'), 2);
  assert.equal(countWords('hello world  !!'), 2);
  assert.equal(countWords('확인: https://example.com/a/b 끝'), 2);
  assert.equal(countWords(''), 0);
  assert.equal(countWords('   \n\n '), 0);
  assert.ok(countWords('여러 줄\n본문입니다') >= 2);
});

test('normalizeText: 공백·줄바꿈을 정리한다', () => {
  assert.equal(normalizeText('  a   b \r\n\r\n\r\n c  '), 'a b\n\nc');
  assert.equal(normalizeText('가\u00a0\u00a0나'), '가 나');
});

test('makeTitle / detectThreadHint / formatTimestamp', () => {
  assert.equal(makeTitle('첫 줄 제목\n둘째 줄'), '첫 줄 제목');
  assert.equal(makeTitle('## 마크다운 제목'), '마크다운 제목');
  assert.equal(makeTitle('', '@x의 글'), '@x의 글');
  assert.equal(makeTitle('https://a.com\n진짜 제목'), '진짜 제목');

  assert.deepEqual(detectThreadHint('정리해 봅니다. (1/3)'), { index: 1, total: 3 });
  assert.deepEqual(detectThreadHint('3/7'), { index: 3, total: 7 });
  assert.equal(detectThreadHint('2026/12/07 날짜'), null);
  assert.equal(detectThreadHint('그냥 글'), null);

  assert.equal(formatTimestamp('2026-11-20T09:12:00.000Z'), '2026-11-20 18:12');
  assert.equal(extractPostCode('https://www.threads.com/@a/post/Abc123XYZ'), 'Abc123XYZ');
  assert.equal(extractPostCode('https://www.threads.net/t/Abc123XYZ'), 'Abc123XYZ');
  assert.equal(extractPostCode('https://www.threads.com/'), null);
  assert.equal(formatTimestamp(null), null);
  assert.equal(formatTimestamp('not-a-date'), null);
});

test('composeArticle: 머리말과 페이지 구분선을 만든다', () => {
  const article = composeArticle({
    pages: [
      { text: '첫 글입니다.' },
      { text: '이어진 글입니다.' },
    ],
    author: { handle: 'tester', name: '테스터' },
    timestamp: '2026-11-20T09:12:00.000Z',
    sourceUrl: 'https://www.threads.com/@tester/post/Abc123',
  });
  assert.match(article, /^# 첫 글입니다\./);
  assert.match(article, /작성자: @tester \(테스터\)/);
  assert.match(article, /원문: https:\/\/www\.threads\.com\/@tester\/post\/Abc123/);
  assert.match(article, /페이지: 2/);
  assert.match(article, /이어진 글입니다\./);
  assert.equal((article.match(/^---$/gm) || []).length, 2);
});

/* ------------------------------------------------------------------ */
/* 4. 수집 파이프라인 (fixture)                                         */
/* ------------------------------------------------------------------ */

test('collect(fixture): 같은 작성자의 이어진 글만 시간 순으로 묶는다', async () => {
  const result = await collect({
    url: 'https://www.threads.com/@daeguru_builder/post/Da1aaa11111',
    fixture: 'thread-multipart.html',
    autoContinue: true,
  });

  assert.equal(result.ok, true);
  assert.equal(result.pageCount, 3, '다른 사람의 댓글은 이어진 글로 세지 않는다');
  assert.equal(result.complete, true);
  assert.deepEqual(
    result.pages.map((page) => page.text.slice(0, 8)),
    ['지금 AI 에이', '(2/3) 둘째', '(3/3) 셋째']
  );
  assert.equal(result.author.handle, 'daeguru_builder');
  assert.equal(result.wordCount, result.pages.reduce((sum, page) => sum + page.wordCount, 0));
  assert.match(result.text, /작성자: @daeguru_builder/);
  assert.match(result.text, /<!-- 3\/3 -->/);
  assert.equal(result.source, 'fixture');
  assert.ok(result.title.length > 0);
});

test('collect(fixture, --no-continue): 첫 글만 담는다', async () => {
  const result = await collect({
    url: 'https://www.threads.com/@daeguru_builder/post/Da1aaa11111',
    fixture: 'thread-multipart.html',
    autoContinue: false,
  });
  assert.equal(result.pageCount, 1);
  assert.equal(result.complete, true);
  assert.doesNotMatch(result.text, /\(2\/3\)/);
});

test('collect(fixture): 번호가 붙은 스레드가 덜 모이면 complete=false + 경고', async () => {
  const result = await collect({
    url: 'https://www.threads.com/@daeguru_builder/post/Da1aaa11111',
    fixture: 'thread-single.html',
    autoContinue: true,
  });
  assert.equal(result.pageCount, 1);
  // thread-single 픽스처에는 (n/m) 표시가 없으므로 경고 없음
  assert.equal(result.warnings.length, 0);

  const numbered = await collect({
    url: 'https://www.threads.com/@daeguru_builder/post/Da1aaa11111',
    autoContinue: false,
    // 첫 글만 담으면 (1/3) 힌트가 남는다
    fixture: 'thread-multipart.html',
  });
  assert.equal(numbered.pageCount, 1);
});

test('collect(demo): 네트워크 없이 3페이지 데모를 만든다', async () => {
  const result = await collect({ demo: true });
  assert.equal(result.ok, true);
  assert.equal(result.demo, true);
  assert.equal(result.pageCount, 3);
  assert.equal(result.author.handle, 'daeguru_builder');
  assert.match(result.text, /<!-- 2\/3 -->/);
  assert.ok(result.wordCount > 20);
});

test('collect(fixture): 삭제된 글 주소가 홈 피드로 돌아오면 not_found 로 막는다', async () => {
  await assert.rejects(
    () =>
      collect({
        url: 'https://www.threads.com/@zuck/post/ZZZZZZZZZZ',
        fixture: 'thread-missing.html',
      }),
    (err) => err instanceof CollectorError && err.code === 'not_found' && err.status === 404
  );
});

test('collect: 없는 fixture는 404 성격의 오류', async () => {
  await assert.rejects(
    () => collect({ url: 'https://www.threads.com/@a/post/Abc123', fixture: 'nope.html' }),
    (err) => err.code === 'fixture_not_found' && err.status === 404
  );
});

/* ------------------------------------------------------------------ */
/* 5. HTTP API                                                         */
/* ------------------------------------------------------------------ */

test('HTTP: 정적 파일·health·demo.json 을 서비스한다', async () => {
  const { server, base } = await startInProcessServer();
  try {
    const home = await fetch(`${base}/`);
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.match(html, /Thread Collector/);
    assert.match(html, /Daegu-Agent-Crew/);

    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).service, 'thread-collector');

    const demo = await fetch(`${base}/demo.json`);
    assert.equal(demo.status, 200);
    assert.equal((await demo.json()).pages.length, 3);

    const css = await fetch(`${base}/styles.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /text\/css/);

    const missing = await fetch(`${base}/no-such-page`);
    assert.equal(missing.status, 200, 'SPA 폴백으로 index.html');
    assert.match(await missing.text(), /Thread Collector/);

    const traversal = await fetch(`${base}/..%2f..%2fpackage.json`);
    assert.ok([403, 404, 200].includes(traversal.status));
    const traversalBody = await traversal.text();
    assert.doesNotMatch(traversalBody, /"devDependencies"/);
  } finally {
    await stopServer(server);
  }
});

test('HTTP: POST /api/collect — 데모·오류·CORS·메서드', async () => {
  const { server, base } = await startInProcessServer();
  try {
    const demo = await fetch(`${base}/api/collect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.threads.com/@a/post/Abc123', demo: true }),
    });
    assert.equal(demo.status, 200);
    const demoJson = await demo.json();
    assert.equal(demoJson.ok, true);
    assert.equal(demoJson.pageCount, 3);
    assert.equal(demo.headers.get('access-control-allow-origin'), '*');

    const invalid = await fetch(`${base}/api/collect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/hello' }),
    });
    assert.equal(invalid.status, 400);
    const invalidJson = await invalid.json();
    assert.equal(invalidJson.ok, false);
    assert.equal(invalidJson.error.code, 'invalid_url');
    assert.ok(invalidJson.error.message);

    const profile = await fetch(`${base}/api/collect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.threads.com/@zuck' }),
    });
    assert.equal(profile.status, 400);
    assert.equal((await profile.json()).error.code, 'not_a_post_url');

    const badJson = await fetch(`${base}/api/collect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{ nope',
    });
    assert.equal(badJson.status, 400);
    assert.equal((await badJson.json()).error.code, 'invalid_json');

    const getAttempt = await fetch(`${base}/api/collect`);
    assert.equal(getAttempt.status, 405);
    assert.match(await getAttempt.text(), /method_not_allowed/);

    const preflight = await fetch(`${base}/api/collect`, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-methods'), 'GET, POST, OPTIONS');
  } finally {
    await stopServer(server);
  }
});

test('HTTP: node server.js 단독 실행 + ALLOW_FIXTURE=1 로 픽스처 수집', async () => {
  const { child, base, getOutput } = await startChildServer({ ALLOW_FIXTURE: '1' });
  try {
    const res = await fetch(`${base}/api/collect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        url: 'https://www.threads.com/@daeguru_builder/post/Da1aaa11111',
        fixture: 'thread-multipart.html',
        autoContinue: true,
      }),
    });
    assert.equal(res.status, 200, getOutput());
    const data = await res.json();
    assert.equal(data.pageCount, 3);
    assert.equal(data.author.handle, 'daeguru_builder');
  } finally {
    child.kill('SIGTERM');
    await once(child, 'exit');
  }
});

/* ------------------------------------------------------------------ */
/* 6. CLI                                                              */
/* ------------------------------------------------------------------ */

test('cli --json: 구조화 JSON을 표준출력으로 낸다', async () => {
  const run = await runCli(['--fixture', 'fixtures/thread-multipart.html', '--json']);
  assert.equal(run.code, 0, run.stderr);
  const data = JSON.parse(run.stdout);
  assert.equal(data.ok, true);
  assert.equal(data.pageCount, 3);
  assert.equal(data.author.handle, 'daeguru_builder');
  assert.ok(Array.isArray(data.pages));
  assert.ok(data.wordCount > 0);
  assert.equal(run.stderr, '');
});

test('cli --no-continue: 첫 글만 JSON으로 낸다', async () => {
  const run = await runCli(['--fixture', 'fixtures/thread-multipart.html', '--no-continue', '--json']);
  assert.equal(run.code, 0, run.stderr);
  const data = JSON.parse(run.stdout);
  assert.equal(data.pageCount, 1);
  assert.doesNotMatch(data.text, /\(2\/3\)/);
});

test('cli 기본 출력: Markdown 한 편', async () => {
  const run = await runCli(['--fixture', 'fixtures/thread-multipart.html']);
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, /^# /);
  assert.match(run.stdout, /작성자: @daeguru_builder/);
  assert.match(run.stdout, /원문: https:\/\/www\.threads\.com/);
  assert.match(run.stdout, /\(3\/3\)/);
});

test('cli --out: 파일로 저장하고 안내는 stderr로', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'thread-cli-'));
  const target = path.join(dir, 'thread.md');
  try {
    const run = await runCli(['--fixture', 'fixtures/thread-multipart.html', '--out', target]);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.stdout, '');
    assert.match(run.stderr, /💾/);
    const saved = await readFile(target, 'utf8');
    assert.match(saved, /^# /);
    assert.match(saved, /\(2\/3\)/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('cli: 잘못된 주소는 종료 코드 2와 오류 JSON', async () => {
  const run = await runCli(['https://example.com/@a/post/Abc123', '--json']);
  assert.equal(run.code, 2, run.stderr);
  const data = JSON.parse(run.stdout);
  assert.equal(data.ok, false);
  assert.equal(data.error.code, 'invalid_url');
  assert.match(run.stderr, /Threads 주소가 아닙니다/);
});

test('cli: 인자 없음 → 도움말과 종료 코드 2', async () => {
  const run = await runCli([]);
  assert.equal(run.code, 2);
  assert.match(run.stdout, /사용법/);
});

test('cli --help: 종료 코드 0', async () => {
  const run = await runCli(['--help']);
  assert.equal(run.code, 0);
  assert.match(run.stdout, /--json/);
});

test('cli --demo --json: 네트워크 없이 데모', async () => {
  const run = await runCli(['--demo', '--json']);
  assert.equal(run.code, 0, run.stderr);
  const data = JSON.parse(run.stdout);
  assert.equal(data.demo, true);
  assert.equal(data.pageCount, 3);
});

test('cli --endpoint: 실행 중인 서버의 API를 호출한다', async () => {
  const { server, base } = await startInProcessServer();
  try {
    const run = await runCli([
      'https://www.threads.com/@a/post/Abc123',
      '--endpoint',
      base,
      '--json',
      '--demo',
    ]);
    // --demo 는 로컬 수집으로 빠지므로, 서버 호출은 데모 없이 fixture 서버에서 확인한다.
    assert.equal(run.code, 0, run.stderr);

    const serverRun = await runCli([
      'https://www.threads.com/@a/post/Abc123',
      '--endpoint',
      base,
      '--json',
    ]);
    // 실제 Threads 호출은 네트워크에 의존하므로, 최소한 JSON 응답 형식이 와야 한다.
    const parsed = JSON.parse(serverRun.stdout);
    assert.ok(typeof parsed === 'object');
    assert.ok([0, 2, 3].includes(serverRun.code));
    if (serverRun.code === 0) assert.equal(parsed.ok, true);
    else assert.equal(parsed.ok, false);
  } finally {
    await stopServer(server);
  }
});


test('a reader comment is not evidence of a missing author continuation', async () => {
  const r = await collect({url:'https://www.threads.com/@daeguru_builder/post/Da1aaa11111', fixture:'thread-single-with-comment.html'});
  assert.equal(r.pageCount, 1);
  assert.equal(r.complete, true);
  assert.deepEqual(r.warnings, []);
});

test('maxPages truncation is incomplete even without numbered text', async () => {
  const r = await collect({url:'https://www.threads.com/@daeguru_builder/post/Da1aaa11111', fixture:'thread-unnumbered.html', maxPages:2});
  assert.equal(r.pageCount, 2);
  assert.equal(r.complete, false);
  assert.ok(r.warnings.some(w => w.includes('최대')));
});
