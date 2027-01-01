# AGENTS.md — Thread Collector

AI 에이전트(OpenClaw, Daegu-Agent-Crew 러너 등)가 이 저장소를 쓸 때의 규칙입니다.
사람용 설명은 [README.md](README.md), 상세 스킬 문서는 [skills/thread-collector/SKILL.md](skills/thread-collector/SKILL.md) 를 보세요.

## 30초 요약

Threads 글 URL 하나를 **한 편의 글로** 합치는 도구입니다. 웹 화면, HTTP API, CLI가 같은 핵심 모듈(`src/collector.js`)을 공유합니다.

```bash
node cli.js <threads-url> --json     # 에이전트용: JSON 하나를 표준출력으로
node server.js                       # 사람용 화면 + POST /api/collect (기본 8787)
```

## 에이전트가 지킬 것

1. **JSON으로 받는다.** `--json` 을 붙이면 `{ok, author, pages[], text, pageCount, wordCount, complete, warnings}` 가 나옵니다. 사람용 문구 파싱은 하지 마세요.
2. **실패를 내용으로 바꾸지 않는다.** 종료 코드 `3`(`blocked`·`not_found`·`timeout`)이면 "가져오지 못했다"고 보고합니다. 기억으로 본문을 채우면 안 됩니다.
3. **`complete: false` 를 확인한다.** `warnings` 가 있으면 내용을 사용자에게 알립니다. `complete: true`는 받은 응답에서 알려진 누락이 없다는 뜻이며 전체 스레드의 끝을 확인했다는 보장은 아닙니다. 다른 작성자의 댓글은 누락 증거가 아닙니다.
4. **한 번만 부른다.** 같은 URL 반복 호출 금지. 결과를 저장해 재사용합니다.
5. **출처를 남긴다.** 인용 시 `author.handle` 과 `url` 을 함께 표기합니다.
6. **대량 수집·우회 금지.** Threads 약관과 저작권을 지키고, 공개 글의 개인적 보관·요약 범위에서 씁니다.

## 자주 쓰는 호출

```bash
# 기본: 이어진 글까지, JSON
node cli.js https://www.threads.com/@user/post/CODE --json

# 첫 글만
node cli.js https://www.threads.com/@user/post/CODE --no-continue --json

# 파일로 저장 (경로를 돌려받아 읽기)
node cli.js https://www.threads.com/@user/post/CODE --out /tmp/thread.md

# 이미 떠 있는 서버에 위임
node cli.js https://threads.net/t/CODE --endpoint http://localhost:8787 --json

# 오프라인 형식 확인
node cli.js --demo --json
```

## 오류 코드

| 코드 | HTTP | 의미 |
| --- | --- | --- |
| `invalid_url` | 400 | Threads 주소가 아님 |
| `not_a_post_url` | 400 | 프로필 주소 등 글 하나가 아님 |
| `not_found` | 404 | 삭제·비공개 |
| `rate_limited` | 429 | 잠시 제한 |
| `blocked` | 502 | 로그인 벽(내용 없음) |
| `upstream_error` | 502 | Threads 접속 실패 |
| `timeout` | 504 | 15초 초과 |

## 테스트

```bash
node tests/run-tests.js   # 단위·통합 (네트워크 불필요)
node tests/e2e.js         # headless Chromium (npm install 필요)
```
