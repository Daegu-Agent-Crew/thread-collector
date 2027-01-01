/**
 * Thread Collector — core collector
 *
 * Threads(스레드) 글 하나를 가져와, 같은 작성자가 이어 쓴 글까지 한 편의 글로 묶는다.
 * 이 모듈은 웹 API(`/api/collect`)와 AI 에이전트용 CLI(`cli.js`)가 그대로 같이 쓴다.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const FIXTURE_DIR = path.join(ROOT, 'fixtures');

/** 수집 과정에서 생긴, 사용자에게 그대로 보여 줄 수 있는 오류 */
export class CollectorError extends Error {
  constructor(code, message, { status = 400, hint = '' } = {}) {
    super(message);
    this.name = 'CollectorError';
    this.code = code;
    this.status = status;
    this.hint = hint;
  }
}

const THREADS_HOSTS = new Set([
  'threads.net',
  'www.threads.net',
  'threads.com',
  'www.threads.com',
  'm.threads.net',
  'm.threads.com',
]);

/* ------------------------------------------------------------------ *
 * 1. 주소 해석
 * ------------------------------------------------------------------ */

/**
 * Threads 글 주소를 해석한다.
 * 지원: /@handle/post/CODE, /t/CODE, /share/XXXX
 * @returns {{url:string, host:string, handle:string|null, code:string|null, kind:'post'|'short'}}
 */
export function parseThreadsUrl(input) {
  const raw = String(input ?? '').trim();
  if (!raw) {
    throw new CollectorError('invalid_url', '주소가 비어 있습니다.', {
      hint: 'https://www.threads.com/@아이디/post/코드 형식의 주소를 넣어 주세요.',
    });
  }
  // 스킴이 없으면 https로 본다.
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;

  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new CollectorError('invalid_url', '주소 형식을 알아볼 수 없습니다.', {
      hint: '예: https://www.threads.com/@username/post/ABC123',
    });
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new CollectorError('invalid_url', 'http/https 주소만 사용할 수 있습니다.');
  }

  const host = parsed.hostname.toLowerCase();
  if (!THREADS_HOSTS.has(host)) {
    throw new CollectorError('invalid_url', `Threads 주소가 아닙니다: ${host}`, {
      status: 400,
      hint: 'threads.com 또는 threads.net 주소를 넣어 주세요.',
    });
  }

  const parts = parsed.pathname.split('/').filter(Boolean);
  const handlePart = parts.find((p) => p.startsWith('@'));
  const handle = handlePart ? handlePart.slice(1) : null;

  const postIndex = parts.findIndex((p) => p === 'post' || p === 'p');
  let code = null;
  if (postIndex >= 0 && parts[postIndex + 1]) {
    code = parts[postIndex + 1];
  } else if (parts[0] === 't' && parts[1]) {
    code = parts[1];
  } else if (parts[0] === 'share' && parts[1]) {
    return {
      url: `https://www.threads.com/share/${parts[1]}`,
      host,
      handle: null,
      code: null,
      kind: 'short',
    };
  }

  if (!code) {
    throw new CollectorError(
      'not_a_post_url',
      '글 하나의 주소가 아닙니다.',
      {
        status: 400,
        hint: '프로필 주소가 아니라, 글이 열린 상태의 주소(.../@아이디/post/코드)를 넣어 주세요.',
      }
    );
  }

  if (!/^[A-Za-z0-9_-]{3,40}$/.test(code)) {
    throw new CollectorError('invalid_url', '글 코드가 올바르지 않습니다.', {
      hint: '주소 끝의 짧은 코드(예: Dd1MqfcG0aH)까지 복사했는지 확인해 주세요.',
    });
  }

  return {
    url: handle
      ? `https://www.threads.com/@${handle}/post/${code}`
      : `https://www.threads.com/t/${code}`,
    host,
    handle,
    code,
    kind: 'post',
  };
}

/* ------------------------------------------------------------------ *
 * 2. HTML 파싱
 * ------------------------------------------------------------------ */

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

export function decodeEntities(text = '') {
  return String(text)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeCodePoint(parseInt(dec, 10)))
    .replace(/&([a-z]+);/gi, (whole, name) =>
      Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, name.toLowerCase())
        ? NAMED_ENTITIES[name.toLowerCase()]
        : whole
    );
}

function safeCodePoint(code) {
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return '';
  try {
    return String.fromCodePoint(code);
  } catch {
    return '';
  }
}

function parseMetaTags(html) {
  const meta = {};
  const tagRe = /<meta\b[^>]*>/gi;
  let tag;
  while ((tag = tagRe.exec(html))) {
    const attrs = {};
    const attrRe = /([a-zA-Z:_-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
    let attr;
    while ((attr = attrRe.exec(tag[0]))) {
      attrs[attr[1].toLowerCase()] = attr[3] ?? attr[4] ?? attr[5] ?? '';
    }
    const key = (attrs.property || attrs.name || '').toLowerCase();
    if (key && attrs.content !== undefined && !(key in meta)) {
      meta[key] = decodeEntities(attrs.content);
    }
  }
  return meta;
}

function firstMatch(html, re) {
  const m = html.match(re);
  return m ? m[1] : null;
}

/** @type {{handle:string|null,name:string|null}} */
function parseAuthorTitle(title) {
  if (!title) return { name: null, handle: null };
  // "Mark Zuckerberg (@zuck) on Threads"
  const withHandle = title.match(/^(.*?)\s*\((?:&#064;|@)([A-Za-z0-9._]+)\)\s*(?:on Threads)?\s*$/i);
  if (withHandle) {
    return { name: decodeEntities(withHandle[1]).trim() || null, handle: withHandle[2] };
  }
  return { name: null, handle: null };
}

/** 본문으로 쓸 수 없는, 사이트 공통 제목 */
function isGenericTitle(title) {
  if (!title) return true;
  const t = title.trim().toLowerCase();
  return t === '' || t === 'threads' || t === 'threads의 글' || t === '스레드 콜렉터';
}

/**
 * Threads HTML에서 글 정보를 뽑는다.
 * - 크롤러 UA로 받은 페이지: <title>과 og: 메타태그에 본문/작성자가 들어 있다. (실제로 동작하는 경로)
 * - 로그인 상태/임베드 페이지: data-sjs JSON 안에 thread_items 구조가 들어 있다.
 */
export function parseThreadsHtml(html, { url = '' } = {}) {
  if (typeof html !== 'string' || html.length < 50) {
    throw new CollectorError('parse_failed', '페이지 내용을 읽지 못했습니다.');
  }

  const meta = parseMetaTags(html);
  const titleTag = firstMatch(html, /<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleTag ? decodeEntities(titleTag).trim() : '';

  const author = parseAuthorTitle(meta['og:title'] || meta['twitter:title'] || '');
  const canonical =
    decodeEntities(
      firstMatch(html, /<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i) || ''
    ) ||
    meta['og:url'] ||
    url;
  const timestamp =
    meta['article:published_time'] ||
    firstMatch(html, /"taken_at"\s*:\s*(\d{9,13})/) ||
    null;

  const jsonPosts = extractPostsFromJson(html);
  const metaText =
    !isGenericTitle(title) && title.length > 0
      ? title
      : meta['og:description'] || meta['twitter:description'] || '';

  const firstJson = jsonPosts[0] || null;

  let text = firstJson?.text || metaText || '';
  text = normalizeText(text);

  const handle = firstJson?.handle || author.handle || null;
  const name = firstJson?.name || author.name || null;

  if (!text) {
    throw new CollectorError('blocked', 'Threads가 이 글의 내용을 내려주지 않았습니다.', {
      status: 502,
      hint:
        'Threads가 로그인 화면으로 돌려보냈을 수 있습니다. 잠시 뒤 다시 시도하거나, 서버 환경변수 THREADS_COOKIE에 본인 스레드 세션 쿠키를 넣어 보세요.',
    });
  }

  const media = [];
  if (meta['og:image']) media.push(meta['og:image']);
  for (const post of jsonPosts) {
    for (const m of post.media || []) if (!media.includes(m)) media.push(m);
  }

  return {
    url: canonical,
    handle,
    name,
    text,
    timestamp: firstJson?.takenAt || timestamp || null,
    media,
    posts: jsonPosts,
    source: firstJson ? 'embedded-json' : 'og-meta',
  };
}

/** 사이트 공통 JSON 덩어리(script[type=application/json])를 모두 꺼낸다. */
function extractJsonRoots(html) {
  const roots = [];
  const re = /<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    const body = m[1].trim();
    if (!body || body.length < 30) continue;
    if (body.startsWith('<')) continue;
    try {
      roots.push(JSON.parse(body));
    } catch {
      // Threads는 가끔 JSON 앞뒤에 주석을 붙인다. 첫 { 와 마지막 } 사이만 다시 시도.
      const start = body.indexOf('{');
      const end = body.lastIndexOf('}');
      if (start >= 0 && end > start) {
        try {
          roots.push(JSON.parse(body.slice(start, end + 1)));
        } catch {
          /* 무시 */
        }
      }
    }
  }
  return roots;
}

/** JSON 트리를 돌며 게시물 모양의 객체를 찾는다. */
export function extractPostsFromJson(html) {
  const roots = extractJsonRoots(html);
  const posts = [];
  const seen = new Set();
  let visited = 0;

  const visit = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 40) return;
    if (++visited > 400000) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    const post = normalizePost(node);
    if (post && !seen.has(post.code)) {
      seen.add(post.code);
      posts.push(post);
    }
    for (const key of Object.keys(node)) {
      const value = node[key];
      if (value && typeof value === 'object') visit(value, depth + 1);
    }
  };

  for (const root of roots) visit(root, 0);
  return posts;
}

function normalizePost(node) {
  // { post: {...} } 형태를 벗겨 낸다.
  if (node.post && typeof node.post === 'object' && !node.caption) {
    return normalizePost(node.post);
  }
  const code = typeof node.code === 'string' ? node.code : null;
  const userId = node.pk && (typeof node.pk === 'string' || typeof node.pk === 'number') ? String(node.pk) : null;
  if (!code && !userId) return null;

  let text = '';
  if (node.caption && typeof node.caption === 'object' && typeof node.caption.text === 'string') {
    text = node.caption.text;
  } else if (typeof node.caption === 'string') {
    text = node.caption;
  } else if (typeof node.text === 'string' && typeof node.text_post_app_info !== 'undefined') {
    text = node.text;
  }
  if (!text) return null;

  const user = (node.user && typeof node.user === 'object' && node.user) || {};
  const media = [];
  const candidates = node.image_versions2?.candidates;
  if (Array.isArray(candidates) && candidates[0]?.url) media.push(candidates[0].url);
  if (Array.isArray(node.video_versions) && node.video_versions[0]?.url) {
    media.push(node.video_versions[0].url);
  }
  const takenRaw = node.taken_at ?? null;
  const takenAt =
    typeof takenRaw === 'number'
      ? new Date(takenRaw > 1e12 ? takenRaw : takenRaw * 1000).toISOString()
      : typeof takenRaw === 'string' && takenRaw
        ? takenRaw
        : null;

  return {
    code: code || userId,
    text: normalizeText(text),
    handle: user.username || node.username || null,
    name: user.full_name || null,
    takenAt,
    media,
  };
}

/* ------------------------------------------------------------------ *
 * 3. 글자 수 / 본문 정리
 * ------------------------------------------------------------------ */

export function normalizeText(text = '') {
  return String(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 단어 수. 공백으로 나눈 뒤, 문장부호만 있는 조각은 빼고 센다.
 * (한국어는 띄어쓰기 단위로 세는 것이 원 서비스와 같은 방식)
 */
export function countWords(text = '') {
  const tokens = String(text)
    .replace(/https?:\/\/\S+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .filter((token) => /[\p{L}\p{N}]/u.test(token));
  return tokens.length;
}

/* ------------------------------------------------------------------ *
 * 4. 가져오기 (fetch)
 * ------------------------------------------------------------------ */

const CRAWLER_UA = 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function httpGet(targetUrl, { ua, cookie, timeoutMs = 15000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(targetUrl, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': ua,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
        'cache-control': 'no-cache',
        pragma: 'no-cache',
        ...(cookie ? { cookie } : {}),
      },
    });
    const body = await res.text();
    return { status: res.status, url: res.url || targetUrl, body };
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new CollectorError('timeout', 'Threads 응답이 너무 늦습니다. (15초 초과)', { status: 504 });
    }
    throw new CollectorError('upstream_error', `Threads에 접속하지 못했습니다: ${err.message}`, {
      status: 502,
    });
  } finally {
    clearTimeout(timer);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 주소에서 글 코드만 뽑는다. 글 주소가 아니면 null. */
export function extractPostCode(url = '') {
  const m = String(url).match(/\/(?:post|p)\/([A-Za-z0-9_-]{3,40})|\/t\/([A-Za-z0-9_-]{3,40})/);
  return m ? m[1] || m[2] : null;
}

/* ------------------------------------------------------------------ *
 * 5. 한 편의 글로 묶기
 * ------------------------------------------------------------------ */

/** 첫 줄에서 글 제목을 만든다. */
export function makeTitle(text = '', fallback = 'Threads 글') {
  const line = String(text)
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !/^https?:\/\//.test(l));
  if (!line) return fallback;
  const cleaned = line.replace(/^[#>*\-\s]+/, '').replace(/[*_`]/g, '').trim();
  if (cleaned.length <= 80) return cleaned;
  const cut = cleaned.slice(0, 77);
  const lastSpace = cut.lastIndexOf(' ');
  const head = lastSpace > 40 ? cut.slice(0, lastSpace) : cut;
  return `${head.trim()}…`;
}

function firstLineSnippet(text, max = 80) {
  const line = String(text).split('\n').find((l) => l.trim());
  if (!line) return '';
  const t = line.trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export function formatTimestamp(iso, timeZone = 'Asia/Seoul') {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(d);
    const get = (type) => parts.find((part) => part.type === type)?.value || '';
    const hour = get('hour') === '24' ? '00' : get('hour');
    return `${get('year')}-${get('month')}-${get('day')} ${hour}:${get('minute')}`;
  } catch {
    return d.toISOString().slice(0, 16).replace('T', ' ');
  }
}

/** 번호가 붙은 스레드에서 전체 편수 힌트를 찾는다. (1/7, (3/7) 등) */
export function detectThreadHint(text) {
  const m = String(text).match(/\(?\s*(\d{1,2})\s*[/⁄]\s*(\d{1,2})\s*\)?/);
  if (!m) return null;
  const index = Number(m[1]);
  const total = Number(m[2]);
  if (index < 1 || total < 2 || index > total) return null;
  return { index, total };
}

export function composeArticle({ pages, author, timestamp, sourceUrl, timeZone = 'Asia/Seoul' }) {
  const title = makeTitle(pages[0]?.text || '', `${author?.handle ? `@${author.handle}` : 'Threads'}의 글`);
  const lines = [`# ${title}`, ''];
  if (author?.handle) {
    lines.push(`작성자: @${author.handle}${author.name ? ` (${author.name})` : ''}`);
  }
  const when = formatTimestamp(timestamp, timeZone);
  if (when) lines.push(`작성일: ${when}`);
  lines.push(`원문: ${sourceUrl}`);
  if (pages.length > 1) lines.push(`페이지: ${pages.length}`);
  lines.push('', '---', '');

  pages.forEach((page, i) => {
    if (i > 0) lines.push('', '---', '');
    if (pages.length > 1) {
      // 페이지 표시는 본문을 방해하지 않을 만큼만 남긴다.
      lines.push(`<!-- ${i + 1}/${pages.length} -->`);
    }
    lines.push(page.text);
  });

  return `${lines.join('\n').trim()}\n`;
}

/* ------------------------------------------------------------------ *
 * 6. 수집 실행
 * ------------------------------------------------------------------ */

export function listFixtures() {
  return ['thread-multipart', 'thread-single'].map((n) => `${n}.html`);
}

async function loadFixture(nameOrPath) {
  const safeName = String(nameOrPath || '').trim();
  if (!safeName) throw new CollectorError('fixture_not_found', '불러올 픽스처 이름이 없습니다.');
  const candidates = path.isAbsolute(safeName)
    ? [safeName]
    : [path.join(FIXTURE_DIR, safeName), path.resolve(process.cwd(), safeName)];
  for (const candidate of candidates) {
    try {
      return await readFile(candidate, 'utf8');
    } catch {
      /* 다음 후보 */
    }
  }
  throw new CollectorError('fixture_not_found', `픽스처 파일을 찾지 못했습니다: ${safeName}`, { status: 404 });
}

async function loadDemo() {
  const file = path.join(FIXTURE_DIR, 'demo-thread.json');
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    throw new CollectorError('fixture_not_found', `데모 데이터를 읽지 못했습니다: ${err.message}`, {
      status: 500,
    });
  }
}

/**
 * Threads 글을 수집한다.
 *
 * @param {object} options
 * @param {string} options.url            Threads 글 주소
 * @param {boolean} [options.autoContinue=true]  이어진 글 자동 수집
 * @param {number} [options.maxPages=50]  최대 페이지 수
 * @param {string} [options.fixture]      저장된 HTML로 시험 (파일 이름 또는 경로)
 * @param {boolean} [options.demo]        내장 데모 데이터로 응답
 * @param {string} [options.cookie]       Threads 세션 쿠키 (선택)
 * @param {number} [options.maxAttempts=2]
 * @param {number} [options.retryDelayMs=800]
 */
export async function collect(options = {}) {
  const autoContinue = options.autoContinue !== false;
  const maxPages = clampInt(options.maxPages, 1, 200, 50);
  const timeZone = options.timeZone || 'Asia/Seoul';

  if (options.demo) return collectDemo({ timeZone });

  const parsed = parseThreadsUrl(options.url);
  let page;
  let source = 'live';

  if (options.fixture) {
    const html = await loadFixture(options.fixture);
    page = parseThreadsHtml(html, { url: parsed.url });
    source = 'fixture';
  } else {
    const attempts = [];
    if (options.cookie) attempts.push({ ua: BROWSER_UA, cookie: options.cookie, label: 'browser+cookie' });
    attempts.push({ ua: CRAWLER_UA, label: 'crawler' });
    attempts.push({ ua: BROWSER_UA, label: 'browser' });

    let lastError = null;
    let finalUrl = parsed.url;

    for (const attempt of attempts) {
      for (let i = 0; i < Math.max(1, options.maxAttempts ?? 2); i += 1) {
        const res = await httpGet(parsed.url, { ua: attempt.ua, cookie: attempt.cookie });
        finalUrl = res.url;
        if (res.status === 404) {
          throw new CollectorError('not_found', '글을 찾을 수 없습니다. 삭제되었거나 비공개 글일 수 있습니다.', {
            status: 404,
          });
        }
        if (res.status === 429) {
          throw new CollectorError('rate_limited', 'Threads가 요청을 잠시 제한했습니다.', {
            status: 429,
            hint: '1~2분 뒤 다시 시도해 주세요.',
          });
        }
        try {
          page = parseThreadsHtml(res.body, { url: finalUrl });
          page.finalUrl = finalUrl;
          break;
        } catch (err) {
          lastError = err;
          if (i + 1 < Math.max(1, options.maxAttempts ?? 2)) await sleep(options.retryDelayMs ?? 800);
        }
      }
      if (page) break;
    }

    if (!page) {
      throw lastError instanceof CollectorError
        ? lastError
        : new CollectorError('upstream_error', 'Threads 페이지를 해석하지 못했습니다.', { status: 502 });
    }
    source = page.source;
  }

  assertPostPage(page, parsed, { strict: source !== 'fixture' });
  return buildResult({ parsedUrl: parsed, page, autoContinue, maxPages, timeZone, source });
}

/**
 * 요청한 글과 실제로 받은 페이지가 같은 글인지 확인한다.
 * Threads는 없는 글 주소를 홈 피드로 돌려보내는데, 그 화면에도 다른 글의 메타태그가 있어
 * 그대로 두면 엉뚱한 글이 수집된다.
 */
function assertPostPage(page, parsedUrl, { strict = true } = {}) {
  const code = extractPostCode(page.url);
  if (!code) {
    throw new CollectorError('not_found', '글을 찾을 수 없습니다. 삭제되었거나 비공개 글일 수 있습니다.', {
      status: 404,
      hint: '주소를 다시 확인해 주세요. 프로필 주소는 글 주소가 아닙니다.',
    });
  }
  if (
    strict &&
    parsedUrl.kind === 'post' &&
    parsedUrl.code &&
    code.toLowerCase() !== parsedUrl.code.toLowerCase()
  ) {
    throw new CollectorError('not_found', '요청한 글과 다른 페이지가 돌아왔습니다.', {
      status: 404,
      hint: '글이 삭제되었거나 주소가 잘못되었을 수 있습니다.',
    });
  }
}

function collectDemo({ timeZone }) {
  // 데모는 네트워크 없이 UI·테스트를 돌리기 위한 고정 데이터다.
  return loadDemo().then((demo) => {
    const pages = demo.pages.slice(0, 50).map((p, i) => ({
      index: i + 1,
      text: normalizeText(p.text),
      wordCount: countWords(p.text),
      url: `${demo.url}#${i + 1}`,
      timestamp: p.timestamp || null,
      media: [],
    }));
    const text = composeArticle({
      pages,
      author: demo.author,
      timestamp: demo.timestamp,
      sourceUrl: demo.url,
      timeZone,
    });
    return {
      ok: true,
      demo: true,
      url: demo.url,
      author: demo.author,
      displayName: demo.author.name || null,
      timestamp: demo.timestamp,
      pages,
      text,
      article: text,
      pageCount: pages.length,
      wordCount: pages.reduce((sum, p) => sum + p.wordCount, 0),
      complete: true,
      warnings: [],
      source: 'demo',
      fetchedAt: new Date().toISOString(),
    };
  });
}

function buildResult({ parsedUrl, page, autoContinue, maxPages, timeZone, source }) {
  const author = {
    handle: page.handle || parsedUrl.handle || null,
    name: page.name || null,
    url: page.handle ? `https://www.threads.com/@${page.handle}` : null,
  };

  let posts = [];
  if (autoContinue && Array.isArray(page.posts) && page.posts.length) {
    posts = page.posts.filter((p) => !author.handle || !p.handle || p.handle === author.handle);
    // 시간이 있으면 시간 순서로. 같으면 원래 순서 유지.
    posts = posts
      .map((p, i) => ({ p, i }))
      .sort((a, b) => {
        const ta = a.p.takenAt ? Date.parse(a.p.takenAt) : NaN;
        const tb = b.p.takenAt ? Date.parse(b.p.takenAt) : NaN;
        if (Number.isNaN(ta) || Number.isNaN(tb) || ta === tb) return a.i - b.i;
        return ta - tb;
      })
      .map(({ p }) => p);
  }

  const warnings = [];
  let pages;

  if (posts.length > 1) {
    pages = posts.slice(0, maxPages).map((p, i) => ({
      index: i + 1,
      text: p.text,
      wordCount: countWords(p.text),
      url: p.code ? `https://www.threads.com/@${author.handle || 'i'}/post/${p.code}` : page.url,
      timestamp: p.takenAt || null,
      media: p.media || [],
    }));
    if (posts.length > maxPages) {
      warnings.push(`최대 ${maxPages}페이지까지만 담았습니다.`);
    }
  } else {
    pages = [
      {
        index: 1,
        text: page.text,
        wordCount: countWords(page.text),
        url: page.url,
        timestamp: page.timestamp,
        media: page.media || [],
      },
    ];
  }

  // 번호가 붙은 스레드인데 이어진 글이 안 잡혔으면 솔직하게 알린다.
  let complete = !(autoContinue && posts.length > maxPages);
  const hint = detectThreadHint(pages[0]?.text || '');
  if (autoContinue && hint && pages.length < hint.total) {
    complete = false;
    warnings.push(
      `이 글은 ${hint.total}편짜리 스레드로 보이는데 ${pages.length}편만 수집했습니다. (이어진 글은 Threads가 로그인 없이 내려주지 않을 수 있습니다)`
    );
  }
  // Other authors' comments are not evidence of a missing continuation.
  // complete means no known omission in this response, not verified thread exhaustion.

  const text = composeArticle({
    pages,
    author,
    timestamp: page.timestamp,
    sourceUrl: page.url || parsedUrl.url,
    timeZone,
  });

  return {
    ok: true,
    url: page.url || parsedUrl.url,
    author,
    displayName: author.name,
    timestamp: page.timestamp,
    pages,
    text,
    article: text,
    pageCount: pages.length,
    wordCount: pages.reduce((sum, p) => sum + p.wordCount, 0),
    complete,
    warnings,
    source,
    fetchedAt: new Date().toISOString(),
    snippet: firstLineSnippet(pages[0]?.text || ''),
    title: makeTitle(pages[0]?.text || '', `${author.handle ? `@${author.handle}` : 'Threads'}의 글`),
    media: Array.from(new Set([...(page.media || []), ...pages.flatMap((p) => p.media || [])])),
  };
}

function clampInt(value, min, max, fallback) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
