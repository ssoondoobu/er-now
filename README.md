# 지금 응급실 — 배포 가이드

프런트(화면)와 API 중계 서버(Worker)가 한 프로젝트로, `wrangler deploy` 한 번에 함께 배포됩니다.
배포된 주소에서는 화면이 같은 서버의 `/api/er`를 자동으로 호출하므로 **별도 설정 없이 바로 실시간**으로 동작합니다.

## 준비물
- Node.js (https://nodejs.org, LTS)
- Cloudflare 계정 (https://dash.cloudflare.com — 무료)
- 공공데이터포털 서비스키 (이미 발급됨, **Decoding 키** 사용)

## 배포 (최초 1회, 약 10분)

```bash
# 1. wrangler 설치 + 로그인 (브라우저 창이 뜸)
npm i -g wrangler
wrangler login

# 2. 이 폴더로 이동
cd er-now-deploy

# 3. API 인증키 등록 — 프롬프트가 뜨면 포털의 "일반 인증키(Decoding)" 붙여넣기
#    ⚠ %2B, %3D 가 들어간 Encoding 키를 넣으면 인증 실패함
wrangler secret put SERVICE_KEY

# 4. 배포
wrangler deploy
```

성공하면 `https://er-now.<계정명>.workers.dev` 주소가 출력됩니다.
그 주소를 폰에서 열면 끝 — 헤더에 "실시간"이 떠야 정상입니다.

## 확인 방법
- `https://er-now.<계정명>.workers.dev/api/er?stage1=경기도&stage2=수원시` 를 열면 병원 JSON이 보여야 함
- 에러 시 `{"error":...}` 가 뜸:
  - `SERVICE_KEY_IS_NOT_REGISTERED` → 키 오타 또는 Encoding 키를 넣은 것. `wrangler secret put SERVICE_KEY` 다시
  - `LIMITED_NUMBER_OF_...` → 일일 트래픽 초과 (개발계정). 운영계정 전환 필요

## 수정 후 재배포
`public/index.html`(화면) 또는 `src/index.js`(API)를 고친 뒤:
```bash
wrangler deploy
```

## 비용
Cloudflare Workers 무료 티어: 하루 10만 요청 — 초기엔 충분.
공공데이터포털 개발계정 트래픽 제한이 먼저 걸리므로, 사용자가 늘면
포털에서 "활용사례 등록 → 운영계정"으로 전환해 트래픽을 늘리세요.

## v2 과제 (코드에 TODO로 표시)
- 병원 등급·좌표 병합 (getEgytListInfoInqire / getEgytLcinfoInqire) → 거리순 정렬
- 달빛어린이병원 실데이터 (보건복지부 지정 목록)
- 자리 알림 푸시 (Workers Cron + Web Push)
- 전국 시군구 선택 목록

## 관리자 화면 · 사용 통계
- 주소: `https://er-now.<계정명>.workers.dev/admin` — 비밀번호는 `ADMIN_PASSWORD` 시크릿 (`배포하기.bat` 5단계에서 등록, 바꾸려면 `.admin_done` 삭제 후 재실행)
- 볼 수 있는 것: 일별 방문자·첫 방문 비율, 시간대·요일, 상황 선택, 조회 지역, 병원별 전화/가기/공유, 유입 경로, 재방문 간격, 기기, 공공데이터 호출 수
- 저장 방식: Durable Object(SQLite) `Stats` 에 "날짜·시 / 행동 / 분류값 / 횟수"만 저장. IP·기기 ID·위치 좌표는 저장하지 않음 (`src/stats.js`)
- 화면 → 서버: `POST /api/t` (허용 목록에 있는 행동만 받음, `src/index.js` 의 `EVENTS`)
- 로그인 5회 실패 시 15분 잠금, 세션 7일
