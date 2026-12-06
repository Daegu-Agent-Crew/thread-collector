/**
 * Thread Collector — headless Chromium E2E 테스트
 *
 *   node server.js            (다른 터미널에서 켜 두거나, 이 스크립트가 직접 띄웁니다)
 *   node tests/e2e.js
 *
 * 데스크톱(1280×720)과 모바일(390×844)에서
 * 테마 전환 · 설정 모달 · 데모 수집 · 글자 크기 · 복사 · 저장 · 리스트 열기/삭제를 확인하고
 * 콘솔/페이지 오류가 0건인지 검사한다. 스크린샷은 downloads/ 에 남긴다.
 */

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DOWNLOAD_DIR = path.resolve(ROOT, '../../downloads');
const NODE = process.execPath;

const results = [];
let browser;
let child;
let base;

function ok(name, detail = '') {
  results.push({ ok: true, name });
  console.log(`✔ ${name}${detail ? ` — ${detail}` : ''}`);
}

function fail(name, error) {
  results.push({ ok: false, name, error });
  console.error(`✖ ${name}\n   ${String(error?.message || error).split('\n')[0]}`);
}

async function isVisible(page, selector) {
  return page
    .$$eval(selector, (els) => els.some((el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)))
    .catch(() => false);
}

async function step(name, fn) {
  try {
    const detail = await fn();
    ok(name, typeof detail === 'string' ? detail : '');
  } catch (err) {
    fail(name, err);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message} (기대: ${JSON.stringify(expected)}, 실제: ${JSON.stringify(actual)})`);
  }
}

async function freePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

async function startServer() {
  const port = await freePort();
  child = spawn(NODE, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (c) => {
    log += c.toString();
  });
  child.stderr.on('data', (c) => {
    log += c.toString();
  });
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return { port, log: () => log };
    } catch {
      /* 아직 */
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`서버가 뜨지 않았습니다.\n${log}`);
}

async function launchBrowser() {
  let puppeteer;
  try {
    puppeteer = (await import('puppeteer')).default;
  } catch {
    throw new Error('puppeteer 가 설치되어 있지 않습니다. `npm install` 후 다시 실행해 주세요.');
  }

  const launchOptions = {
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none'],
  };

  const env = { ...process.env };
  // 리눅스에서 흔한 라이브러리 경로를 자동으로 붙여 준다.
  const libCandidates = [
    '/workspace/work/libs/root/usr/lib/x86_64-linux-gnu',
    '/usr/lib/x86_64-linux-gnu',
    '/usr/lib/x86_64-linux-gnu/nss',
  ].filter((dir) => existsSync(dir));
  const extraLibs = libCandidates.filter((dir) => dir.startsWith('/workspace'));
  if (extraLibs.length) {
    env.LD_LIBRARY_PATH = [extraLibs.join(':'), env.LD_LIBRARY_PATH].filter(Boolean).join(':');
  }
  launchOptions.env = env;

  const explicit = process.env.PUPPETEER_EXECUTABLE_PATH || process.env.CHROME_PATH;
  if (explicit && existsSync(explicit)) {
    launchOptions.executablePath = explicit;
  } else {
    const candidates = [
      '/workspace/.tools/puppeteer-cache/chrome-headless-shell/linux-131.0.6778.204/chrome-headless-shell-linux64/chrome-headless-shell',
      '/workspace/work/pw-browsers/chromium-1255/chrome-linux64/chrome',
    ];
    const found = candidates.find((p) => existsSync(p));
    if (found) launchOptions.executablePath = found;
  }

  return puppeteer.launch(launchOptions);
}

function watchErrors(page, bucket) {
  page.on('console', (msg) => {
    if (msg.type() === 'error') bucket.push(`console: ${msg.text()}`);
  });
  page.on('pageerror', (err) => bucket.push(`pageerror: ${err.message}`));
  page.on('requestfailed', (req) => {
    const url = req.url();
    if (url.startsWith(base)) bucket.push(`requestfailed: ${url} (${req.failure()?.errorText})`);
  });
}

async function openPage(viewport, errors) {
  const page = await browser.newPage();
  await page.setViewport(viewport);
  watchErrors(page, errors);
  await page.goto(`${base}/`, { waitUntil: 'networkidle0' });
  await page.waitForSelector('#collectForm');
  return page;
}

async function setDemoMode(page, enabled) {
  await page.click('#settingsBtn');
  await page.waitForSelector('#settingsModal:not([hidden])');
  const isOn = await page.$eval('#demoToggle', (el) => el.checked);
  if (isOn !== enabled) await page.click('#demoToggle');
  await page.click('#settingsSaveBtn');
  await page.waitForSelector('#settingsModal[hidden]');
}

async function collectDemo(page) {
  await page.evaluate(() => {
    document.getElementById('urlInput').value = 'https://www.threads.com/@daeguru_builder/post/Da1aaa11111';
  });
  await page.click('#collectBtn');
  await page.waitForFunction(
    () => {
      const text = document.getElementById('statusText').textContent || '';
      return text.includes('완료') || text.includes('실패') || text.includes('부분');
    },
    { timeout: 30000 }
  );
  return page.$eval('#statusText', (el) => el.textContent);
}

/* ------------------------------------------------------------------ */

async function desktopSuite() {
  const errors = [];
  const page = await openPage({ width: 1280, height: 720 }, errors);

  await step('데스크톱: 헤더·부제·입력 카드가 보인다', async () => {
    const title = await page.$eval('.brand-text h1', (el) => el.textContent.trim());
    const subtitle = await page.$eval('.brand-text p', (el) => el.textContent.trim());
    assertEqual(title, 'Thread Collector', '제목');
    assertEqual(subtitle, '여러개로 나누어진 스레드를 한편의 글로', '부제');
    assert(await isVisible(page, '#urlInput'), '주소 입력창');
    assert(await isVisible(page, '#pasteBtn'), '붙여넣기 버튼');
    assert(await isVisible(page, '#collectBtn'), '수집 버튼');
    return '1280×720';
  });

  await step('데스크톱: 초기 상태 문구와 0 페이지 · 0 단어', async () => {
    assertEqual(await page.$eval('#statusText', (el) => el.textContent), '링크를 넣고 수집을 눌러주세요', '상태 문구');
    assertEqual(await page.$eval('#pageCount', (el) => el.textContent), '0', '페이지 수');
    assertEqual(await page.$eval('#wordCount', (el) => el.textContent), '0', '단어 수');
  });

  await step('데스크톱: 테마 토글이 다크로 바뀌고 새로고침 후에도 유지된다', async () => {
    assertEqual(await page.evaluate(() => document.documentElement.dataset.theme), 'light', '초기 테마');
    await page.click('#themeBtn');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert(bg !== 'rgb(238, 242, 245)', `다크 배경이 적용되어야 한다 (${bg})`);
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForSelector('#collectForm');
    assertEqual(await page.evaluate(() => document.documentElement.dataset.theme), 'dark', '새로고침 후 테마');
    await page.click('#themeBtn');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    return 'light → dark → 유지';
  });

  await step('데스크톱: 설정 모달에서 API 주소와 데모 모드를 저장한다', async () => {
    await page.click('#settingsBtn');
    await page.waitForSelector('#settingsModal:not([hidden])');
    assert(await isVisible(page, '#apiUrlInput'), 'API 주소 입력');
    await page.click('#apiUrlInput');
    await page.type('#apiUrlInput', 'https://api.example.com', { delay: 8 });
    await page.click('#demoToggle');
    await page.click('#settingsSaveBtn');
    await page.waitForSelector('#settingsModal[hidden]');
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('thread-collector:settings')));
    assertEqual(saved.apiUrl, 'https://api.example.com', '저장된 API 주소');
    assertEqual(saved.demo, true, '데모 모드 저장');
    // 이 테스트 환경에서는 데모만 켜고 API 주소는 비워 같은 서버를 쓴다.
    await page.evaluate(() => {
      localStorage.setItem('thread-collector:settings', JSON.stringify({ apiUrl: '', demo: true }));
    });
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForSelector('#collectForm');
    return 'localStorage 저장 확인';
  });

  await step('데스크톱: 데모 수집 → 3페이지 · 완료 상태 · 본문 표시', async () => {
    const status = await collectDemo(page);
    assert(status.includes('완료'), `상태: ${status}`);
    assertEqual(await page.$eval('#pageCount', (el) => el.textContent), '3', '페이지 수');
    const words = Number(await page.$eval('#wordCount', (el) => el.textContent));
    assert(words > 30, `단어 수가 계산되어야 한다 (${words})`);
    const article = await page.$eval('#articleOutput', (el) => el.value);
    assert(article.includes('AI 에이전트'), '본문에 데모 글이 있어야 한다');
    assert(article.includes('작성자: @daeguru_builder'), '머리말에 작성자');
    assert(article.includes('<!-- 3/3 -->'), '페이지 표시');
    assert(article.trim().startsWith('# '), 'Markdown 제목');
    return `${words}단어`;
  });

  await step('데스크톱: A+ / A- 가 본문 글자 크기를 바꾼다', async () => {
    const before = await page.$eval('#articleOutput', (el) => parseFloat(getComputedStyle(el).fontSize));
    await page.click('#fontUp');
    await page.click('#fontUp');
    const bigger = await page.$eval('#articleOutput', (el) => parseFloat(getComputedStyle(el).fontSize));
    assert(bigger > before, `A+ 후 커져야 한다 (${before} → ${bigger})`);
    await page.click('#fontDown');
    const smaller = await page.$eval('#articleOutput', (el) => parseFloat(getComputedStyle(el).fontSize));
    assert(smaller < bigger, `A- 후 작아져야 한다 (${bigger} → ${smaller})`);
    return `${before} → ${bigger} → ${smaller}px`;
  });

  await step('데스크톱: 복사 버튼이 본문 전체를 클립보드에 넣는다', async () => {
    await page.click('#copyBtn');
    await page.waitForFunction(() => document.getElementById('toast').classList.contains('show'));
    const toast = await page.$eval('#toast', (el) => el.textContent);
    assert(toast.includes('복사'), `토스트: ${toast}`);
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    const article = await page.$eval('#articleOutput', (el) => el.value);
    assert(clip === article, '클립보드 내용이 본문과 같아야 한다');
    return `${clip.length}자`;
  });

  await step('데스크톱: 공유 버튼이 (공유 API가 없을 때) 원문 주소를 복사한다', async () => {
    await page.evaluate(() => {
      const toast = document.getElementById('toast');
      toast.textContent = '';
      toast.classList.remove('show');
    });
    await page.click('#shareBtn');
    await page.waitForFunction(() => (document.getElementById('toast').textContent || '').includes('공유'), {
      timeout: 8000,
    });
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    assert(clip.startsWith('https://www.threads.com/'), `클립보드: ${clip}`);
    return clip;
  });

  await step('데스크톱: 저장 버튼이 .md 파일을 내려받고 리스트에 남긴다', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'thread-e2e-dl-'));
    const cdp = await page.target().createCDPSession();
    await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dir });
    await page.click('#saveBtn');
    let files = [];
    for (let i = 0; i < 40; i += 1) {
      files = (await readdir(dir)).filter((f) => f.endsWith('.md'));
      if (files.length) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert(files.length === 1, `다운로드된 .md 파일 수: ${files.length}`);
    const saved = await readFile(path.join(dir, files[0]), 'utf8');
    assert(saved.includes('AI 에이전트'), '저장된 파일에 본문');
    const history = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('thread-collector:history') || '[]')
    );
    assertEqual(history.length, 1, '리스트 항목 수');
    assertEqual(history[0].pageCount, 3, '저장된 페이지 수');
    await rm(dir, { recursive: true, force: true });
    await page.click('#tabResultBtn');
    return files[0];
  });

  await step('데스크톱: 수집한 리스트 탭에서 열기 → 삭제 → 전체 삭제', async () => {
    await page.click('#tabListBtn');
    await page.waitForSelector('#panelList.active');
    const count = await page.$$eval('#historyList .history-item', (els) => els.length);
    assertEqual(count, 1, '리스트 항목 수');
    const meta = await page.$eval('#historyList .history-meta', (el) => el.textContent);
    assert(meta.includes('3페이지'), `메타 정보: ${meta}`);

    await page.click('#historyList .history-main');
    await page.waitForSelector('#panelResult.active');
    const text = await page.$eval('#articleOutput', (el) => el.value);
    assert(text.includes('(3/3)'), '불러온 본문');

    await page.click('#tabListBtn');
    await page.click('#historyList .history-delete');
    await page.waitForSelector('#historyList .empty-state');
    assertEqual(
      await page.evaluate(() => (JSON.parse(localStorage.getItem('thread-collector:history') || '[]')).length),
      0,
      '삭제 후 저장소'
    );
    return '열기 · 삭제 OK';
  });

  await step('데스크톱: 전체 삭제는 두 번 눌러야 지워진다', async () => {
    await page.click('#tabResultBtn');
    await collectDemo(page);
    await page.click('#tabListBtn');
    await page.waitForSelector('#historyList .history-item');
    await page.click('#clearAllBtn');
    assertEqual(await page.$eval('#clearAllBtn', (el) => el.textContent), '정말 삭제할까요?', '1차 클릭 안내');
    assertEqual(await page.$$eval('#historyList .history-item', (els) => els.length), 1, '아직 남아 있어야 한다');
    await page.click('#clearAllBtn');
    await page.waitForSelector('#historyList .empty-state');
    return '2단계 확인';
  });

  await step('데스크톱: 잘못된 주소는 수집 전에 막는다', async () => {
    await page.click('#tabResultBtn');
    await page.evaluate(() => {
      document.getElementById('urlInput').value = 'https://example.com/hello';
    });
    await page.click('#collectBtn');
    const status = await page.$eval('#statusText', (el) => el.textContent);
    assert(status.includes('Threads 주소가 아닙니다'), `상태: ${status}`);
    assert(!(await page.$eval('#collectBtn', (el) => el.disabled)), '버튼이 다시 활성화');
    return '클라이언트 검증';
  });

  await step('데스크톱: 콘솔 · 페이지 오류 0건', async () => {
    assertEqual(errors.length, 0, `오류: ${errors.join(' | ')}`);
  });

  await step('데스크톱: 서버가 없어도 데모 데이터로 동작한다 (GitHub Pages 경로)', async () => {
    await page.evaluate(() => {
      localStorage.setItem(
        'thread-collector:settings',
        JSON.stringify({ apiUrl: 'http://127.0.0.1:1', demo: true })
      );
    });
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForSelector('#collectForm');
    const status = await collectDemo(page);
    assert(status.includes('완료'), `상태: ${status}`);
    const article = await page.$eval('#articleOutput', (el) => el.value);
    assert(article.includes('AI 에이전트'), '로컬 demo.json 폴백 본문');
    await page.evaluate(() => {
      localStorage.setItem('thread-collector:settings', JSON.stringify({ apiUrl: '', demo: true }));
    });
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForSelector('#collectForm');
    return 'demo.json 폴백';
  });

  // 스크린샷: 수집 결과가 보이는 상태
  await page.evaluate(() => {
    document.getElementById('urlInput').value = 'https://www.threads.com/@daeguru_builder/post/Da1aaa11111';
  });
  await collectDemo(page);
  await page.evaluate(() => document.getElementById('toast').classList.remove('show'));
  await page.screenshot({ path: path.join(DOWNLOAD_DIR, 'thread-collector-clone.png'), fullPage: true });

  await page.click('#themeBtn');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.evaluate(() => document.getElementById('toast').classList.remove('show'));
  await new Promise((r) => setTimeout(r, 250));
  await page.screenshot({ path: path.join(DOWNLOAD_DIR, 'thread-collector-clone-dark.png'), fullPage: true });
  await page.close();
}

async function mobileSuite() {
  const errors = [];
  const page = await openPage(
    { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
    errors
  );

  await step('모바일: 390px에서 레이아웃이 넘치지 않는다', async () => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert(overflow <= 1, `가로 스크롤 ${overflow}px`);
    assert(await isVisible(page, '#collectBtn'), '수집 버튼');
    const btnWidth = await page.$eval('#collectBtn', (el) => el.getBoundingClientRect().width);
    assert(btnWidth > 300, `버튼 폭 ${btnWidth}px`);
    return `가로 넘침 ${overflow}px`;
  });

  await step('모바일: 테마 전환이 동작한다', async () => {
    const before = await page.evaluate(() => document.documentElement.dataset.theme);
    await page.click('#themeBtn');
    await page.waitForFunction((prev) => document.documentElement.dataset.theme !== prev, {}, before);
    const after = await page.evaluate(() => document.documentElement.dataset.theme);
    assert(after === 'dark' || after === 'light', `테마: ${after}`);
    return `${before} → ${after}`;
  });

  await step('모바일: 데모 수집과 결과 표시', async () => {
    await setDemoMode(page, true);
    await collectDemo(page);
    const article = await page.$eval('#articleOutput', (el) => el.value);
    assert(article.includes('AI 에이전트'), '본문');
    assertEqual(await page.$eval('#pageCount', (el) => el.textContent), '3', '페이지 수');
    return '3페이지';
  });

  await step('모바일: 리스트 탭 · 저장된 항목 열기', async () => {
    await page.click('#tabListBtn');
    await page.waitForSelector('#historyList .history-item');
    await page.click('#historyList .history-main');
    await page.waitForSelector('#panelResult.active');
    return '열기 OK';
  });

  await step('모바일: 설정 모달이 화면 안에 들어온다', async () => {
    await page.click('#settingsBtn');
    await page.waitForSelector('#settingsModal:not([hidden])');
    const box = await page.$eval('.modal-card', (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    });
    assert(box.left >= 0 && box.right <= 390, `모달 좌우 ${box.left}~${box.right}`);
    assert(box.top >= 0 && box.bottom <= 844, `모달 상하 ${box.top}~${box.bottom}`);
    await page.click('#settingsCloseBtn');
    return '화면 안';
  });

  await step('모바일: 콘솔 · 페이지 오류 0건', async () => {
    assertEqual(errors.length, 0, `오류: ${errors.join(' | ')}`);
  });

  await page.evaluate(() => {
    document.getElementById('toast').classList.remove('show');
    window.scrollTo(0, 0);
  });
  await new Promise((r) => setTimeout(r, 150));
  await page.screenshot({
    path: path.join(DOWNLOAD_DIR, 'thread-collector-clone-mobile.png'),
    fullPage: false,
  });
  await page.close();
}

/* ------------------------------------------------------------------ */

async function main() {
  console.log('🧵 Thread Collector E2E\n');
  try {
    const info = await startServer();
    base = `http://127.0.0.1:${info.port}`;
    ok('서버 기동', base);

    browser = await launchBrowser();
    const version = await browser.version();
    ok('headless Chromium', version);

    // 클립보드 복사 테스트를 위해 권한을 미리 준다.
    await browser.defaultBrowserContext().overridePermissions(base, ['clipboard-read', 'clipboard-write']);

    await desktopSuite();
    await mobileSuite();
  } catch (err) {
    fail('E2E 실행', err);
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (child) {
      child.kill('SIGTERM');
      await once(child, 'exit').catch(() => {});
    }
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log(`\n결과: ${passed} 통과 · ${failed} 실패`);
  console.log(`스크린샷: downloads/thread-collector-clone.png, downloads/thread-collector-clone-mobile.png`);
  process.exitCode = failed ? 1 : 0;
}

main();
