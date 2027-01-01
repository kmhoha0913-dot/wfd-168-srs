# WFD 170 SRS — GoPTE WFD 2026 W52 받아쓰기 + 에빙하우스 망각곡선 자동 복습

김명호 님의 **PTE WFD(Write From Dictation) 개인 학습용** 웹사이트입니다.
GoPTE WFD 기출문제 2026년 52주차 PDF의 168문장(`#001`~`#168`) + 2026-12-29 수시 복귀 1문장(`#169`) + 2026-12-31 수시·정기 복귀 4문장(`#170`~`#173`)에서 정기 제외 3문장(`#165` `#167` `#168`)을 뺀 **활성 170문장**을 그대로 받아쓰기 연습하고,
**에빙하우스 망각곡선 이론**에 기반한 동적 간격반복(SRS)으로 다음 복습일을 자동으로 잡아 줍니다.
(`data.js` 배열에는 제외 3문장까지 **총 173개**가 들어 있고, 제외 문장은 `excluded: true` + `2026-12-31 정기 제외` 배지로 보관만 하며 복습 큐·진행률에서는 빠집니다.)

> 📌 **2026-12-31 수시·정기 업데이트 반영** — 수시 복귀 2문장 `#170` `Students are permitted to park at campus parking spaces.`, `#171` `Plants are the living things that can grow on land or in water.` (`2026-12-31 수시 복귀`)와 정기 복귀 2문장 `#172` `Government reforms have been proposed at all levels.`, `#173` `Your term paper should be about a current social issue.` (`12/31~1/6 정기 복귀`)를 배열 끝에 새 ID로 append했습니다. 정기 제외 3문장은 `#165` `Textile manufacturing plays a large role in improving economies.`, `#167` `You should be part of the team.`, `#168` `The university requires all new students to attend an orientation session before classes begin.` 로, 삭제하지 않고 `excluded: true`로 표시해 전체 탭의 `제외` 필터에서 기존 기록을 그대로 열람할 수 있습니다. 기존 문장의 ID·순서·내용은 그대로라 기존 학습 기록(localStorage `wfd168_state_v2`, Firebase `sync/wfd168_mhwfd168`)이 유지됩니다.
>
> 📌 **2026-12-29 수시 업데이트 반영** — `#169` `The design of modern cities is a challenge for urban planners.` (`2년 12개월+ 만에 복귀`)를 배열 끝에 새 ID로 append했습니다.

- 기본 주소: **https://kmhoha0913-dot.github.io/wfd-168-srs/**
- 동기화 주소(명호님 전용 코드): **https://kmhoha0913-dot.github.io/wfd-168-srs/?sync=mhwfd168**

> ⚠️ **개인 학습용** — 문장 데이터는 GoPTE WFD 기출문제 2026년 52주차 PDF(개인 학습용, 무단 배포 금지)에서 추출했습니다.
> 이 저장소는 본인 학습 목적의 개인 도구이며, 검색엔진 노출 방지를 위해 `<meta name="robots" content="noindex, nofollow">`와 `robots.txt`가 적용되어 있습니다. 문장 데이터의 상업적 배포·재배포를 금합니다.

기존 **하루 영어 298**(`kmhoha0913-dot/daily-english-298`, Firebase `sync/mh298`)과는 저장소·로컬 저장소 키·Firebase DB 경로가 **완전히 분리**되어 있습니다.

---

## 주요 기능

### 1. GoPTE 스타일 실전 WFD 연습
- **TTS 오디오 재생** (Web Speech API `speechSynthesis`)
  - 재생 / 다시 듣기, 재생 횟수 배지 (`재생 0회 · 2번 듣고 정답 확인`)
  - 속도 `0.75x · 0.9x · 1.0x · 1.15x · 1.3x`, 억양 `US · UK · AU` (기기에 해당 음성이 없으면 가까운 영어 음성으로 대체)
  - iOS Safari에서도 사용자 클릭 제스처 안에서 재생, 미지원/실패 시 친절한 안내
- **단어 단위 자동 채점**
  - 대소문자·구두점 무시 (하이픈은 공백으로 처리: `world-renowned` = `world renowned`)
  - **추가로 쓴 단어(Extra words)는 감점 없음** — 정확도는 정답 문장 단어 기준으로만 계산
  - 첫 글자 대문자 · 끝 마침표 여부는 별도 팁 배지로 표시
  - 결과: 맞은 단어(초록) / 빠짐·스펠링 틀림(빨강, 내가 쓴 단어 표시) / 추가 단어(주황·회색)
  - **틀린 단어만 다시 치기** 퀵 확인 모드 (첫 글자·글자 수 힌트, 정답 보기)
  - 정답 문장 + 한국어 해석 토글, 풀이 전 힌트(해석·단어 수·첫 글자 마스크)
  - 단축키: `Ctrl+R` / `Option(Alt)+R` 재생 (맥 `⌘+R` 새로고침 유지), `Enter` 채점 / 채점 후 다음 문장 (`Shift+Enter` 줄바꿈)
  - 설정에서 **단어 순서 무관 채점**(연습용, 기본 OFF) 선택 가능
- **GoPTE 암기 모드 4대 기능** (채점 결과 화면)
  - ⌨️ **키보드로 따라 쳐보세요** — 틀렸을 때(100% 미만) 자동으로 펼쳐지고, 정답 문장을 글자 단위로 실시간 하이라이트(맞은 글자 초록 · 오타 빨강 · 아직 안 친 글자 회색). 다 치면 `✅ 따라 치기 완료!` + 완료 횟수 저장 (`암기 완료까지 2회 남음` 배지, 1회만 치고 다음 문장으로 넘어가도 막지 않음), `다시 치기` 버튼
  - 🔁 **쉐도잉** — 정답 문장 TTS 재생 → 3초 따라 말하기 텀 → 자동 반복 (`■ 쉐도잉 중지`, 재생/따라 말하기 상태 배지). 문장 이동·탭 전환·중지 시 `speechSynthesis.cancel()` + 타이머 정리
  - **` / ` 끊어 읽기** — 정답 문장을 의미 덩어리(2~5단어 안팎) 청크로 표시 (`logic.js`의 `chunkSentence`, 예: `Our professor is hosting / the business development conference.`). 토글 상태는 `localStorage`에 기억되어 다음 문장에도 유지
  - ⭐ **북마크** — 연습/결과 화면 상단 `+ 북마크` / `★ 북마크됨`, 전체 170 탭에 `★ 북마크` 필터 + 각 문장 행의 별표(☆/★) 원클릭 토글, 홈에 `★ 북마크 N문장` 표시. `state.items[id].bookmarked`로 저장·동기화되며 기존 기록에는 없으면 `false`로 안전하게 처리
  - 채점 결과의 `↺ 다시 도전` 버튼 — 이 문장을 처음부터 다시 풀기 (SRS 기록만 되돌리고 북마크·따라 치기 횟수는 유지)

### 2. 에빙하우스 망각곡선 기반 동적 SRS
문장별로 `stability(S)`, `ease(난이도 계수 1.3~3.2, 기본 2.3)`, `reps(연속 성공)`, `wrongCount`, `lastReviewedAt`, `nextDue(KST)`, `stage(0 미학습 · 1~4 복습 단계 · 5 졸업)`을 저장합니다.

- **기억 보유율**: `R(t) = exp(-t / S)` (t = 마지막 복습 이후 경과 일수)
- **목표 보유율 `targetRetention`** (75% / 80% / 85% / 90%, 기본 80%)
- **다음 복습 간격(일)**: `interval = max(1, round(-S · ln(targetRetention)))`
- **결과별 동적 업데이트** (채점 결과로 자동 추천 + `다시/어려움/좋음/쉬움` 4버튼으로 직접 변경 가능, 버튼마다 예상 `+N일` 실시간 표시)

| 결과 | 조건(자동 추천) | S 업데이트 | ease | 기타 |
|---|---|---|---|---|
| **다시 Again** | 정확도 < 70% 또는 틀린 단어 2개+ | `S = 4.5`로 리셋 (D+1) | `−0.2` | `reps = 0`, `wrongCount +1` |
| **어려움 Hard** | 정확도 70~89% | `S = S × 1.15` (첫 학습이면 `4.5 × 1.15`) | `−0.15` | `reps +1` |
| **좋음 Good** | 정확도 90~99%, 또는 100%인데 3회+ 청취 | 첫 학습 `S = 4.5`, 이후 `S = S × ease` | 유지 | `reps +1` |
| **쉬움 Easy** | 정확도 100% & 1~2회 청취 | 첫 학습 `4.5 × ease × 1.35`, 이후 `S = S × ease × 1.35` | `+0.1` | `reps +1`, 첫 학습이면 D+3 도약 |

- 계산된 다음 간격이 **30일 이상**이면 **졸업(Mastered, stage 5)** — 다음 복습 없음
- 예시(목표 80%): 연속 `좋음` → S 4.5 → 10.35 → 23.8 → 54.7 → 125.9 → 289.6 → **졸업** (간격 1 → 2 → 5 → 12 → 28 → 65일)
- **오늘의 복습 큐 우선순위**: `R(t)`가 가장 낮은(잊어버리기 직전) 문장부터 → 그다음 신규
- **일요일 청소 모드(KST, 기본 ON)**: 일요일에는 신규 0개, `R(t) < 목표` 또는 `wrongCount > 0` 또는 기한 도래 문장만 큐에 올림
- **KST(Asia/Seoul) 날짜 기준** 일자 전환
- 하루 신규 문장 수 3 / 5 / 10 / 15개 설정 (기본 5개 = 약 30분, 주 6일 기준 예상 완주일 자동 계산)

### 3. 대시보드 · 전체 170 · 설정
- **오늘 탭**: `신규 · D+1 · D+3 · D+7 · D+14 · 오늘 완료` 요약, **평균 기억 보유율(%)**, **망각 위험(R < 목표) 문장 수** 배지, 진행률(학습 시작/졸업/취약), 예상 1회독 완주일, **에빙하우스 망각곡선 그래프**(첫 학습 S vs 내 평균 S, 목표 보유율 기준선)
- **채점 결과**: **SVG 망각곡선 미니 그래프** — 복습 전 곡선(점선) vs 복습 후 곡선(실선) + 목표 보유율 기준선 + 다음 복습일(`D+N`) 마커, 4버튼(다시/어려움/좋음/쉬움)과 예상 다음 복습일
- **전체 170 탭**: 번호/영어/한국어 검색, 필터(전체·★ 북마크·미학습·오늘 복습·D+1·D+3·D+7·D+14·취약·졸업·제외), 정렬(번호순 / **망각 위험순(R 낮은 순)** / 다음 복습 임박순), 문장마다 **기억 보유율(%) 컬러 게이지 바**(초록 85%+ / 노랑 70~84% / 빨강 <70%) + `S`·`ease`, 수동 `졸업` / `D+1 복습 예약` / `초기화`(두 번 눌러 확인). 제외 문장(3개)은 `제외` 필터에서만 보이고 `2026-12-31 정기 제외` 배지·줄무늬 배경으로 구분되며 연습·수동 조작 버튼 없이 기존 기록만 열람
- **설정·동기화 탭**: 하루 신규 수, 일요일 청소 모드, 목표 보유율, 단어 순서 무관 채점, TTS 속도/억양, 테마(시스템/라이트/다크), 기기 간 동기화, JSON 백업 내보내기/불러오기, 전체 초기화(2중 확인)

### 4. 기기 간 동기화 (기존 하루 영어와 분리)
- Firebase Realtime Database REST API 사용, **경로: `https://daily-english-d2143-default-rtdb.firebaseio.com/sync/wfd168_<코드>.json`**
- 명호님 동기화 코드 `mhwfd168` → `sync/wfd168_mhwfd168` (기존 `sync/mh298`과 절대 겹치지 않음)
- 항목별 `updatedAt`이 더 최신인 기록이 승리(항목 단위 병합), 설정은 `settingsUpdatedAt` 기준
- `?sync=<코드>` URL로 열면 자동 연결·병합, 초기화도 tombstone(`stage 0` + 최신 `updatedAt`)으로 서버까지 반영

---

## 파일 구성

```
index.html          앱 셸 (탭, 대시보드, 연습/결과, 전체 170, 설정)
styles.css          라이트/다크 테마, 반응형, SVG 망각곡선/게이지 스타일
data.js             window.WFD_DATA — 173항목 (en/ko): PDF 추출 168 + 12/29 수시 복귀 1 + 12/31 수시·정기 복귀 4 (활성 170) + 12/31 정기 제외 3 (`excluded: true`, 기록 보존)
logic.js            순수 로직 (채점 · 에빙하우스 SRS · 큐 · 병합 · 청크 분리 · 북마크/따라 치기 · 제외 문장 스킵) — window.WFDLogic / CommonJS
app.js              UI · localStorage · TTS · Firebase 동기화
tests/extract_pdf.py   PDF → data.js 추출 + 전수 검증 스크립트
tests/logic_tests.js   로직 단위 테스트 50개 (브라우저/Node 공용)
tests/run_tests.py     Playwright E2E 테스트 (데이터·로직·UI·동기화·모바일·스크린샷)
```

## 테스트 실행

```bash
# 로직 단위 테스트 (Node)
node -e "global.window=global; require('./tests/logic_tests.js'); console.log(window.runLogicTests(require('./logic.js')))"

# 데이터 재추출 검증 (pymupdf 필요)
python3 tests/extract_pdf.py /path/to/GoPTE_WFD_2026_W52-*.pdf /tmp/data.js

# E2E 테스트 (Playwright + Chromium)
pip install playwright && playwright install chromium
python3 tests/run_tests.py
```

최근 검증 결과 (2027-01-01, 활성 170문장 · 173항목 기준): E2E 체크 **158/158 통과** (데이터 21항목 · 로직 단위 테스트 50/50 · UI/동기화/모바일/스크린샷 — 콘솔 에러 0건).
