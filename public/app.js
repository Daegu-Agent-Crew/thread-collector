/**
 * Thread Collector — frontend
 * 서버 없이도(GitHub Pages) 설정에서 API 주소를 지정해 쓸 수 있고,
 * 데모 모드에서는 내장 예시 데이터로 전체 화면을 시험할 수 있다.
 */

const KEYS = {
  settings: 'thread-collector:settings',
  history: 'thread-collector:history',
  theme: 'thread-collector:theme',
  fontSize: 'thread-collector:font-size',
};

const MAX_HISTORY = 50;
const DEFAULT_ENDPOINT = '/api/collect';

const $ = (id) => document.getElementById(id);

const el = {
  settingsBtn: $('settingsBtn'),
  themeBtn: $('themeBtn'),
  settingsModal: $('settingsModal'),
  settingsCloseBtn: $('settingsCloseBtn'),
  apiUrlInput: $('apiUrlInput'),
  demoToggle: $('demoToggle'),
  settingsSaveBtn: $('settingsSaveBtn'),
  settingsResetBtn: $('settingsResetBtn'),
  form: $('collectForm'),
  urlInput: $('urlInput'),
  pasteBtn: $('pasteBtn'),
  autoContinue: $('autoContinue'),
  collectBtn: $('collectBtn'),
  statusBar: $('statusBar'),
  statusText: $('statusText'),
  pageCount: $('pageCount'),
  wordCount: $('wordCount'),
  tabResultBtn: $('tabResultBtn'),
  tabListBtn: $('tabListBtn'),
  panelResult: $('panelResult'),
  panelList: $('panelList'),
  articleOutput: $('articleOutput'),
  fontDown: $('fontDown'),
  fontUp: $('fontUp'),
  copyBtn: $('copyBtn'),
  shareBtn: $('shareBtn'),
  saveBtn: $('saveBtn'),
  historyList: $('historyList'),
  historyBadge: $('historyBadge'),
  clearAllBtn: $('clearAllBtn'),
  toast: $('toast'),
};

function autoGrowArticle() {
  const box = el.articleOutput;
  box.style.height = 'auto';
  const next = Math.min(Math.max(box.scrollHeight + 4, 340), 1200);
  box.style.height = `${next}px`;
  box.scrollTop = 0;
}

const state = {
  settings: { apiUrl: '', demo: false },
  history: [],
  fontSize: Number(localStorage.getItem(KEYS.fontSize)) || 1,
  current: null, // { url, title, text, pageCount, wordCount }
  busy: false,
  confirmClear: false,
};

/* ------------------------------------------------------------------ */
/* 저장소                                                              */
/* ------------------------------------------------------------------ */

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function loadState() {
  const settings = loadJson(KEYS.settings, {});
  state.settings = {
    apiUrl: typeof settings.apiUrl === 'string' ? settings.apiUrl : '',
    demo: settings.demo === true,
  };

  const history = loadJson(KEYS.history, []);
  state.history = Array.isArray(history)
    ? history.filter((item) => item && typeof item.text === 'string').slice(0, MAX_HISTORY)
    : [];

  const params = new URLSearchParams(location.search);
  if (params.get('demo') === '1') state.settings.demo = true;

  const savedTheme = localStorage.getItem(KEYS.theme);
  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  setTheme(savedTheme === 'dark' || savedTheme === 'light' ? savedTheme : prefersDark ? 'dark' : 'light');

  state.fontSize = clampFont(state.fontSize);
  el.articleOutput.style.fontSize = `${state.fontSize}rem`;
  el.autoContinue.checked = true;
}

function saveSettings() {
  localStorage.setItem(KEYS.settings, JSON.stringify(state.settings));
}

function saveHistory() {
  localStorage.setItem(KEYS.history, JSON.stringify(state.history.slice(0, MAX_HISTORY)));
}

/* ------------------------------------------------------------------ */
/* 테마                                                                */
/* ------------------------------------------------------------------ */

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem(KEYS.theme, theme);
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', theme === 'dark' ? '#0a0f14' : '#0f9d6e');
  el.themeBtn?.setAttribute(
    'aria-label',
    theme === 'dark' ? '라이트 테마로 바꾸기' : '다크 테마로 바꾸기'
  );
}

/* ------------------------------------------------------------------ */
/* 상태 표시 / 토스트                                                   */
/* ------------------------------------------------------------------ */

function setStatus(message, type = 'idle') {
  el.statusText.textContent = message;
  el.statusBar.classList.remove('is-loading', 'is-success', 'is-error', 'is-warn');
  if (type === 'loading') el.statusBar.classList.add('is-loading');
  else if (type === 'success') el.statusBar.classList.add('is-success');
  else if (type === 'error') el.statusBar.classList.add('is-error');
  else if (type === 'warn') el.statusBar.classList.add('is-warn');
}

function setMetrics(pages, words) {
  el.pageCount.textContent = String(pages ?? 0);
  el.wordCount.textContent = String(words ?? 0);
}

let toastTimer = null;
function toast(message, ms = 2400) {
  el.toast.textContent = message;
  el.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('show'), ms);
}

/* ------------------------------------------------------------------ */
/* API 주소                                                            */
/* ------------------------------------------------------------------ */

function endpointFor(apiUrl) {
  const raw = (apiUrl || '').trim();
  if (!raw) return DEFAULT_ENDPOINT;
  if (raw.startsWith('/')) {
    return raw.endsWith('/api/collect') ? raw : `${raw.replace(/\/+$/, '')}/api/collect`;
  }
  const base = raw.replace(/\/+$/, '');
  if (base.endsWith('/api/collect')) return base;
  return `${base}/api/collect`;
}

function isThreadsUrl(value) {
  return /^https?:\/\/(www\.|m\.)?threads\.(com|net)\//i.test(value.trim());
}

/* ------------------------------------------------------------------ */
/* 수집                                                                */
/* ------------------------------------------------------------------ */

async function collect(event) {
  event?.preventDefault();
  if (state.busy) return;

  const url = el.urlInput.value.trim();
  if (!url) {
    setStatus('Threads 글 주소를 넣어 주세요', 'error');
    toast('주소를 먼저 넣어 주세요.');
    el.urlInput.focus();
    return;
  }
  if (!isThreadsUrl(url)) {
    setStatus('Threads 주소가 아닙니다 (threads.com / threads.net)', 'error');
    toast('threads.com 또는 threads.net 글 주소를 넣어 주세요.');
    el.urlInput.focus();
    return;
  }

  setBusy(true);
  setStatus(state.settings.demo ? '데모 데이터를 불러오는 중...' : 'Threads 수집 중...', 'loading');
  setMetrics(0, 0);

  const body = {
    url,
    autoContinue: el.autoContinue.checked,
    demo: state.settings.demo,
  };

  try {
    let data;
    try {
      data = await requestCollection(body);
    } catch (err) {
      if (state.settings.demo) {
        // 서버가 없어도(GitHub Pages 등) 데모는 동작하게.
        data = await collectLocalDemo(url);
      } else {
        throw err;
      }
    }
    applyResult(data, url);
  } catch (err) {
    setStatus(err.message || '수집에 실패했습니다', 'error');
    toast(`❌ ${err.message || '수집 실패'}`);
  } finally {
    setBusy(false);
  }
}

async function requestCollection(body) {
  const endpoint = endpointFor(state.settings.apiUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);

  let res;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('서버 응답이 너무 늦습니다. 잠시 뒤 다시 시도해 주세요.');
    throw new Error('수집 서버에 연결하지 못했습니다. 설정에서 API 주소를 확인해 주세요.');
  } finally {
    clearTimeout(timer);
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw new Error(`서버가 JSON이 아닌 응답을 보냈습니다 (${res.status}). API 주소를 확인해 주세요.`);
  }
  const data = await res.json();
  if (!res.ok || data.ok === false) {
    const message = data?.error?.message || `서버 오류 (${res.status})`;
    const error = new Error(message);
    error.hint = data?.error?.hint || '';
    error.code = data?.error?.code || '';
    throw error;
  }
  if (!Array.isArray(data.pages) || !data.pages.length) {
    throw new Error('수집된 글이 없습니다.');
  }
  return data;
}

async function collectLocalDemo(url) {
  const res = await fetch('./demo.json', { cache: 'no-store' });
  if (!res.ok) throw new Error('데모 데이터를 불러오지 못했습니다.');
  const demo = await res.json();
  const pages = demo.pages.map((page, index) => ({
    index: index + 1,
    text: page.text,
    wordCount: countWords(page.text),
    timestamp: page.timestamp || null,
    url: `${demo.url}#${index + 1}`,
  }));
  const text = composeLocal(demo, pages);
  return {
    ok: true,
    demo: true,
    url: demo.url || url,
    author: demo.author,
    displayName: demo.author?.name || null,
    timestamp: demo.timestamp,
    pages,
    text,
    pageCount: pages.length,
    wordCount: pages.reduce((sum, page) => sum + page.wordCount, 0),
    complete: true,
    warnings: [],
  };
}

function countWords(text) {
  return String(text)
    .replace(/https?:\/\/\S+/g, ' ')
    .split(/\s+/)
    .filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

function composeLocal(demo, pages) {
  const firstLine = pages[0].text.split('\n').find((line) => line.trim()) || 'Threads 글';
  const title = firstLine.length > 80 ? `${firstLine.slice(0, 77)}…` : firstLine;
  const lines = [`# ${title}`, ''];
  if (demo.author?.handle) {
    lines.push(`작성자: @${demo.author.handle}${demo.author.name ? ` (${demo.author.name})` : ''}`);
  }
  if (demo.timestamp) {
    lines.push(`작성일: ${formatDateTime(demo.timestamp)}`);
  }
  lines.push(`원문: ${demo.url}`, '', '---', '');
  pages.forEach((page, index) => {
    if (index > 0) lines.push('', '---', '');
    lines.push(`<!-- ${index + 1}/${pages.length} -->`, page.text);
  });
  return `${lines.join('\n').trim()}\n`;
}

function formatDateTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value || '';
  return `${get('year')}.${get('month')}.${get('day')} ${get('hour')}:${get('minute')}`;
}

function applyResult(data, requestUrl) {
  const text = data.text || data.article || '';
  if (!text.trim()) throw new Error('정리된 글이 비어 있습니다.');

  const title =
    data.title ||
    text
      .split('\n')
      .find((line) => line.trim() && !line.startsWith('#')) ||
    'Threads 글';
  const pageCount = data.pageCount ?? data.pages?.length ?? 1;
  const wordCount = data.wordCount ?? countWords(text);

  el.articleOutput.value = text;
  autoGrowArticle();
  setMetrics(pageCount, wordCount);

  state.current = {
    url: data.url || requestUrl,
    title: title.replace(/^#\s*/, '').slice(0, 120),
    text,
    pageCount,
    wordCount,
    demo: Boolean(data.demo),
  };

  addToHistory(state.current);

  const warnings = Array.isArray(data.warnings) ? data.warnings : [];
  const incomplete = data.complete === false || warnings.length > 0;
  if (incomplete) {
    setStatus(`부분 수집: ${pageCount}페이지 · ${warnings[0] || '확인해 주세요'}`, 'warn');
    toast('일부 글이 빠졌을 수 있습니다. 결과를 확인해 주세요.', 3200);
  } else if (pageCount > 1) {
    setStatus(`완료! ${pageCount}개 포스트를 한 편으로 묶었습니다`, 'success');
    toast('📖 스레드를 한 편으로 정리했습니다!');
  } else {
    setStatus('완료! 글 1편을 정리했습니다', 'success');
    toast('📖 글을 정리했습니다.');
  }

  switchTab('result');
}

function setBusy(busy) {
  state.busy = busy;
  document.body.classList.toggle('is-loading', busy);
  el.collectBtn.disabled = busy;
  el.collectBtn.setAttribute('aria-busy', busy ? 'true' : 'false');
}

/* ------------------------------------------------------------------ */
/* 리스트(히스토리)                                                     */
/* ------------------------------------------------------------------ */

function addToHistory(item) {
  const entry = {
    url: item.url,
    title: item.title || 'Threads 글',
    text: item.text,
    pageCount: item.pageCount,
    wordCount: item.wordCount,
    savedAt: new Date().toISOString(),
    demo: Boolean(item.demo),
  };
  state.history = [entry, ...state.history.filter((existing) => existing.url !== entry.url)].slice(
    0,
    MAX_HISTORY
  );
  saveHistory();
  renderHistory();
}

function renderHistory() {
  el.historyList.textContent = '';
  el.historyBadge.hidden = state.history.length === 0;
  el.historyBadge.textContent = String(state.history.length);

  if (!state.history.length) {
    const li = document.createElement('li');
    li.className = 'empty-state';
    const icon = document.createElement('div');
    icon.className = 'empty-icon';
    icon.textContent = '📂';
    const p = document.createElement('p');
    p.textContent = '수집한 글이 아직 없습니다.';
    li.append(icon, p);
    el.historyList.appendChild(li);
    return;
  }

  for (const item of state.history) {
    const li = document.createElement('li');
    li.className = 'history-item';

    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'history-main';
    main.dataset.url = item.url;
    main.setAttribute('aria-label', `저장된 글 열기: ${item.title}`);

    const title = document.createElement('span');
    title.className = 'history-title';
    title.textContent = item.title;

    const meta = document.createElement('span');
    meta.className = 'history-meta';
    const when = formatDateTime(item.savedAt);
    meta.textContent = `${item.pageCount || 0}페이지 · ${(item.wordCount || 0).toLocaleString()}단어 · ${when}`;

    main.append(title, meta);
    main.addEventListener('click', () => openHistoryItem(item));

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'history-delete';
    del.dataset.url = item.url;
    del.textContent = '삭제';
    del.setAttribute('aria-label', `삭제: ${item.title}`);
    del.addEventListener('click', () => removeHistoryItem(item.url));

    li.append(main, del);
    el.historyList.appendChild(li);
  }
}

function openHistoryItem(item) {
  state.current = {
    url: item.url,
    title: item.title,
    text: item.text,
    pageCount: item.pageCount,
    wordCount: item.wordCount,
    demo: Boolean(item.demo),
  };
  el.articleOutput.value = item.text;
  autoGrowArticle();
  el.urlInput.value = item.url;
  setMetrics(item.pageCount, item.wordCount);
  setStatus('저장된 글을 불러왔습니다', 'idle');
  switchTab('result');
  toast('저장된 글을 불러왔습니다.');
}

function removeHistoryItem(url) {
  state.history = state.history.filter((item) => item.url !== url);
  saveHistory();
  renderHistory();
  toast('리스트에서 삭제했습니다.');
}

function clearAll() {
  if (!state.history.length) {
    toast('삭제할 글이 없습니다.');
    return;
  }
  if (!state.confirmClear) {
    state.confirmClear = true;
    el.clearAllBtn.textContent = '정말 삭제할까요?';
    el.clearAllBtn.classList.add('danger');
    setTimeout(() => {
      state.confirmClear = false;
      el.clearAllBtn.textContent = '전체 삭제';
      el.clearAllBtn.classList.remove('danger');
    }, 3000);
    return;
  }
  state.history = [];
  saveHistory();
  renderHistory();
  state.confirmClear = false;
  el.clearAllBtn.textContent = '전체 삭제';
  el.clearAllBtn.classList.remove('danger');
  toast('수집한 리스트를 모두 삭제했습니다.');
}

/* ------------------------------------------------------------------ */
/* 탭                                                                  */
/* ------------------------------------------------------------------ */

function switchTab(name) {
  const isResult = name === 'result';
  el.tabResultBtn.classList.toggle('active', isResult);
  el.tabListBtn.classList.toggle('active', !isResult);
  el.tabResultBtn.setAttribute('aria-selected', String(isResult));
  el.tabListBtn.setAttribute('aria-selected', String(!isResult));
  el.panelResult.classList.toggle('active', isResult);
  el.panelList.classList.toggle('active', !isResult);
  el.panelResult.hidden = !isResult;
  el.panelList.hidden = isResult;
}

/* ------------------------------------------------------------------ */
/* 복사 / 공유 / 저장                                                   */
/* ------------------------------------------------------------------ */

async function copyText(text) {
  if (!text.trim()) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // 클립보드 권한이 없거나 오래된 브라우저: 임시 입력상자로 복사
    try {
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.setAttribute('readonly', '');
      helper.style.position = 'fixed';
      helper.style.top = '-1000px';
      helper.style.opacity = '0';
      document.body.appendChild(helper);
      helper.select();
      helper.setSelectionRange(0, helper.value.length);
      const ok = document.execCommand('copy');
      helper.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

async function onCopy() {
  const ok = await copyText(el.articleOutput.value);
  toast(ok ? '📋 정리된 글을 복사했습니다.' : '복사하지 못했습니다. 글을 직접 선택해 주세요.');
}

async function onShare() {
  const text = el.articleOutput.value.trim();
  if (!text) {
    toast('공유할 글이 없습니다. 먼저 스레드를 모아 주세요.');
    return;
  }
  if (navigator.share) {
    try {
      await navigator.share({
        title: state.current?.title || 'Thread Collector 정리 글',
        text,
        url: state.current?.url,
      });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return;
    }
  }
  const url = state.current?.url || el.urlInput.value.trim();
  const ok = url ? await copyText(url) : await copyText(text);
  toast(
    ok
      ? url
        ? '📤 공유 기능이 없어 원문 주소를 복사했습니다.'
        : '📤 공유 기능이 없어 글로 복사했습니다.'
      : '공유하지 못했습니다.'
  );
}

function downloadFilename(title) {
  const safe = (title || 'thread-collector')
    .replace(/[\\/:*?"<>|#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(
    now.getHours()
  )}${pad(now.getMinutes())}`;
  return `${safe || 'thread-collector'}-${stamp}.md`;
}

function onSave() {
  const text = el.articleOutput.value.trim();
  if (!text) {
    toast('저장할 글이 없습니다. 먼저 스레드를 모아 주세요.');
    return;
  }
  const item = state.current || {
    url: el.urlInput.value.trim(),
    title: text.split('\n')[0].replace(/^#\s*/, ''),
    text,
    pageCount: Number(el.pageCount.textContent) || 1,
    wordCount: Number(el.wordCount.textContent) || countWords(text),
  };
  addToHistory(item);

  const blob = new Blob([`\uFEFF${text}\n`], { type: 'text/markdown;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = downloadFilename(item.title);
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 2000);

  toast('💾 리스트에 저장하고 파일로 내려받았습니다.');
}

/* ------------------------------------------------------------------ */
/* 글자 크기                                                            */
/* ------------------------------------------------------------------ */

function clampFont(value) {
  return Math.min(1.35, Math.max(0.85, Math.round(value * 100) / 100));
}

function changeFont(delta) {
  state.fontSize = clampFont(state.fontSize + delta);
  el.articleOutput.style.fontSize = `${state.fontSize}rem`;
  localStorage.setItem(KEYS.fontSize, String(state.fontSize));
}

/* ------------------------------------------------------------------ */
/* 설정 모달                                                            */
/* ------------------------------------------------------------------ */

let lastFocused = null;

function openSettings() {
  lastFocused = document.activeElement;
  el.apiUrlInput.value = state.settings.apiUrl;
  el.demoToggle.checked = state.settings.demo;
  el.settingsModal.hidden = false;
  setTimeout(() => el.apiUrlInput.focus(), 30);
}

function closeSettings() {
  el.settingsModal.hidden = true;
  lastFocused?.focus?.();
}

function saveSettingsFromModal() {
  state.settings.apiUrl = el.apiUrlInput.value.trim();
  state.settings.demo = el.demoToggle.checked;
  try {
    if (state.settings.apiUrl) new URL(state.settings.apiUrl.startsWith('/') ? `https://example.com${state.settings.apiUrl}` : state.settings.apiUrl);
  } catch {
    toast('API 주소 형식을 확인해 주세요.');
    el.apiUrlInput.focus();
    return;
  }
  saveSettings();
  closeSettings();
  toast(
    state.settings.demo
      ? '⚙️ 저장했습니다. 데모 모드로 동작합니다.'
      : '⚙️ API 서버 주소를 저장했습니다.'
  );
}

/* ------------------------------------------------------------------ */
/* 붙여넣기                                                             */
/* ------------------------------------------------------------------ */

async function pasteFromClipboard() {
  try {
    const text = await navigator.clipboard.readText();
    if (!text) {
      toast('클립보드가 비어 있습니다.');
      return;
    }
    el.urlInput.value = text.trim();
    el.urlInput.focus();
    toast('📋 클립보드에서 붙여넣었습니다.');
  } catch {
    el.urlInput.focus();
    toast('브라우저가 클립보드 읽기를 막았습니다. 직접 붙여넣어 주세요.');
  }
}

/* ------------------------------------------------------------------ */
/* 이벤트 연결                                                          */
/* ------------------------------------------------------------------ */

function bindEvents() {
  el.form.addEventListener('submit', collect);
  el.pasteBtn.addEventListener('click', pasteFromClipboard);

  el.themeBtn.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    toast(next === 'dark' ? '🌙 다크 테마' : '☀️ 라이트 테마', 1400);
  });

  el.settingsBtn.addEventListener('click', openSettings);
  el.settingsCloseBtn.addEventListener('click', closeSettings);
  el.settingsSaveBtn.addEventListener('click', saveSettingsFromModal);
  el.settingsResetBtn.addEventListener('click', () => {
    el.apiUrlInput.value = '';
    el.demoToggle.checked = false;
    state.settings = { apiUrl: '', demo: false };
    saveSettings();
    toast('설정을 초기화했습니다.');
  });
  el.settingsModal.addEventListener('click', (event) => {
    if (event.target.closest('[data-close="true"]')) closeSettings();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !el.settingsModal.hidden) closeSettings();
    if (event.key === 'Tab' && !el.settingsModal.hidden) trapFocus(event);
  });

  el.tabResultBtn.addEventListener('click', () => switchTab('result'));
  el.tabListBtn.addEventListener('click', () => switchTab('list'));

  el.copyBtn.addEventListener('click', onCopy);
  el.shareBtn.addEventListener('click', onShare);
  el.saveBtn.addEventListener('click', onSave);

  el.fontDown.addEventListener('click', () => changeFont(-0.08));
  el.fontUp.addEventListener('click', () => changeFont(0.08));

  el.clearAllBtn.addEventListener('click', clearAll);

  el.articleOutput.addEventListener('input', autoGrowArticle);
  window.addEventListener('resize', autoGrowArticle);
}

function trapFocus(event) {
  const focusables = el.settingsModal.querySelectorAll(
    'button, input, [tabindex]:not([tabindex="-1"])'
  );
  if (!focusables.length) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

/* ------------------------------------------------------------------ */
/* 시작                                                                */
/* ------------------------------------------------------------------ */

loadState();
bindEvents();
renderHistory();
setStatus('링크를 넣고 수집을 눌러주세요', 'idle');
setMetrics(0, 0);
if (state.settings.demo) {
  setStatus('데모 모드입니다. 아무 Threads 주소나 넣고 수집을 눌러 보세요.', 'idle');
}
