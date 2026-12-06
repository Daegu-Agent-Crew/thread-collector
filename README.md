# thread-collector — 스레드를 한 편의 글로

[Thread Collector](https://thread.choshg.com/) (김종진 초실행관 제작) 기능을 참고해 구현하는 스레드 수집·병합 웹서비스. 원본 서비스의 기능을 벤치마킹한 자체 구현입니다 (코드·에셋 복제 아님).

## 원본 기능 (복제 대상)
- X(트위터) 등에서 여러 개로 나누어진 스레드를 **자동 인식 → 한 편의 글로 병합**
- 링크 입력 → 수집 버튼 → 결과 표시 (페이지 수·단어 수 카운트)
- 수집한 리스트 보관

## 구현 계획
- [ ] **P1 입력·수집**: 스레드 첫 트윗 URL 입력 → 스레드 전체 조회 (X API or nitter 계열 소스) → 순서 정렬
- [ ] **P2 병합·뷰어**: 트윗 본문·미디어를 한 편의 아티클로 렌더 (본문 우선, 인용은 접기)
- [ ] **P3 내보내기**: 마크다운·이미지(스크롤본)·PDF 내보내기
- [ ] **P4 보관**: 수집 목록 (localStorage → 후에 GitHub Gist/리포 저장 옵션)
- [ ] **P5 배포**: GitHub Pages — https://daegu-agent-crew.github.io/thread-collector/

## 구조 (예정)
- index.html — 싱글 페이지 앱 (바닐라 JS 우선, CDN 의존 최소화)
- docs/RESEARCH.md — 원본 서비스 화면·동작 분석

## 규칙
- 게이트: l2-check 0건 + Pages 200 확인 후 완료 보고
- 원본 저작물(텍스트·디자인 에셋) 복제 금지 — 기능 참고만

계보: 회장님 지시 2026-12-07 · 운영 agent:daeguru (Daegu Agent Crew)
