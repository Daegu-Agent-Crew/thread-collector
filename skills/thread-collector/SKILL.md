---
name: thread-collector
description: Threads(스레드) 글 하나를 받아 같은 작성자가 이어 쓴 글까지 한 편의 Markdown 또는 JSON으로 모읍니다. 스레드 내용을 읽고 요약·인용·보관해야 할 때 사용합니다. 네트워크 없이 형식을 확인하는 데모 모드도 있습니다.
---

# Thread Collector (스레드 콜렉터)

Threads 글 URL 하나로 **여러 개로 나누어진 스레드를 한 편의 글**로 합칩니다.
같은 코드가 웹 화면(`public/`)과 `POST /api/collect`, CLI(`cli.js`)에 쓰입니다.

## 언제 쓰나

- 사용자가 Threads 링크를 주며 "이 스레드 내용 정리해줘 / 요약해줘 / 읽어줘" 라고 할 때
- 여러 편으로 나뉜 글을 하나로 붙여 인용·번역·보관해야 할 때
- 다른 자동화가 스레드 본문을 구조화된 JSON으로 필요로 할 때

Threads가 아닌 링크(블로그·X·인스타그램)에는 쓰지 않습니다. 프로필 주소도 글이 아니므로 거부됩니다.

## 가장 빠른 방법 — CLI

```bash
node cli.js <threads-url> --json
```

- 저장소 루트에서 실행합니다. `npm install` 없이 동작합니다(Node 18.17+).
- 표준출력은 JSON 하나뿐이고, 사람용 안내는 표준오류로 나갑니다.
- 결과가 길면 `--out <path>` 로 파일에 저장하고 그 경로를 읽으세요.

```bash
# 이어진 글 없이 첫 글만
node cli.js https://www.threads.com/@user/post/CODE --no-continue --json

# 실행 중인 서버에 위임 (다른 프로세스/언어에서 쓸 때)
node cli.js https://threads.net/t/CODE --endpoint http://localhost:8787 --json

# 네트워크 없이 응답 형식 확인
node cli.js --demo --json
```

### 출력(JSON) 스키마

```json
{
  "ok": true,
  "url": "https://www.threads.com/@user/post/CODE",
  "author": { "handle": "user", "name": "표시 이름", "url": "https://www.threads.com/@user" },
  "displayName": "표시 이름",
  "timestamp": "2026-11-20T09:12:00.000Z",
  "pages": [{ "index": 1, "text": "…", "wordCount": 42, "url": "…", "timestamp": "…", "media": [] }],
  "text": "# 제목\n\n작성자: @user\n…본문…",
  "article": "text와 같은 값(호환용)",
  "pageCount": 3,
  "wordCount": 128,
  "complete": true,
  "warnings": [],
  "source": "embedded-json | og-meta | fixture | demo",
  "fetchedAt": "2026-12-07T07:00:00.000Z",
  "title": "첫 줄에서 만든 제목",
  "media": ["https://…"]
}
```

읽을 때 규칙:

- 본문은 `pages[].text` 를 순서대로 이어 붙인 `text` 를 쓰세요. `pages` 는 편집 단위입니다.
- `complete === false` 이거나 `warnings` 가 비어 있지 않으면 일부 글이 빠진 것입니다. 사용자에게 그 사실을 알리세요.
- `pageCount === 1` 이어도 정상입니다(원래 한 편인 글).
- `text` 에는 머리말(작성자·작성일·원문·페이지)과 `<!-- n/m -->` 표시가 들어 있습니다. 인용만 필요하면 `pages[].text` 를 쓰세요.

### 오류와 종료 코드

| 종료 코드 | `error.code` 예 | 대응 |
| --- | --- | --- |
| `2` | `invalid_url`, `not_a_post_url` | 주소를 다시 받으세요. 프로필 주소는 글 주소가 아닙니다. |
| `3` | `blocked`, `not_found`, `rate_limited`, `timeout`, `upstream_error` | 사용자에게 이유를 알리고 잠시 뒤 재시도. 반복 호출로 압박하지 마세요. |
| `4` | – | `--out` 경로 문제. 다른 경로를 쓰세요. |

`--json` 에서도 실패는 `{"ok":false,"error":{"code","message","hint"}}` 로 표준출력에 나옵니다.

## 웹 서버로 쓰기

```bash
node server.js            # PORT 기본 8787
```

```bash
curl -s -X POST http://localhost:8787/api/collect \
  -H 'content-type: application/json' \
  -d '{"url":"https://www.threads.com/@user/post/CODE","autoContinue":true}'
```

- `demo: true` 를 보내면 네트워크 없이 같은 형식의 예시 응답을 줍니다(형식 검증용).
- `GET /api/health` 로 살아 있는지 확인할 수 있습니다.
- 다른 출처(예: GitHub Pages)에서 부르면 CORS 가 열려 있습니다(`CORS_ORIGIN` 으로 제한 가능).

## 판단 기준

- **본문을 지어내지 마세요.** `blocked`/`timeout` 이면 "가져오지 못했다"고 말하고, 기억이나 추측으로 내용을 채우지 않습니다.
- 인용할 때는 `author.handle` 과 `url` 을 함께 남겨 출처를 밝힙니다.
- 한 사용자 요청에 한 번 호출이 기본입니다. 같은 URL을 반복 호출하지 말고 결과를 재사용하세요.
- Threads 약관·저작권을 지키세요. 공개 글의 개인적 보관·요약 범위를 넘는 대량 수집에 쓰지 않습니다.
- 쿠키(`THREADS_COOKIE`)는 서버 운영자가 본인 세션으로 설정하는 선택 사항입니다. 에이전트가 임의로 만들거나 요구하지 마세요.
