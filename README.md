<div align="center">

<img src="public/icon-192.png" width="88" alt="학점플래너 아이콘">

# 학점플래너

**졸업까지, 편하게, 생각대로.**

샘물 기록을 한 번 불러오면 졸업요건을 영역별로 판정하고,<br>
남은 학기에 무엇을 들어야 졸업하는지 계획까지 짜 줍니다.

상명대학교 천안캠퍼스 · 2022~2026학번

[![CI](https://github.com/mungn0603-code/grad-planner-smu/actions/workflows/ci.yml/badge.svg)](https://github.com/mungn0603-code/grad-planner-smu/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/mungn0603-code/grad-planner-smu?label=release)](https://github.com/mungn0603-code/grad-planner-smu/releases/latest)
![Web](https://img.shields.io/badge/Web-PWA-0E207F)
![Android](https://img.shields.io/badge/Android-APK-3DDC84?logo=android&logoColor=white)

[**바로 써 보기**](https://grad-planner-dusky.vercel.app) · [Android 앱 받기](https://github.com/mungn0603-code/grad-planner-smu/releases/latest) · [설계 결정 기록](docs/decisions/README.md) · [작업명세서](docs/SPEC.md)

<img src="docs/images/mobile-calculator.jpg" width="270" alt="학점 계산기: 졸업까지 17학점 남음, 부족한 영역 목록">
&nbsp;&nbsp;
<img src="docs/images/mobile-planner.jpg" width="270" alt="학점 플래너: 남은 두 학기에 들을 과목 추천">

</div>

## 목차

- [왜 만들었나](#왜-만들었나)
- [체험하기](#체험하기)
- [기능](#기능)
- [어떻게 동작하나](#어떻게-동작하나) · [대표 설계 결정 → 핵심 코드](#대표-설계-결정--핵심-코드) · [얼마나 맞는지 어떻게 확인했나](#얼마나-맞는지-어떻게-확인했나)
- [기술 스택](#기술-스택)
- [개발](#개발)
- [문서](#문서)
- [AI 활용 기록](#ai-활용-기록)
- [라이선스](#라이선스)

## 왜 만들었나

졸업요건은 학번·학과·전공제도마다 다릅니다. 학생은 교육과정표와 성적표를 나란히 놓고 한 과목씩 맞춰 봐야 하고, 계산이 한 번 틀리면 빠진 요건을 졸업 직전에야 알게 됩니다. 상명프렌즈가 천안캠퍼스 학생 15명을 대면 상담했을 때도 이 문제가 나왔습니다.

학점플래너는 이 계산을 대신해 **졸업까지 남은 것을 놓치지 않게** 하는 것을 첫 번째 목표로 합니다.

2026-11 첫 배포 뒤 실사용자 350명 이상이 방문했고(2026-12-07 기준), 실제 학생 계정으로 샘물 가져오기를 확인했습니다. 최신 릴리스는 `v1.12.0`이며, 최근 작업 흐름은 [최근 작업 정리](docs/handoff/2026-12-29-feedback-3.md)에 있습니다.

## 체험하기

샘물 계정이 없어도 아래 테스트 아이디로 모든 화면을 볼 수 있습니다. 실제 학생이 아닌, 이름을 바꾼 시연용 기록입니다.

| 아이디 | 비밀번호 | 학생 |
|---|---|---|
| `1001` | `1234` | 2022학번 그린화학공학과 신입학, 마이크로전공 3개 |
| `1002` | `1234` | 2026학번 그린화학공학과 일반편입 |
| `1003` | `1234` | 2022학번 그린화학공학과 신입학, 제2전공 정보보안공학과 |
| `1004` | `1234` | 2024학번 경영공학과 유학생 |

[바로 써 보기](https://grad-planner-dusky.vercel.app) → **시작하기** → 동의 → 아이디·비밀번호 입력

**앱으로 쓰기**
- iPhone: 사파리에서 열고 공유 → **홈 화면에 추가**
- Android: Chrome 메뉴 → **홈 화면에 추가**, 또는 [Releases](https://github.com/mungn0603-code/grad-planner-smu/releases/latest)에서 APK를 받아 설치

## 기능

| | |
|---|---|
| **학점 계산기** | 샘물 기록으로 교양, 전공, 학과 내규까지 영역별 충족 여부를 판정합니다. 수강 중인 과목으로만 채운 요건과 아직 입력하지 않은 항목은 `충족`과 따로 보여 주고, 샘물 취득학점과 다르면 `샘물과 다른 학점 N개`로 표시합니다 |
| **학점 플래너** | 남은 학기마다 들을 과목을 추천합니다. 계절학기, 학점 이월, 전공제도를 바꾸면 바로 다시 계산하고, e-러닝 제한이나 학사경고 같은 수강신청 규정도 지킵니다 |
| **조기졸업 · 학석사연계** | 일반 조기졸업(평점 4.0)과 학·석사연계과정(일찍 졸업하면 3.5, 8학기 졸업이면 3.0) 자격을 항목별로 따져 보고, 남은 학점에서 평균 몇 점이 필요한지 알려 줍니다. 목표를 6·7학기로 바꾸면 플래너 계획도 그에 맞춰 다시 짭니다 |
| **재수강 추천 · 관리** | 졸업 계획은 그대로 두고 남은 자리에 재수강할 과목을 골라 줍니다. 목표 평점을 넣으면 가장 적은 학점으로 닿는 조합을, 비워 두면 효과가 큰 세 과목을 추천합니다. 학점포기 결과도 미리 계산해 봅니다 |
| **전공제도 계획** | 심화전공·제2·3전공·부전공·연계·융합·자기설계융합·마이크로전공을 가상 미리보기로 넣어 보고 비교합니다 |
| **학사 챗봇** | 학교 학사 규정·공지 원문을 근거로 질문에 답합니다. 동의를 켜면 내 졸업현황과 과목별 성적까지 함께 확인하고, 학적이 바뀌면 이전 답변에 변경 전 기준임을 표시합니다 |
| **이수 현황** | 지금까지 들은 과목과 학기별 평점 추이(스파크라인)를 한눈에 봅니다 |
| **어디서나 이어서** | 구글·카카오로 로그인하면 다른 기기에서도 이어서 봅니다(선택). 두 기기의 저장이 겹치면 어느 기록을 남길지 묻습니다 |

편입생·유학생·휴학생·학번별 기준처럼 학생마다 다른 조건을 그대로 반영합니다.

<details>
<summary>PC 화면 보기</summary>

<img src="docs/images/calculator.jpg" alt="PC 학점 계산기 화면">
<img src="docs/images/planner.jpg" alt="PC 학점 플래너 화면">

</details>

## 어떻게 동작하나

```mermaid
flowchart LR
  S["학생 브라우저·앱"] -- "학번·비밀번호 (한 번만 쓰고 저장 안 함)" --> F["/api/smul<br>Vercel 서울"]
  F -- "로그인 대행" --> P[("샘물")]
  F -- "이수 기록" --> S
  S --> E["판정 엔진 + 정수계획 추천<br>기기 안에서 계산"]
  S -. "로그인했을 때만 (충돌 방지)" .-> A["/api/account<br>Supabase 서울"]
  S -. "질문할 때 (동의 시 익명 요약만)" .-> C["/api/chat<br>규정 검색 + AI"]
```

- **성적은 기기 안에서 계산합니다.** 판정·추천·조기졸업 진단·과목별 성적 챗봇 답변은 브라우저(Web Worker) 안에서 돌고, 원본 과목 목록을 서버로 보내 계산하지 않습니다([ADR 0009](docs/decisions/0009-data-minimization.md), [ADR 0049](docs/decisions/0049-chatbot-personal-route.md)).
- **추천은 정수계획(HiGHS)으로 풉니다.** 요건을 모두 채우는 계획을 최적으로 찾고, 시간이 넘으면 탐욕 방식으로 대신합니다([ADR 0003](docs/decisions/0003-ilp-recommendation.md)).
- **엔진은 하나, 학교는 데이터로.** 학교마다 코드를 따로 만들지 않고, 졸업요건부터 재수강과 조기졸업 기준까지 모두 데이터로 적습니다([ADR 0001](docs/decisions/0001-one-engine-many-data.md)).
- **앱은 같은 웹을 감쌉니다.** 홈 화면 설치(PWA)와 Capacitor Android 앱이 같은 운영 주소를 엽니다([ADR 0030](docs/decisions/0030-pwa-app-wrap.md)).

### 대표 설계 결정 → 핵심 코드

설계 결정이 코드 어디에 있는지 바로 찾을 수 있게 모았습니다. 각 파일 맨 위에 왜 있는지, 깨면 안 되는 약속(불변식), 파일 구성 목차가 있습니다. 전체 결정은 [주제별 지도](docs/decisions/README.md#주제별-지도)에 있습니다.

| 파일 | 하는 일 | 핵심 이유 | 결정 |
|---|---|---|---|
| [`engine/audit.ts`](engine/audit.ts) | 졸업요건 평가기 | 학교가 바뀌어도 판정 코드는 그대로 두려고, 규칙은 데이터에 두고 판정은 이 한 곳에서만 합니다. 데이터가 없으면 단정하지 않고 '확인 필요'로 둡니다 | [0001](docs/decisions/0001-one-engine-many-data.md) · [0002](docs/decisions/0002-requirement-ir.md) · [0024](docs/decisions/0024-major-system.md) |
| [`engine/plan.ts`](engine/plan.ts) | 남은 학기 추천 | 요건을 모두 채우는 계획이 있는지 증명까지 해야 해서, 덧댄 규칙 대신 정수계획(HiGHS)으로 풉니다 | [0003](docs/decisions/0003-ilp-recommendation.md) · [0051](docs/decisions/0051-planner-rules-and-security.md) |
| [`engine/retake.ts`](engine/retake.ts) | 재수강 추천·관리 | 재수강 때문에 졸업 계획이 흔들리면 안 되므로, 졸업 계획을 먼저 풀고 남은 자리에만 재수강을 넣습니다 | [0045](docs/decisions/0045-retake-recommendation.md) · [0048](docs/decisions/0048-retake-manage.md) · [0052](docs/decisions/0052-early-graduation-and-ux-polish.md) |
| [`engine/early.ts`](engine/early.ts) | 조기졸업·학석사연계 진단 | 학교마다 다른 평점·학기 기준을 코드에 넣지 않으려고 모두 데이터(`policy.early`)에서 읽습니다 | [0052](docs/decisions/0052-early-graduation-and-ux-polish.md) |
| [`src/chat-local.ts`](src/chat-local.ts) · [`server/chatbot/`](server/chatbot/) | 학사 챗봇 | 개인정보를 서버로 더 보내지 않으려고, 과목 성적 질문은 브라우저가 기기 안의 기록으로 답합니다 | [0046](docs/decisions/0046-chatbot-architecture.md) · [0049](docs/decisions/0049-chatbot-personal-route.md) |
| [`server/smul/breaker.ts`](server/smul/breaker.ts) | 샘물 장애 차단기 | 학교 시스템이 아플 때 더 두드리지 않으려고, 비밀번호 오류는 빼고 시스템 장애만 세어 요청을 줄입니다 | [0013](docs/decisions/0013-smul-failure-handling.md) |
| [`api/account.ts`](api/account.ts) | 계정 저장 | 다른 기기에서 바꾼 기록을 모르고 덮어쓰지 않도록, 마지막으로 읽은 시각이 맞을 때만 저장합니다 | [0053](docs/decisions/0053-account-save-cas.md) |

### 얼마나 맞는지 어떻게 확인했나

수치마다 무엇을, 몇 건으로, 언제 쟀는지 함께 적었습니다. 시나리오별 확인 방법과 아직 다루지 않는 경우는 [검증 기준](docs/VERIFICATION.md)에 있습니다.

| 확인 | 결과 | 측정 조건 |
|---|---|---|
| 첫 앱과 판정 비교 | 설명 안 된 불일치 0 ([ADR 0004](docs/decisions/0004-oracle-verification.md)) | 천안 40개 학과, 합성 학생 3,700명, PR마다 CI에서 다시 확인 |
| 추천 품질 | 제약 위반 0, 최적 증명 3,697/3,700 ([ADR 0003](docs/decisions/0003-ilp-recommendation.md)) | 2026-12-28, 위와 같은 3,700개 사례. 나머지 3건은 계산 제한 3초 안에 증명하지 못함 |
| 졸업 기준 | 천안 졸업이수학점표 2022~2026과 모두 일치 ([ADR 0054](docs/decisions/0054-cheonan-guidebook-alignment.md)) | 2026-12-28, `engine/v14.guidebook.test.ts` |
| 추천 속도 | p50 52ms, p95 240ms | 2026-12-28, 3,700사례 측정. 기준은 p95 1초 |
| 챗봇 응답 속도 | 평균 1.04초 ([성능 보고서](docs/reports/chatbot-latency-context-optimization.md)) | 2026-12-11, 대표 질문 5종, `gemini-3.5-flash-lite` |
| 챗봇 내 현황 질문 | 평가 세트 68/69 ([ADR 0049](docs/decisions/0049-chatbot-personal-route.md)) | 2026-12-12, 69문항 9분류, 모델 호출 없이(`--dry`) |
| 챗봇 문서 찾기 | 문서별 질문 649개 중 96.1%에서 정답 문서를 찾음 ([ADR 0058](docs/decisions/0058-chatbot-course-term-ontology.md)) | 2026-12-31, 운영 DB, AI에 주는 8개 문단 기준 |
| 실제 사용 | 실사용자 350명 이상 방문 | 2026-11-08 ~ 12-07 Vercel 집계 |
| 엔진·서버 테스트 | 전부 통과 | 2026-12-28, `npm test` (엔진 `v1`·`v3`~`v16`, 계정·샘물·챗봇·화면 상태) |

이수 기록은 샘물 값을 정답으로 보고, 계산 결과가 샘물과 다르면 화면에 그 차이를 표시합니다([ADR 0016](docs/decisions/0016-smul-source-of-truth.md)). 모든 PR에서 타입 검사, 빌드, 엔진 테스트, 오라클 검사를 돌리고, 앱 파일이 바뀌면 Android·iOS 빌드도 돌립니다.

## 기술 스택

![React](https://img.shields.io/badge/React_19-20232A?logo=react&logoColor=61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-646CFF?logo=vite&logoColor=white)
![HiGHS](https://img.shields.io/badge/HiGHS-WebAssembly-654FF0?logo=webassembly&logoColor=white)
![Vercel](https://img.shields.io/badge/Vercel-000000?logo=vercel&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-3FCF8E?logo=supabase&logoColor=white)
![Capacitor](https://img.shields.io/badge/Capacitor-119EFF?logo=capacitor&logoColor=white)

왜 이 조합인지는 [ADR 0021](docs/decisions/0021-stack-review.md)에 대안과 함께 적었습니다.

## 개발

필요한 것: Node.js 24 이상 (TypeScript를 Node에서 바로 실행합니다)

```bash
git clone https://github.com/mungn0603-code/grad-planner-smu.git
cd grad-planner-smu
npm ci
npm run oracle      # 첫 앱으로 오라클 정답을 만든다(V1 테스트가 씀, git에는 넣지 않음)
npm run typecheck   # 타입 검사
npm test            # 엔진 테스트
npm run dev         # 개발 서버(http://localhost:5173), /api/smul·/api/account도 함께 붙는다
npm run build       # 배포용 빌드(dist/)
```

오라클은 상명프렌즈 첫 앱(V44)이 낸 판정 결과입니다. 새 엔진이 같은 사례에서 같은 결과를 내는지 비교해 이식이 맞는지 확인합니다.

<details>
<summary>환경 변수</summary>

서버 함수(`api/`, 나눈 모듈은 `server/`)에서만 씁니다. 값은 Vercel 환경 변수(배포)나 `.env`(개발)에 넣고 저장소에는 올리지 않습니다.

| 이름 | 필수 | 뜻 |
|---|---|---|
| `SUPABASE_URL` | 예 | Supabase 프로젝트 URL |
| `SUPABASE_ANON_KEY` | 챗봇 관리 | 관리자 API가 로그인 사용자 권한(관리자·담당자·운영자, ADR 0047) 그대로 DB를 부를 때 쓰는 공개 키 |
| `SUPABASE_SERVICE_ROLE_KEY` | 예 | Supabase 비밀 키(service role). 서버 함수에서만 씁니다 |
| `SMUL_KEY_SECRET` | 예 | 학번·IP를 HMAC으로 가리는 임의의 긴 문자열 |
| `CF_ACCOUNT_ID` | 챗봇 | Cloudflare Workers AI 계정 ID (`@cf/baai/bge-m3` 임베딩) |
| `CF_API_TOKEN` | 챗봇 | Cloudflare Workers AI 추론 전용 토큰 |
| `GEMINI_API_KEY` | 챗봇(1차) | Gemini API 키 (실시간 답변 및 문서 인덱싱 추출, 기본 `gemini-3.5-flash-lite`) |
| `GEMINI_MODELS` | 아니요 | 쉼표 구분 Gemini 모델 폴백 목록 (미지정 시 `gemini-3.5-flash-lite,gemini-3.5-flash`) |
| `OPENROUTER_API_KEY` | 챗봇(대체) | OpenRouter API 키 (`GEMINI_API_KEY` 미사용 시 대체 호출) |
| `OPENROUTER_MODELS` | 아니요 | 쉼표 구분 OpenRouter 모델 폴백 목록 |
| `LLM_PROVIDER` | 아니요 | `gemini` 또는 `openrouter` 명시 지정 (미지정 시 `GEMINI_API_KEY` 우선) |
| `GITHUB_ACTIONS_TOKEN` | 챗봇 관리 | 관리자 화면에서 PDF OCR·주간 자동 수집 워크플로 실행용 PAT(`actions:write`) |
| `SMUL_TEST` | 아니요 | 테스트 아이디(시연·심사용). `{"<4자리 아이디>": {"pw", "id"(표시 학번), "rows", "student", …}}` 꼴로, 샘물 가져오기 응답에서 이름을 바꾸고 이수 현황만 담습니다. 개발 서버는 `private/test-accounts.json`을 읽습니다 |
| `VITE_REPORT_URL` | 아니요 | 졸업요건 오류 신고를 받을 주소. 없으면 신고 문구를 클립보드에 복사합니다 |

GitHub Actions 비밀값 `ANDROID_KEYSTORE`·`ANDROID_KEYSTORE_PASSWORD`는 Android 앱 서명용입니다([ADR 0030](docs/decisions/0030-pwa-app-wrap.md)).

</details>

<details>
<summary>배포와 앱 빌드</summary>

- **웹**: Vercel 프로젝트 `grad-planner`. `main`에 병합하면 운영 배포(https://grad-planner-dusky.vercel.app), PR마다 미리보기 배포가 생깁니다. 환경 변수는 운영 배포에만 들어 있습니다.
- **앱**: GitHub Actions `App` 워크플로가 Android APK와 iOS 시뮬레이터 빌드를 만듭니다. 앱은 운영 주소를 열기 때문에 화면을 고쳐도 앱을 다시 빌드할 필요가 없습니다.

</details>

## 문서

| 문서 | 내용 |
|---|---|
| [작업명세서](docs/SPEC.md) | 무엇을, 왜, 어떤 순서로 만드는지. 전공제도 명세, 기능 범위, 개발 규칙, 이식 계획, 테스트 기준 |
| [검증 기준](docs/VERIFICATION.md) | 학사 용어와 규칙, 시나리오별 확인 방법(자동·수동), 다루지 않는 경우, 검산 대조표 |
| [설계 결정 기록](docs/decisions/README.md) | 결정마다 근거와 검토한 대안 (ADR). 처음이라면 맨 위 다섯 개부터 |
| [구현 기록](docs/ARCHITECTURE.md) | 첫 버전의 설계·검증 기록 |
| [최근 작업 정리](docs/handoff/2027-01-02-screen-and-chat-fixes.md) | 화면 넓어짐·챗봇 안내·체험 계정 수정, 남은 일 |
| [챗봇 개선 작업 정리](docs/handoff/2026-12-31-chatbot-quality.md) | 챗봇 검색·답변 개선, 운영 DB 적용, 남은 일 |
| [3차 피드백 작업 정리](docs/handoff/2026-12-29-feedback-3.md) | 3차 피드백 반영과 전체 점검 |
| [12월 중순 작업 정리](docs/handoff/2026-12-18-recent-updates.md) | 재수강 개편, 상태 표시, 조기졸업, 여러 기기 저장 |
| [챗봇 운영 핸드오프](docs/handoff/2026-12-08-chatbot-ops.md) | 학사 챗봇 운영 가동 현황·DB 적재·환경 변수 키 위치 |
| [챗봇 성능 개선 보고서](docs/reports/chatbot-latency-context-optimization.md) | Gemini 3.5 추론 강도·문맥 실측 비교, 응답 속도(1.04초)·모바일 화면 최적화 기록 |

<details>
<summary>이식 진행 (P0~P9 완료)</summary>

첫 버전(claude.ai 아티팩트)을 이 저장소로 파트별로 옮겼습니다.

| 파트 | 내용 | 상태 |
|---|---|---|
| P0 | 명세서·작업 규칙·결정 기록·기술 스택 결정 | 완료 |
| P1 | 개발 환경·CI | 완료 |
| P2 | 졸업요건 판정 엔진·천안캠퍼스 데이터·오라클 | 완료 |
| P3 | 범위 정리(천안캠퍼스 한정) | 완료 |
| P4 | 수강 계획 추천 | 완료 |
| P5 | 전공제도 재정의 | 완료 |
| P5b | 연계·융합전공 데이터 | 완료 |
| P5c | 교육과정 빈칸 정리 | 완료 |
| P6 | 샘물 가져오기 | 완료 |
| P7 | 화면 | 완료 |
| 배포 | 첫 운영 반영 v1.0.0 | 완료 |
| P8 | 회원제(구글·카카오 로그인) | 완료 |
| P9 | 홈 화면 설치·앱 포장 | 완료 |

</details>

## AI 활용 기록

Claude Code로 개발했습니다. Claude Code는 개발 도구로, 브랜치·커밋·PR·병합을 사용자가 지시한 대로만 진행합니다. 작업마다 이슈에 무엇을·왜·완료 기준을 먼저 적고, 결정은 ADR에, 모듈의 이유는 파일 머리 주석에 남깁니다. 커밋 작성자는 사용자 한 명이고, 의존성 추가는 사용자 승인 뒤에 합니다([작업명세서](docs/SPEC.md) '개발 규칙').

**잘된 사례**

| 사례 | 결과 |
|---|---|
| 추천을 탐욕 보정 대신 정수계획 문제로 다시 분류 | 3,700개 사례에서 하드 제약 위반 0, 최적 증명 3,700/3,700 ([ADR 0003](docs/decisions/0003-ilp-recommendation.md)) |
| 첫 앱을 오라클로 두고 새 엔진과의 차이를 자동 측정 | 40개 학과 3,700개 사례에서 설명 안 된 불일치 0 ([ADR 0004](docs/decisions/0004-oracle-verification.md)) |
| 남용 방어를 표준(OWASP·NIST)과 공개 구현에 견줘 설계 | 시스템 장애만 세는 단계적 차단기, IP·학번 제한 ([ADR 0013](docs/decisions/0013-smul-failure-handling.md)) |
| 두 기기 저장 충돌을 '마지막 저장이 이김', '서버에서 읽고 비교'와 견줘 설계 | PC의 옛 화면이 휴대폰에서 고친 계획을 덮던 문제를, DB 함수 하나에서 시각을 비교하는 방식으로 막음 ([ADR 0053](docs/decisions/0053-account-save-cas.md)) |
| 챗봇 과목 성적 질문을 과목 목록을 서버로 보내지 않고 해결 | 질문 경로를 나눠 브라우저가 기기 안의 기록으로 답함. 평가 세트 68/69 ([ADR 0049](docs/decisions/0049-chatbot-personal-route.md)) |

**AI가 틀려 사람이 고친 사례**

| AI가 낸 안 | 사람이 고친 것 |
|---|---|
| 다전공을 '여러 전공 듣기' 하나로만 다룸 | 학교 명세대로 전공제도 8종으로 재정의 ([작업명세서](docs/SPEC.md) '전공제도 명세', [ADR 0024](docs/decisions/0024-major-system.md)) |
| 마이크로전공을 신청만 해도 이수 형태를 바꿔 전공심화가 빠짐 | 마이크로전공 2개 '이수' 기준으로 정정 ([ADR 0017](docs/decisions/0017-what-if-mode-category.md)) |
| 탐욕 규칙을 계속 덧대 회귀가 4건에서 9건으로 늘어남 | 덧대기를 멈추고 문제 분류부터 다시 해 정수계획으로 전환 ([ADR 0003](docs/decisions/0003-ilp-recommendation.md)) |

## 라이선스

© 2026 Gyunam Moon. All rights reserved. 허락 없이 복제·수정·배포할 수 없습니다. 학교 자료와 오픈소스는 원래 권리자의 조건을 따릅니다([LICENSE](LICENSE)).
