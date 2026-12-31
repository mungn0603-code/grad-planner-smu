# 설계 결정 기록 (Decisions)

학점플래너에서 내린 주요 결정을 하나씩 적는다. 각 문서는 **왜 그렇게 했는지(근거)**, **무엇과 비교했는지(대안·벤치마킹)**, **그래서 무엇이 남았는지(결과·한계)** 를 담는다.
형식은 Michael Nygard의 ADR(Architecture Decision Record) 구조(맥락 → 결정 → 결과)를 따르고, 근거와 벤치마킹 칸을 더했다([원문](https://www.cognitect.com/blog/2011/11/15/documenting-architecture-decisions)).
첫 버전의 구현·측정 기록은 [`docs/ARCHITECTURE.md`](../ARCHITECTURE.md)에 있고, 여기서는 결정과 그 이유만 모은다.

## 처음이라면 이 다섯 개만

| 번호 | 한 줄 요약 |
|---|---|
| [0001](0001-one-engine-many-data.md) | 학교마다 코드를 만들지 않고, 엔진 하나에 학교 규칙을 데이터로 넣는다 |
| [0003](0003-ilp-recommendation.md) | 남은 학기 추천을 덧댄 규칙 대신 정수계획으로 풀어 최적임을 증명한다 |
| [0004](0004-oracle-verification.md) | 첫 앱의 판정을 정답으로 두고 새 엔진과의 차이를 3,700개 사례로 잰다 |
| [0009](0009-data-minimization.md) | 샘물 비밀번호는 저장하지 않고, 필요한 열만 받고, 로그에 개인정보를 남기지 않는다 |
| [0053](0053-account-save-cas.md) | 두 기기에서 저장이 겹치면 덮어쓰지 않고 학생에게 묻는다 |

## 목차

- [처음이라면 이 다섯 개만](#처음이라면-이-다섯-개만)
- [주제별 지도](#주제별-지도)
- [근거 표시](#근거-표시)
- [목록 (번호순)](#목록)
- [새 결정을 남기는 순서](#새-결정을-남기는-순서)

## 주제별 지도

처음 읽는다면 주제마다 굵게 표시한 결정부터 보면 된다. 번호순 전체 목록과 상태는 아래 [목록](#목록)에 있다.

| 주제 | 결정 | 관련 코드 |
|---|---|---|
| ① 엔진·데이터 일반화 | **[0001](0001-one-engine-many-data.md)** 엔진 하나 + 데이터 · **[0002](0002-requirement-ir.md)** 요건 IR · [0004](0004-oracle-verification.md) 오라클 검증 · [0005](0005-data-versioning.md) 연도별 판 · [0016](0016-smul-source-of-truth.md) 샘물이 정답 · [0017](0017-what-if-mode-category.md) 가정해 보기 · **[0024](0024-major-system.md)** 전공제도 · [0007](0007-scope-smu-cheonan.md)·[0023](0023-scope-cheonan-only.md) 범위 | `engine/audit.ts`, `engine/types.ts`, `data/smu-cheonan/` |
| ② 추천·재수강·조기졸업 | **[0003](0003-ilp-recommendation.md)** 정수계획 추천 · [0014](0014-gpa-auto.md) 평점 자동 계산 · [0028](0028-planner-instant-apply.md) 플래너 바로 반영 · **[0045](0045-retake-recommendation.md)** 2단계 재수강 추천 · [0048](0048-retake-manage.md) 재수강 관리 · [0051](0051-planner-rules-and-security.md) 추천·규정 정합성 · **[0052](0052-early-graduation-and-ux-polish.md)** 조기졸업·학석사연계 | `engine/plan.ts`, `engine/retake.ts`, `engine/early.ts`, `src/early.tsx` |
| ③ 샘물 연동·보안 | [0008](0008-smul-import.md) 서버 중계 로그인 · **[0009](0009-data-minimization.md)** 데이터 최소화 · [0010](0010-abuse-limits.md) 시도 횟수 제한 · **[0013](0013-smul-failure-handling.md)** 장애 차단기 · [0025](0025-smul-split-and-profile.md) 함수 나누기 · [0033](0033-security-check-2026-11.md) 보안 점검 · [0051](0051-planner-rules-and-security.md) 도메인 제한·병렬 조회 · [0012](0012-everytime-hold.md) 에브리타임 보류 | `server/smul/`, `api/smul.ts` |
| ④ 회원제·배포·앱 | [0006](0006-web-stack-and-hosting.md) 웹 스택·호스팅 · **[0021](0021-stack-review.md)** 스택 재검토 · [0011](0011-accounts-supabase.md)·**[0029](0029-social-login.md)** 회원제 · **[0053](0053-account-save-cas.md)** 다중 기기 저장 충돌 방지(CAS) · [0027](0027-release-same-project.md) 첫 배포 · **[0030](0030-pwa-app-wrap.md)** PWA·앱 포장 | `api/account.ts`, `supabase/`, `android/` |
| ⑤ 화면 | **[0018](0018-user-facing-copy.md)** 화면 문구 · **[0050](0050-honest-status-and-verification.md)** 상태 4단계·검증 기준 · [0015](0015-dashboard-layout.md)·[0026](0026-screens-major-plan.md)·[0034](0034-survey-feedback-fixes.md)·[0043](0043-requirement-sort.md) 화면 구성 · [0038](0038-ui-redesign-tailwind.md)~[0042](0042-campus-photo-brand-panel.md) 리디자인 · [0019](0019-stageshow-ui-elements.md) 움직임 요소 · [0044](0044-unslop-polish.md) 다듬기(보류) | `src/`, `docs/VERIFICATION.md` |
| ⑥ 저장소·문서 규칙 | **[0020](0020-submission-repo-and-workflow.md)** 제출 저장소·PR 규칙 · [0022](0022-branch-records.md) 브랜치 기록 · [0031](0031-readme-structure.md) README 구성 · [0032](0032-unofficial-branding.md) 비공식 안내 | `docs/`, `.github/` |
| ⑦ 학사 챗봇 | [0035](0035-chatbot-plan.md) 계획 · [0036](0036-chatbot-db-and-admin.md) DB·관리 · [0037](0037-chatbot-pipeline.md) 파이프라인 · **[0046](0046-chatbot-architecture.md)** 통합 구조·온톨로지 · **[0047](0047-chatbot-roles-and-audit.md)** 권한·감사 · **[0049](0049-chatbot-personal-route.md)** 내 현황 질문·평가 세트 · [0050](0050-honest-status-and-verification.md) 학적 변경 감지 · [0051](0051-planner-rules-and-security.md) 권한 선검사·번들 경량화 | `src/chat.tsx`, `src/chat-local.ts`, `server/chatbot/` |

## 근거 표시

| 표시 | 뜻 |
|---|---|
| **측정** | 이 저장소의 시험·측정 결과(`npm test`, 오라클 비교 등). 다시 돌려 확인할 수 있다 |
| **공식 문서** | 라이브러리·플랫폼·표준 기관의 문서(Vercel, Supabase, HiGHS, OWASP, NIST 등) |
| **선행 연구·사례** | 논문, 공개 저장소의 실제 구현 |
| **사용자 결정** | 프로젝트 소유자가 대화에서 정하거나 승인한 것(날짜 표시) |
| **기록 없음** | 결정 당시 대안 비교를 남기지 않아 사후에 정리한 것. 근거가 약하다는 뜻으로 그대로 밝힌다 |

## 목록

| 번호 | 결정 | 상태 |
|---|---|---|
| [0001](0001-one-engine-many-data.md) | 대학마다 엔진을 만들지 않고, 엔진 하나 + 대학별 데이터 | 채택 |
| [0002](0002-requirement-ir.md) | 졸업요건을 규칙 5종의 데이터(IR)로 표현, 데이터가 없으면 '확인 필요' | 채택 |
| [0003](0003-ilp-recommendation.md) | 학기 추천은 정수계획(HiGHS), 탐욕은 대체용 | 채택 |
| [0004](0004-oracle-verification.md) | 기존 앱을 정답 기준(오라클)으로 삼아 차이 검증 | 채택 |
| [0005](0005-data-versioning.md) | 교육과정은 연도별 스냅숏, 요건은 연도 범위 | 채택 |
| [0006](0006-web-stack-and-hosting.md) | Vite + React + TypeScript, 라이브러리 최소화, Vercel 서울 리전 + 보안 헤더 | 채택 |
| [0007](0007-scope-smu-cheonan.md) | 범위를 상명대 천안캠퍼스로 줄여 먼저 완성 | 채택, 좁힘(→ 0023) |
| [0008](0008-smul-import.md) | 샘물 수강 기록 가져오기: 직접 로그인 → 서버 중계 로그인(학교 허가) | 채택 |
| [0009](0009-data-minimization.md) | 비밀번호 비저장, 허용 열만 반환, 로그에 개인정보 없음 | 채택 |
| [0010](0010-abuse-limits.md) | 서버 중계 로그인 남용 방어: 시도 횟수 제한 | 채택, 일부 대체됨(→ 0013) |
| [0011](0011-accounts-supabase.md) | 2단계 회원제·서버 저장은 Supabase(서울) | 일부 대체됨(→ 0029) |
| [0012](0012-everytime-hold.md) | 에브리타임 연동은 이용 허락 전까지 보류 | 보류 |
| [0013](0013-smul-failure-handling.md) | 샘물 연동 장애 대응: 실패 분류, 시스템 장애만 세는 단계적 차단기, IP 24시간 50회, 학번 점진적 대기 | 채택(값은 초기 후보) |
| [0014](0014-gpa-auto.md) | 평점평균 자동 계산: 4.5 만점 환산표를 데이터에 두고 성적으로 계산(직접 입력보다 우선) | 채택(학칙 확인 2026-12-06, 표시는 절사로 고침 → 0045) |
| [0015](0015-dashboard-layout.md) | 대시보드 화면 구성: 상태별 목록과 숫자 하나 | 일부 대체됨(→0043) |
| [0016](0016-smul-source-of-truth.md) | 학생 기록은 샘물 값을 정답으로, 미확인·카탈로그 대조 표시 제거, 졸업 기준은 매년 3월 1일 갱신, 교양 영역도 샘물 교양영역으로 | 채택 |
| [0017](0017-what-if-mode-category.md) | 다전공·이수구분 가정해 보기, 이수구분 정정 코드(2전선·1부선·MD 등) 대응, 마이크로전공 2개 대체 판정(천안 52개) | 제안, 이어받음(→ 0024) |
| [0018](0018-user-facing-copy.md) | 사용자 화면에는 결과와 이용 정보만, 개발 과정·근거는 문서에 | 채택, 일부 예외(→ 0035) |
| [0019](0019-stageshow-ui-elements.md) | stageshow 스킬에서 남은 학점 숫자 굴리기·스켈레톤만 가져옴, 홈 데모 애니메이션은 보류 | 제안 |
| [0020](0020-submission-repo-and-workflow.md) | 제출용 새 공개 저장소로 파트별 이식, main·dev 보호, PR·커밋 규칙 | 채택, 일부 대체됨(→ 0022) |
| [0021](0021-stack-review.md) | 기술 스택 재검토: 웹 + PWA, 이후 Capacitor 앱 포장, 계산은 기기 안, React + Vite, Vercel + Supabase(무료) | 채택 |
| [0022](0022-branch-records.md) | 브랜치마다 이슈로 무슨 기능·작업인지 기록하고, 병합해도 브랜치를 남긴다 | 채택 |
| [0023](0023-scope-cheonan-only.md) | 이 저장소는 천안캠퍼스 한정: 다른 대학 데이터·V2·첫 앱 이전 도구는 옮기지 않는다 | 채택 |
| [0024](0024-major-system.md) | 전공제도 재정의: 여러 전공제도 동시 판정(한 과목은 한 곳에만), 입학유형별 기준(편입·학사편입·외국인특별전형·이수 제외), 자기설계 입력 | 채택 |
| [0025](0025-smul-split-and-profile.md) | 샘물 가져오기 함수를 `api/` 밖 모듈로 나눔(Vercel 공식 안내), 샘물 학적 → 학생 정보·프로그램별 학생 기준, 학적의 마이크로전공은 이수 형태를 바꾸지 않음 | 채택 |
| [0026](0026-screens-major-plan.md) | 화면 이식: 이수 형태 대신 다전공·부전공 프로그램 목록, 전공제도 계획 화면(함께 고르기·프로그램별 결과·심화전공 예정·전공선택·자기설계 입력) | 채택 |
| [0027](0027-release-same-project.md) | 첫 배포: 첫 버전의 Vercel 프로젝트에 Git 연결만 바꿔 같은 주소로, 기기 저장값 옮기기, vite 8.3.6 | 채택 |
| [0028](0028-planner-instant-apply.md) | 학점 플래너: 바꾸면 바로 반영, 기본은 지금 전공제도, 후보 전공 비교는 그 학과 과목만, Pretendard | 채택 |
| [0029](0029-social-login.md) | 회원제는 구글·카카오 로그인, 로그인한 계정마다 저장(학번 연결은 2026-11-16 폐지) | 채택 |
| [0030](0030-pwa-app-wrap.md) | 홈 화면 설치(PWA)와 Capacitor 앱 포장, 앱은 운영 주소를 열고 로그인은 시스템 브라우저 + 앱 링크 | 채택 |
| [0031](0031-readme-structure.md) | README 구성: 첫머리·체험 계정·동작 그림·정확도 근거, 개발 안내는 아래로 | 채택 |
| [0032](0032-unofficial-branding.md) | 학교 로고 제거, 하단 비공식 안내, 학사모 아이콘 | 일부 대체됨(→0041, 아이콘) |
| [0033](0033-security-check-2026-11.md) | 보안 기본 5항목 점검: SQL 인젝션·무차별 대입·의존성은 이미 대비, 비밀번호 저장·파일 업로드는 해당 없음 | 채택 |
| [0034](0034-survey-feedback-fixes.md) | 사용조사 반영: 샘물 이수구분 코드표 48개, 교양필수는 샘물 영역 이름으로도 판정, 밀어서 담기·빼기와 학기 바꾸기, 설명 문구 정리 | 채택 |
| [0035](0035-chatbot-plan.md) | 학사 챗봇 계획: 규정 + 내 졸업현황, 즉답·되묻기·거절, 공지 링크, 학적 정보 공유 동의, 문서 수집·DB 후보 | 제안 |
| [0036](0036-chatbot-db-and-admin.md) | 학사 챗봇 DB·문서 관리: Supabase + pgvector, 관리자 3단계(RLS), 학번별 판, 미리보기 후 공개, GitHub Actions 처리 | 채택(관리자 단계는 → 0047) |
| [0037](0037-chatbot-pipeline.md) | 학사 챗봇 파이프라인 8단계(크롤링→파싱→청킹→태깅·예상 질문→임베딩·적재→검색→LLM 생성→사용자): 단계별 현황·레퍼런스·제안 | 일부 채택 |
| [0038](0038-ui-redesign-tailwind.md) | 화면 리디자인: Tailwind v4·lucide-react, 쿨톤 바탕 + 흰 카드 + 파스텔 상태 뱃지, 시작 화면 2단·체험 계정 바로 보기 | 채택 |
| [0039](0039-record-my-redesign.md) | 이수 현황 학년별 표, 마이페이지 프로필 + 묶은 목록, 아이콘 lucide 통일, preflight 안 켬 | 일부 대체됨(→0040) |
| [0040](0040-shadcn-preflight.md) | 화면 전체 Tailwind 전환: preflight 켜기, shadcn/ui(Radix) 도입, 옛 CSS 걷어내기 | 채택 |
| [0041](0041-app-icon-progress-ring.md) | 앱 아이콘: 진행 링 + 학사모, 글자 없음, 메뉴도 같은 아이콘, 생성 스크립트 tools/icons.py | 채택 |
| [0042](0042-campus-photo-brand-panel.md) | 캠퍼스 사진을 소개 판 바탕으로(남색 막 42~88%) | 채택 |
| [0043](0043-requirement-sort.md) | 요건 목록 정렬 선택: 영역별(기본) / 부족한 순, 기기에 저장 | 채택 |
| [0044](0044-unslop-polish.md) | AI 티 줄이기(unslop): 굵기·그림자·흐림·모서리·전환만 다듬기. 전후 차이가 거의 없어 병합하지 않음, 새 화면 규칙만 참고로 남김 | 보류 |
| [0045](0045-retake-recommendation.md) | 재수강 추천: 졸업 계획(1단계) 뒤 남은 자리로 푸는 2단계 정수계획, 재수강 규정(B+ 이하·최고 A)은 데이터로, 평점 표시는 절사 | 채택(결정 4·6은 → 0048) |
| [0046](0046-chatbot-architecture.md) | 학사 챗봇 통합 구조: Vercel BFF+Workers AI REST, 단일 DB 검색(BM25+pgvector+온톨로지 그래프 2표), 서버 경유 RLS·즉시 공개, 2중 환각 차단, 규정만 질문하기 | 채택 |
| [0047](0047-chatbot-roles-and-audit.md) | 학사 챗봇 권한: 관리자·담당자(파트)·운영자(만료일), 단일 판정 함수 `chatbot_can`, 운영자 공개는 담당자 확인, 트리거 감사 기록 | 채택 |
| [0048](0048-retake-manage.md) | 재수강 관리: 목표 성적 직접 고르기(숫자 하나), 바로 재수강·대체 과목 묶음 비교, 학점포기(평점·학점만), 오류 창 통일 | 채택(묶음 비교는 → 0052) |
| [0049](0049-chatbot-personal-route.md) | 학사 챗봇 내 현황 질문: 과목 질문은 브라우저 답변(나중 3안 교체), 개인 질문은 규정 선차단 건너뛰기, 요약 트리 펼치기, 종단 평가 세트 | 채택 |
| [0050](0050-honest-status-and-verification.md) | 상태 표시 4단계(수강 중과 미입력을 충족과 분리), 가상 미리보기 배너, 챗봇 학적 변경 감지, 검증 기준 문서 | 채택 |
| [0051](0051-planner-rules-and-security.md) | PR #193 점검: 추천·재수강 계산 기준 통일, 학교 규정 보강(재수강 F, e-러닝, 학사경고 등), 샘물·챗봇 보안과 속도 | 채택 |
| [0052](0052-early-graduation-and-ux-polish.md) | 조기졸업·학석사연계 진단과 목표 학기 계획, 재수강 추천 최대 3과목, 평점 표시 버림 통일 | 채택 |
| [0053](0053-account-save-cas.md) | 여러 기기 저장 충돌은 DB 함수 하나에서 시각을 비교해 막고, 충돌하면 학생이 고른다 | 채택 |
| [0054](0054-cheonan-guidebook-alignment.md) | 졸업 기준을 천안 학사안내 원문에 맞추고(2022학번 다전공, 편입·외국인 전공 학점 등) 교양 이수 면제를 반영한다 | 채택 |
| [0055](0055-transfer-year-micro-overlap.md) | 편입생은 같이 졸업하는 학번의 기준을 쓰고, 마이크로전공의 새 중복 인정 기준을 반영한다 | 채택 |
| [0056](0056-chatbot-no-student-info.md) | 챗봇 자료에서 특정 학생에게만 해당하는 공지와 학생 명단을 뺀다 | 채택 |
| [0057](0057-chatbot-answer-quality.md) | 챗봇이 목록은 다 쓰고, 답 형식을 강제하고, 조각 8개를 보고, 덜 되묻는다 | 채택 |
| [0058](0058-chatbot-course-term-ontology.md) | 챗봇 온톨로지에 과목·학기·공지 순서를 더하고 기존 관계 점수를 낮춘다 | 채택 |

> 0001~0019는 첫 버전 저장소(`grad-planner`, 비공개)에서 내린 결정을 그대로 옮긴 것이다. 본문 속 파일 경로는 이식하며 바뀔 수 있다.

## 새 결정을 남기는 순서

1. 레퍼런스부터 찾는다: 표준(OWASP·NIST 등), 공식 문서, 논문, 같은 문제를 푼 공개 저장소.
2. 우리 안과 다른 점을 표로 비교한다.
3. 채택·미채택과 이유를 적고 사용자 승인을 받는다.
4. 다음 번호로 이 폴더에 남기고 위 목록에 한 줄 더한다. 결정을 바꾸면 옛 문서의 상태를 '대체됨(→ 새 번호)'으로 고친다.
