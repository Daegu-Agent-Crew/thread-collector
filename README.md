# 🧵 Thread Collector · 스레드 콜렉터

여러 개로 나누어진 **Threads(스레드)** 글을 한 편의 글로 모아 주는 웹 서비스입니다.

> [Thread Collector](https://thread.choshg.com/) 의 기능을 참고해 **Daegu-Agent-Crew 가 독립 구현**했습니다. 원본의 코드·디자인 에셋을 복제하지 않았습니다.

브라우저에서 쓰는 화면과, **AI 에이전트가 바로 호출할 수 있는 CLI·JSON API**를 같은 핵심 모듈(`src/collector.js`)로 함께 제공합니다.

- 만든 곳: **Daegu-Agent-Crew**
- 구성: Node.js 표준 모듈만 사용하는 서버(의존성 0) + 정적 프런트엔드 + 에이전트용 CLI
- 라이선스: MIT

![Thread Collector 화면](docs/screenshot.png)

## 빠른 시작

```bash
# Node.js 18.17 이상
node server.js
# → http://localhost:8787
```

`node server.js` 하나로 화면과 `POST /api/collect` 가 같이 뜹니다. `npm install` 은 필요 없습니다.
(E2E 테스트를 돌릴 때만 `npm install` 로 puppeteer 를 받습니다.)

### 환경 변수

| 이름 | 기본값 | 설명 |
| --- | --- | --- |
| `PORT` | `8787` | 서버 포트 |
| `HOST` | `0.0.0.0` | 바인딩 주소 |
| `CORS_ORIGIN` | `*` | 허용할 프런트엔드 출처 (GitHub Pages 주소를 넣으면 그쪽만 허용) |
| `THREADS_COOKIE` | (없음) | 선택. 본인 Threads 세션 쿠키. 로그인 벽에 막힐 때만 사용하세요. |
| `ALLOW_FIXTURE` | (없음) | `1` 이면 API에서 `fixture` 파라미터로 저장된 HTML 시험 수집 허용 |

## 화면 기능

- **Threads 글 주소 입력 + 📋 붙여넣기**
- **이어진 글 자동 수집** — 같은 작성자가 이어 쓴 글을 시간 순으로 이어 붙입니다.
- 상태 표시줄: 진행 상태 · `N페이지 • M단어`
- **📖 정리된 글**: `A-`/`A+` 글자 크기, `📋 복사`, `📤 공유`(Web Share API, 없으면 원문 주소 복사), `💾 저장`(리스트 + `.md` 다운로드), 본문 직접 편집
- **📂 수집한 리스트**: `localStorage`에 최대 50개 보관, 열기 · 개별 삭제 · 전체 삭제(두 번 눌러 확인)
- **⚙️ 설정**: API 서버 주소, 데모 모드
- **라이트/다크 테마** (시스템 설정을 따르고, 선택은 저장)
- 모바일 대응(390px), 키보드 포커스·`aria` 속성, `prefers-reduced-motion` 존중

## API

### `POST /api/collect`

요청:

```json
{ "url": "https://www.threads.com/@zuck/post/Dd1MqfcG0aH", "autoContinue": true, "maxPages": 50 }
```

- `url` (필수): `threads.com` / `threads.net` 의 글 주소 (`/@아이디/post/코드`, `/t/코드`, `/share/...`)
- `autoContinue` (기본 `true`): 같은 작성자의 이어진 글을 따라갈지
- `maxPages` (기본 50): 최대 페이지 수
- `demo: true`: 네트워크 없이 내장 예시로 응답 (화면·테스트용)

응답 `200`:

```json
{
  "ok": true,
  "url": "https://www.threads.com/@zuck/post/Dd1MqfcG0aH",
  "author": { "handle": "zuck", "name": "Mark Zuckerberg", "url": "https://www.threads.com/@zuck" },
  "timestamp": "2026-09-28T12:35:32.000Z",
  "pages": [
    { "index": 1, "text": "…", "wordCount": 58, "url": "…", "timestamp": "…", "media": [] }
  ],
  "text": "# 제목\n\n작성자: …\n\n---\n\n본문…",
  "article": "…(text와 같음, 호환용)",
  "pageCount": 5,
  "wordCount": 223,
  "complete": true,
  "warnings": [],
  "source": "embedded-json",
  "fetchedAt": "2026-12-07T07:00:00.000Z",
  "title": "…",
  "media": ["https://…jpg"]
}
```

오류 응답:

```json
{ "ok": false, "error": { "code": "invalid_url", "message": "…", "hint": "…" } }
```

| HTTP | `code` | 뜻 |
| --- | --- | --- |
| 400 | `invalid_url` | Threads 주소가 아님 / 형식 오류 |
| 400 | `not_a_post_url` | 프로필 주소처럼 글 하나가 아닌 주소 |
| 400 | `invalid_json` | 요청 본문이 JSON이 아님 |
| 404 | `not_found` | 글 삭제·비공개 |
| 404 | `fixture_not_found` | 시험용 HTML 없음 |
| 429 | `rate_limited` | Threads가 요청을 제한 |
| 502 | `blocked` | Threads가 로그인 화면을 돌려줌 (내용 없음) |
| 502 | `upstream_error` | Threads 접속 실패 |
| 504 | `timeout` | 15초 안에 응답 없음 |

그 밖에 `GET /api/health`, `GET /api/demo`, `GET /demo.json` 이 있습니다.

### 예시

```bash
curl -s -X POST http://localhost:8787/api/collect \
  -H 'content-type: application/json' \
  -d '{"url":"https://www.threads.com/@zuck/post/Dd1MqfcG0aH"}' | jq '.pageCount, .wordCount'
```

## AI 에이전트용 CLI

```bash
node cli.js <threads-url> [--json] [--no-continue] [--out <path>] [--fixture <file>] [--demo] [--endpoint <url>] [--max-pages <n>]
```

```bash
# 에이전트가 읽기 좋은 구조화 JSON
node cli.js https://www.threads.com/@zuck/post/Dd1MqfcG0aH --json

# Markdown 한 편을 파일로
node cli.js https://threads.net/t/Dd1MqfcG0aH --out thread.md

# 네트워크 없이 형식 확인
node cli.js --demo --json
```

| 종료 코드 | 뜻 |
| --- | --- |
| `0` | 성공 |
| `2` | 사용법 오류 또는 잘못된 주소 |
| `3` | 수집 실패(차단·삭제·시간 초과 등) |
| `4` | 파일 저장 실패 |

- `--json` 오류도 `{"ok":false,"error":{...}}` 로 표준출력에 나가고, 사람이 읽을 메시지는 표준오류로 나갑니다.
- 에이전트용 안내서: [`AGENTS.md`](AGENTS.md), [`skills/thread-collector/SKILL.md`](skills/thread-collector/SKILL.md)

## 배포

### 1) Node 서버 (Railway · Render · Fly.io · VPS)

```bash
PORT=8080 node server.js
```

프런트엔드와 API가 같은 주소에서 나오므로 설정 없이 바로 동작합니다.

### 2) Docker

```bash
docker build -t thread-collector .
docker run -p 8787:8787 thread-collector
```

### 3) GitHub Pages (정적 프런트엔드만) + API 서버

`deploy/pages-workflow.yml` 을 `.github/workflows/pages.yml` 로 옮기면 `public/` 이 Pages로 배포됩니다.
(저장소 앱에 `workflows` 권한이 없어 워크플로는 `deploy/` 에 두었습니다. 권한이 없으면 Settings → Pages 에서 직접 설정하세요.)
Pages 화면에서는 **⚙️ 설정 → API 서버 주소**에 Node 서버 주소를 넣으면 됩니다.
서버가 없어도 **데모 모드**로 화면과 기능을 그대로 시험할 수 있습니다.

## 수집 방식과 한계

1. Threads는 로그인하지 않은 브라우저에는 빈 화면(로그인 벽)을 줍니다. 그래서 먼저 **링크 미리보기용 크롤러 User-Agent**로 요청해, 서버가 렌더링해 주는 본문·작성자·작성 시각·이미지와 `data-sjs` 안의 `thread_items`(이어진 글)를 읽습니다.
2. 이어진 글이 페이지에 함께 실려 오지 않으면 첫 글만 담고, `complete: false` 와 `warnings` 로 솔직하게 알립니다.
3. Threads가 차단하면 `blocked` 오류와 함께 안내를 돌려줍니다. 이때는 잠시 뒤 다시 시도하거나, 본인 세션 쿠키를 `THREADS_COOKIE` 로 넣어 운영하세요(본인 책임).
4. 존재하지 않는 글 주소는 Threads가 홈 피드로 돌려보냅니다. 이때 다른 글이 섞이지 않도록, 받은 페이지의 글 코드가 요청한 코드와 다르면 `not_found` 로 처리합니다.
5. 요청은 한 번에 하나씩, 과도하게 반복하지 마세요. Threads 약관과 저작권을 지키고, **본인 글 또는 공유가 허락된 글**을 보관·요약하는 용도로 쓰세요.

## 개발과 테스트

```bash
node tests/run-tests.js     # 단위 + 통합 28개 (네트워크 불필요)
npm install                 # E2E용 puppeteer (최초 1회)
node tests/e2e.js           # headless Chromium, 데스크톱·모바일 22개 시나리오
```

E2E는 서버를 직접 띄우고 데모 데이터로 수집해 콘솔 오류 0건까지 확인합니다.
스크린샷은 `downloads/thread-collector-clone.png`(라이트), `downloads/thread-collector-clone-dark.png`(다크),
`downloads/thread-collector-clone-mobile.png`(390px) 에 남습니다.

## 디렉터리

```
server.js                 정적 파일 + /api/collect (의존성 0)
cli.js                    AI 에이전트용 CLI
src/collector.js          주소 해석 · 가져오기 · 파싱 · 글 묶기 (핵심, 공용)
public/                   화면 (index.html · styles.css · app.js · favicon.svg · demo.json)
fixtures/                 실제 응답 모양을 흉내 낸 시험 데이터
tests/run-tests.js        단위·통합 테스트
tests/e2e.js              headless Chromium E2E
deploy/pages-workflow.yml GitHub Pages 배포 워크플로(권한 있을 때 .github/workflows/ 로 이동)
skills/thread-collector/  에이전트용 SKILL.md
```
