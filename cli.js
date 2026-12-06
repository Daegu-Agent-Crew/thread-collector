#!/usr/bin/env node
/**
 * Thread Collector — AI 에이전트용 CLI
 *
 *   node cli.js <threads-url>                 # Markdown 한 편으로 출력
 *   node cli.js <threads-url> --json          # 구조화 JSON
 *   node cli.js <threads-url> --no-continue   # 이어진 글 없이 첫 글만
 *   node cli.js <threads-url> --out post.md   # 파일로 저장
 *   node cli.js --demo --json                 # 네트워크 없이 데모 데이터
 *
 * 종료 코드: 0 성공 · 2 사용법/주소 오류 · 3 수집 실패 · 4 파일 저장 실패
 */

import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { collect, CollectorError } from './src/collector.js';

const HELP = `Thread Collector CLI — Threads(스레드)의 이어진 글을 한 편으로 모읍니다.

사용법
  node cli.js <threads-url> [옵션]

옵션
  --json                결과를 JSON으로 출력 (에이전트가 파싱하기 좋음)
  --no-continue         이어진 글을 따라가지 않고 첫 글만
  --out <path>          결과를 파일로 저장 (기본 확장자 .md)
  --fixture <file>      저장된 HTML로 시험 (네트워크 없음)
  --demo                내장 데모 데이터로 실행
  --endpoint <url>      직접 수집하지 않고 실행 중인 서버의 /api/collect 호출
  --max-pages <n>       최대 페이지 수 (기본 50)
  --quiet               오류 메시지 외의 안내를 출력하지 않음
  --help, -h            이 도움말

예시
  node cli.js https://www.threads.com/@zuck/post/Dd1MqfcG0aH --json
  node cli.js https://threads.net/t/Dd1MqfcG0aH --out thread.md

종료 코드
  0 성공 · 2 사용법/주소 오류 · 3 수집 실패 · 4 파일 저장 실패`;

function parseArgs(argv) {
  const opts = {
    url: null,
    json: false,
    autoContinue: true,
    out: null,
    fixture: null,
    demo: false,
    endpoint: null,
    maxPages: null,
    quiet: false,
    help: false,
  };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case '--json':
        opts.json = true;
        break;
      case '--no-continue':
        opts.autoContinue = false;
        break;
      case '--out':
      case '-o':
        opts.out = argv[++i];
        if (!opts.out) throw usageError('--out 뒤에 파일 경로가 필요합니다.');
        break;
      case '--fixture':
        opts.fixture = argv[++i];
        if (!opts.fixture) throw usageError('--fixture 뒤에 파일 경로가 필요합니다.');
        break;
      case '--demo':
        opts.demo = true;
        break;
      case '--endpoint':
        opts.endpoint = argv[++i];
        if (!opts.endpoint) throw usageError('--endpoint 뒤에 서버 주소가 필요합니다.');
        break;
      case '--max-pages':
        opts.maxPages = Number(argv[++i]);
        if (!Number.isFinite(opts.maxPages)) throw usageError('--max-pages 뒤에 숫자가 필요합니다.');
        break;
      case '--quiet':
        opts.quiet = true;
        break;
      case '--help':
      case '-h':
        opts.help = true;
        break;
      default:
        if (arg.startsWith('-')) throw usageError(`알 수 없는 옵션입니다: ${arg}`);
        rest.push(arg);
    }
  }
  opts.url = rest[0] || null;
  if (rest.length > 1) throw usageError(`주소는 하나만 넣어 주세요: ${rest.join(', ')}`);
  return opts;
}

function usageError(message) {
  const err = new Error(message);
  err.usage = true;
  return err;
}

async function callEndpoint(endpoint, body) {
  const base = endpoint.replace(/\/+$/, '');
  const target = base.endsWith('/api/collect') ? base : `${base}/api/collect`;
  const res = await fetch(target, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!data) throw new CollectorError('upstream_error', `서버 응답을 해석하지 못했습니다 (${res.status})`, { status: 502 });
  if (!res.ok || data.ok === false) {
    const e = data.error || {};
    throw new CollectorError(e.code || 'upstream_error', e.message || `서버 오류 ${res.status}`, {
      status: res.status,
      hint: e.hint || '',
    });
  }
  return data;
}

function outputPathFor(out) {
  if (path.extname(out)) return out;
  return `${out}.md`;
}

async function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`✖ ${err.message}\n\n${HELP}\n`);
    return 2;
  }

  if (opts.help || (!opts.url && !opts.demo && !opts.fixture)) {
    process.stdout.write(`${HELP}\n`);
    return opts.help ? 0 : 2;
  }

  try {
    const result =
      opts.demo || opts.fixture
        ? await collect({
            url: opts.url || 'https://www.threads.com/@demo/post/Demo00001',
            demo: opts.demo,
            fixture: opts.fixture,
            autoContinue: opts.autoContinue,
            maxPages: opts.maxPages ?? undefined,
          })
        : opts.endpoint
          ? await callEndpoint(opts.endpoint, {
              url: opts.url,
              autoContinue: opts.autoContinue,
              maxPages: opts.maxPages ?? undefined,
            })
          : await collect({
              url: opts.url,
              autoContinue: opts.autoContinue,
              maxPages: opts.maxPages ?? undefined,
            });

    const payload = opts.json
      ? `${JSON.stringify(result, null, 2)}\n`
      : `${result.text.endsWith('\n') ? result.text : `${result.text}\n`}`;

    if (opts.out) {
      const target = outputPathFor(opts.out);
      try {
        await writeFile(target, payload, 'utf8');
      } catch (err) {
        process.stderr.write(`✖ 파일을 저장하지 못했습니다: ${err.message}\n`);
        return 4;
      }
      if (!opts.quiet) {
        process.stderr.write(`💾 ${target} · ${result.pageCount}페이지 · ${result.wordCount}단어\n`);
      }
    } else {
      process.stdout.write(payload);
    }
    return 0;
  } catch (err) {
    const code = err instanceof CollectorError ? err.code : 'unknown';
    const message = err?.message || String(err);
    if (opts.json) {
      process.stdout.write(
        `${JSON.stringify({ ok: false, error: { code, message, ...(err.hint ? { hint: err.hint } : {}) } }, null, 2)}\n`
      );
    }
    process.stderr.write(`✖ ${message}${err.hint ? `\n  → ${err.hint}` : ''}\n`);
    // 주소 자체가 잘못된 경우는 사용법 오류(2)로 구분한다.
    if (code === 'invalid_url' || code === 'not_a_post_url') return 2;
    return 3;
  }
}

main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
