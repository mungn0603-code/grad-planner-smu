# 0046. 학사 챗봇 통합 구조: 점진적 서버 경계 · 단일 DB 검색 · 온톨로지 그래프 · 2중 환각 차단

- 상태: 채택 (2026-12-07, 사용자 결정). 결정 3의 3단계 역할·JWT 클레임 부분은 [0047](0047-chatbot-roles-and-audit.md)로 대체
- 관련: 이슈 `#105`(계획), `#107`(P12 DB·검색·평가), `#108`(P13 답변·화면), [0009](0009-data-minimization.md), [0018](0018-user-facing-copy.md), [0029](0029-social-login.md), [0035](0035-chatbot-plan.md), [0036](0036-chatbot-db-and-admin.md), [0037](0037-chatbot-pipeline.md)

## 맥락

[0035](0035-chatbot-plan.md)~[0037](0037-chatbot-pipeline.md)에서 학사 챗봇의 기본 재료(문서 629개, Supabase + `pgvector`, Cloudflare `bge-m3` + 글자 2개 BM25, `pypdf + Tesseract` 유지, 관리자 3단계 권한, OpenRouter 무료 모델 선검증)를 정했다.
실제 구현에 앞서 비어 있던 **구조 경계·검색 실행 위치·관리자 처리·리랭커 없는 거절 기준·동의 팝업 분기·연도/부서 관계 표현(온톨로지 그래프)** 6가지를 장단점 비교 뒤 확정한다. 이전 ADR에서 정한 내용은 반복하지 않고 링크로 갈음한다.

## 결정 한눈에 (사용자 결정, 2026-12-07)

| # | 주제 | 결정 | 핵심 이유 |
|---|---|---|---|
| 1 | 챗봇 서버 위치 | **기존 Vercel 서버에 추가 + Cloudflare는 임베딩만 호출** (표준 웹 문법으로 작성해 추후 Cloudflare Workers 무수정 이전 가능) | 350명+ 운영 앱 무중단, 보안·로그인 재사용, 학교 도입 시 코드 수정 없이 이전 |
| 2 | 검색 실행 위치 | **Supabase DB 함수 1개에서 한 번에 계산** (학번·학과 거르기 → 2글자 BM25 + 벡터 → RRF) | DB 통신 1회로 응답 단축, 문서 공개·삭제 즉시 반영, 학번 겹침 경고 네이티브 처리 |
| 3 | 관리자 권한·문서 공개 | **서버 경유 + 사용자 로그인 토큰 전달로 DB 권한(RLS) 직접 검사** / **OCR만 GitHub Actions, '공개' 시 임베딩은 서버 즉시 처리(2~3초)** | 기존 보안 규칙(`connect-src 'self'`) 유지, 오타 수정 전 헛임베딩 방지·공개 대기 제거 |
| 4 | 리랭커 없는 3단계 판정 | **2중 검사** (① 지정 답·벡터 유사도 기준선으로 선차단 ② AI 답변의 출처 번호를 서버가 재검증 + 원문 링크 직접 부착) | 순위 점수(RRF)만으로 못 막는 범위 밖 질문·무료 AI 한도 소모·출처 지어내기(환각) 원천 차단 |
| 5 | 동의 팝업 비동의 처리 | **"규정만 질문하기" 허용** (내 졸업현황은 안 보내고 학교 규정만 질문) | 개인정보 제공이 부담스러운 학생 이탈 방지, 개인정보 보호법상 거부 불이익 최소화 원칙 부합 |
| 6 | 연도·부서 관계 모델 | **HydraDB의 온톨로지·시간축 그래프 개념만 Supabase(Postgres) 표 2개로 경량 이식** | 추가 비용 \$0·AGPL-3.0 회피·기존 RLS와 단일 DB 동기화하면서 개정 이력·단과대/학과·규정 간 참조 추적 |

## 결정별 근거와 검토한 대안

### 1. 챗봇 서버 위치: Vercel 유지 + 표준 웹 포트/어댑터
- **근거:** [vercel.json](../../vercel.json)(서울 리전 `icn1`, `CSP connect-src 'self'`), [server/account.ts](../../server/account.ts)(기존 서버 경유 패턴), Cloudflare Workers AI 공식 문서[^cf-ai](무료 10,000 Neurons/일, `@cf/baai/bge-m3` 1M 토큰당 ~1,075 Neurons).
- **구조:** 챗봇 핵심 모듈(`server/chatbot/`)은 Node 전용 API 없이 표준 `Request`/`Response`/`fetch`만 쓰고, 임베딩·LLM·DB를 얇은 인터페이스로 나눈다. 학교 도입(0037 결정 8, 월 약 \$51) 시 어댑터만 바꿔 Cloudflare Workers로 옮긴다.

| 안 | 장점 | 단점 | 판정 |
|---|---|---|---|
| **Vercel 유지 + Workers AI REST 호출** | 운영 앱 무중단, 단일 도메인·로그인 재사용, 추후 Workers 무수정 이전 | 임베딩 통신 왕복 1회 추가(연결 후 실측) | **채택** |
| 챗봇 API만 Cloudflare Worker 분리 | 임베딩 통신 1회 절감 | 배포·비밀키·CORS 이중 관리, 로컬 개발 복잡 | 기각 |
| 앱 전체 Cloudflare 선이전 | 최종 인프라와 즉시 일치 | 샘물·회원제 이전 리스크가 챗봇 착수를 지연 | 보류(학교 도입 시) |

### 2. 검색 실행 위치: Supabase 단일 DB 함수(`match_chatbot_chunks`)
- **근거:** [키워드 검색 보고서](../reports/keyword-search-benchmark.md)(2글자 BM25 채택), Supabase 하이브리드 검색 공식 문서[^supa-hybrid], Postgres `int4range` 공식 문서[^pg-range].
- **구조:**
  - 문서 적용 학번은 Postgres `int4range`(`'전체'`=`'(,)'`, `'2026'`=`'[2026,2026]'`, `'2023~'`=`'[2023,)'`)로 저장해 검색 거르기(`@>`)와 업로드 시 학번 겹침 경고(`&&`)를 한 줄로 처리한다.
  - 조각 표의 2글자 BM25는 정규화 역색인 표(`chatbot_chunk_terms (term, chunk_id, tf)` B-Tree PK)로 두고, DB 함수(`match_chatbot_chunks`)를 `LANGUAGE plpgsql` + `set plan_cache_mode = force_custom_plan`으로 작성해 메타데이터 거르기·실시간 `BM25Okapi`·`pgvector` 코사인 유사도·온톨로지 그래프·RRF(`k=60`)를 한 번에 끝낸다. *(M1 실측: 초안 `jsonb` + `LANGUAGE sql`은 Generic Plan 함정으로 쿼리당 `6.5~14.3초`가 걸렸으나, 역색인 + Custom Plan 강제로 `p50 62.0ms`·230배 단축, 총 DB 용량 60.54MB = 무료 500MB의 12.1%.)*
  - 질문에 다른 학과 이름이 직접 나오면(`rules.json`의 학과 목록 대조) 내 학과 제한을 해당 학과로 풀어 준다.

| 안 | 장점 | 단점 | 판정 |
|---|---|---|---|
| **Supabase 단일 DB 함수** | 왕복 1회, 문서 수정 즉시 반영, 별도 IDF 동기화 불필요 | 초기 SQL 함수 작성 필요 | **채택** |
| 서버(Vercel) 메모리에서 BM25 계산 | TypeScript 작성 익숙 | 콜드 스타트마다 2,108청크 전송, 캐시 어긋남 위험 | 기각 |

### 3. 관리자 권한(RLS) 및 PDF 공개 처리 분리
- **근거:** Supabase Custom Access Token Auth Hook 공식 RBAC 문서[^supa-rbac], [vercel.json](../../vercel.json) CSP 규칙, [0036](0036-chatbot-db-and-admin.md).
- **구조:**
  - 브라우저 → `/api/admin/chatbot` → Supabase로 **사용자의 로그인 토큰(JWT) + `SUPABASE_ANON_KEY`** 를 그대로 전달해, 브라우저에서 DB를 숨기면서도 DB가 3단계 RLS(`super_admin` / `college_admin` / `dept_admin`)를 강제하게 한다. 쓰기 작업은 `admin_roles` 표를 1회 재조회해 권한 회수 직후 공백을 막는다.
  - **처리 분리:** 무거운 PDF 글자 읽기(Tesseract OCR)만 GitHub Actions(`processing → preview`)에서 돌리고, 관리자가 미리보기에서 오타를 고친 뒤 **'공개'** 를 누를 때의 청킹·2글자·임베딩은 문서 1건 분량이므로 서버에서 바로 처리(2~3초)한다. 아주 큰 PDF만 예외로 Actions로 넘긴다.

| 안 | 장점 | 단점 | 판정 |
|---|---|---|---|
| **서버 경유 RLS 전달 + OCR만 Actions / 공개는 즉시 처리** | 기존 CSP 유지, RLS 100% 강제, 오타 수정 후 2~3초 즉시 공개 | 초대형 PDF 예외 분기 1개 필요 | **채택** |
| 읽기·공개·임베딩 모두 Actions 처리 | 서버 코드 단순, 크기 제한 없음 | 오타 1글자 고쳐도 매번 2~4분 대기 | 기각 |
| 관리자 화면만 브라우저가 Supabase 직접 호출 | 중계 코드 감소 | 보안 규칙(`connect-src 'self'`)에 예외 구멍 발생 | 기각 |

### 4. 리랭커 없는 3단계 판정(즉답·되묻기·거절)과 환각·보안 방어
- **근거:** OWASP Top 10 for LLM Applications 2025(LLM01 프롬프트 주입·LLM06 과도한 권한)[^owasp-llm], [0009](0009-data-minimization.md)(데이터 최소화), [0035](0035-chatbot-plan.md)·[0037](0037-chatbot-pipeline.md).
- **구조:**
  0. **지정 답 우선:** 담당자가 승인한 답(`curated_answers`)과 유사도가 기준선 이상이면 LLM 호출 없이 즉시 반환.
  1. **유사도 1차 거르기:** RRF는 순위 기반이라 범위 밖 질문에도 값이 비슷하므로, **`bge-m3` 절대 코사인 유사도**가 `T_refuse` 미만이면 LLM을 부르지 않고 즉시 거절(무료 한도 절약). 애매한 구간(`T_refuse ~ T_answer`)이거나 1·2위 주제가 겹치면 후보 3개 버튼 + "해당 없음"으로 되묻기.
  2. **AI 출처 서버 2차 검증:** LLM에는 도구 호출 권한을 주지 않고, 문서 조각·학생 요약·질문을 XML 태그로 분리해 전달한다. LLM은 JSON(`answer`, `citations: ["C1", ...]`)으로만 답하고, **서버가 실제 넘긴 조각 번호인지 확인한 뒤 DB의 원문 URL을 직접 붙인다.** 출처가 비었거나 지어냈으면 강제 거절로 바꾼다.
  3. **개인정보·한도 방어:** 내 졸업현황은 학번·이름·과목 목록을 뺀 **익명 요약(입학년도·학과·전공제도·영역별 이수학점·평점)** 만 보내고 로그·DB에 절대 저장하지 않는다. OpenRouter `:free` 모델은 2~3개 자동 예비 전환 + IP/사용자별 횟수 제한을 둔다.

| 안 | 장점 | 단점 | 판정 |
|---|---|---|---|
| **2중 검사 (유사도 선차단 + 출처 서버 검증)** | 무료 한도 절약, 가짜 규정·가짜 링크 원천 차단 | 기준선(`T_refuse`·`T_answer`) 1회 실측 필요 | **채택** |
| 판정을 AI(LLM)에게만 맡김 | 구현 최단 | 범위 밖 질문마다 무료 한도 소모, 환각 위험 | 기각 |

### 5. 동의 팝업 비동의 시 "규정만 질문하기" 허용
- **근거:** 개인정보 보호법 제28조의8(국외 이전 고지, [0037](0037-chatbot-pipeline.md)), 사용자 결정(2026-12-07).
- **구조:** 첫 진입 팝업에 국외 이전 고지 항목을 짧게 안내하고 **"내 졸업현황 포함해 시작"** / **"규정만 질문하기(내 현황 미전송)"** 두 선택지를 제공한다(마이페이지에서 언제든 변경).

| 안 | 장점 | 단점 | 판정 |
|---|---|---|---|
| **"규정만 질문하기" 허용** | 개인정보 부담 학생도 규정 챗봇 이용 가능, 법적 거부권 원칙 부합 | 비동의 상태에서 개인화 질문 시 안내 1줄 필요 | **채택** |
| 비동의 시 챗봇 전체 차단 | 분기 단순 | 규정만 궁금한 학생까지 이탈 | 기각 |

### 6. 연도·부서 온톨로지 그래프: HydraDB 개념만 Supabase에 경량 이식
- **맥락:** 임베딩·키워드만으로는 연도별 개정 이력(*"2023학번인데 2026년 바뀐 규정이 적용돼?"*), 단과대·학과 계층, 규정 간 교차 참조(*"학사경고 + 장학금 + 휴학 제한"*)에 한계가 있다.
- **근거:** HydraDB 공식 사이트·저장소[^hydradb](Rust·S3 분산 그래프 DB, **AGPL-3.0**, Managed Cloud 최소 월 \$25 / 무료 티어 없음, 셀프호스팅 시 Docker + S3 상시 서버 필요), [0036](0036-chatbot-db-and-admin.md)·[0037](0037-chatbot-pipeline.md)(AGPL 기각·단일 DB RLS 원칙).
- **구조:** 새 그래프 DB를 늘리지 않고 Supabase 안에 **개념 표(`chatbot_graph_nodes`) · 관계 표(`chatbot_graph_edges`)** 2개를 추가한다.
  - **노드 5종:** `단과대`, `학과`, `학번구간`, `학사제도(재수강·휴학·다전공·장학 등)`, `문서`
  - **엣지 4종(시간축 포함):** `소속(학과→단과대)`, `적용(문서→학과/학번구간)`, `개정·대체(신판→구판, 적용 시점)`, `참조(규정A→규정B)`
  - **검색 결합:** 질문 → 온톨로지 그래프 1~2홉 탐색(Postgres 재귀 쿼리, 629문서 기준 1~3ms 추정)으로 연결된 문서 후보를 뽑아 기존 `bge-m3 + BM25` RRF에 결합한다.

| 안 | 장점 | 단점 | 판정 |
|---|---|---|---|
| **HydraDB 개념만 Supabase 표 2개로 경량 이식** | 비용 \$0, AGPL 회피, 기존 3단계 RLS·휴지통과 단일 DB 100% 동기화, 629문서 규모에 적합 | OpenCypher 대신 SQL 작성, 초기 문서 간 관계 추출 1회 필요 | **채택** |
| HydraDB 직접 도입 | OpenCypher·시간축 버전 그래프·생태계(`selfgraph`) 직접 사용 | 월 \$25+ 또는 별도 서버·S3 비용, **AGPL-3.0** 충돌, Supabase와 이중 동기화 | 기각 |
| 1차 출시 후 2차로 보류 | 1차 출시 최단 | 1차에서 개정 이력·규정 간 교차 참조 질문 약함 | 기각(1차부터 포함) |

## 전체 흐름 요약

```mermaid
flowchart LR
    U["학생 브라우저 (익명 졸업요약)"] --> API["/api/chat (Vercel)"]
    API --> CF["Cloudflare Workers AI (bge-m3)"]
    API --> DB["Supabase (온톨로지 그래프 + BM25 + pgvector 단일 RPC)"]
    API --> OR["OpenRouter (:free 예비 전환)"]
    ADM["관리자 3단계 화면"] --> AAPI["/api/admin/chatbot (JWT RLS 전달)"]
    AAPI --> GHA["GitHub Actions (PDF OCR · 주간 수집)"]
    AAPI --> DB
```

## 구현 4단계 (이슈·PR 분할)

1. **M1 — DB·권한·온톨로지·검색 실측 (`#107`):** 청킹 후보 3안 비교(0037 결정 2) → 테이블(문서·조각·지정답·로그·권한·그래프 2종) + Auth Hook·3단계 RLS + 단일 검색 RPC → 629문서·관계 적재 → 실 DB `R@5 ≥ 0.95`·응답 시간·거절/되묻기 기준선(`T_refuse`·`T_answer`) 실측. *(참고: [파서 보고서](../reports/parser-benchmark.md)에서 Workers AI `bge-m3` R@5가 `0.944`였던 것은 `d2q` 제외와 영문 제목 치환 탓이므로 실 적재 기준 재측정으로 확정한다.)*
2. **M2 — 챗봇 서버·AI 검증 (`#108`):** `server/chatbot/`(표준 웹 포트/어댑터, 2중 검사, 출처 검증, 쿼터) + `/api/chat.ts` + OpenRouter `:free` 모델 비교 및 단위 테스트.
3. **M3 — 학생 채팅 화면 (`#108`):** `#/chat`, 국외 이전 동의 팝업("규정만 질문하기" 포함), 익명 졸업요약 생성, 3단계 응답 카드(공지 링크·되묻기 버튼·👍/👎).
4. **M4 — 관리자 화면·Actions 자동화:** `/api/admin/chatbot.ts`, `#/admin`(문서·미리보기/학번 겹침 경고·미해결 질문 지정 답·권한 4탭), GitHub Actions(`upload OCR`, `주간 SHA-256 증분 수집`).

## 결과·한계 (M1 실측 반영, 2026-12-07)

자세한 수치·트러블슈팅·재현 스크립트는 [M1 실측 보고서](../reports/m1-chatbot-search-benchmark.md).

- **청킹 4안 비교(측정):** 현행 1000자 + 제목 접두 + `d2q`(204청크)가 **`R@5 0.982`**(2,108청크)로 채택. 조문 경계·계층 접두는 `R@5 0.954` 무개선·표 문서 하락(`0.867→0.800`)·청크 2배 증가(4,050개)로 기각.
- **실 DB 통합 검증(측정, Postgres 17 + `pgvector`):** 3단계 RLS·지정답·로그 격리·소프트 가점 10개 단언 ALL PASS, 629문서·2,108청크·435,140역색인·온톨로지 882노드(개념 노드 벡터 포함)/3,938엣지(규칙 2,248 + 자동 의미 연결 1,690) 적재 `28.0초`, 총 DB 용량 **`61.52MB`**(무료 500MB의 12.3%).
- **검색 정확도·지연시간(측정 — C안 키워드 0줄 모델 주도 온톨로지):** 서버 코드의 수동 키워드 사전 23개를 완전 제거하고 DB 개념 노드 벡터 자동 매칭으로 전환. 기본 108문항 **`R@1 0.778(+0.9%p)` / `R@5 0.982` / `R@20 1.000`(누락 0)**, 관계·연도·부서 10문항 **`R@1 0.700(+10%p)` / `R@5 1.000` / `MRR 0.833`**. 합산 검색 지연 **`p50 ≈ 0.30초` (`p95 ≈ 0.48초`)**.
- **LLM 제공자 전환(사용자 결정):** OpenRouter 미사용 구간에 맞춰 **Gemini 하위 모델(`gemini-2.5-flash-lite`)** 을 1차 기본 제공자로 연결(실시간 답변 + 문서 인덱싱 1회 추출 `extract_ontology_llm.py`), OpenRouter는 환경변수 교체로 유지.
- **AI 주제 추출 실패 보완(측정, 2026-12-29):** 자동 수집이 매주 문서 전체를 분당 약 40건씩 물어 절반가량이 거절됐다(12-28: 670개 중 379개 실패, 성공은 분당 약 18건). 뽑은 결과가 새 컴퓨터로 이어지지 않아 매주 처음부터 다시 했다. 결과를 문서 노드 `meta.llm`에 저장해 바뀐 문서만 묻고, 4초 간격으로 부르며, 거절되면 기다렸다 다시 묻는다. 3개가 잇달아 실패하면 멈추고 다음 실행에서 이어서 한다.
- **피어 리뷰 보완(Claude Code 합동 점검):** 피드백 서명·쿼터, 출처 검증 우회 차단, 관리자 본인 역할 RPC, 지정 답 학과 격리, 로그 단과대·학과 RLS 격리, 학번 자동 마스킹, 원자적 공개 트랜잭션 RPC, AI 장애 시 상위 3개 규정 링크 대체 안전망까지 반영 완료.
- **임계값(측정):** 정상 108문항 최소 `0.5232` vs 범위 밖 30문항 중앙값 `0.4779` → **`T_refuse = 0.52`** 확정(정상 오거절 0건, OOD 63.3% 무비용 차단). 모호 질문 8/10이 `gap_cos < 0.015`에 몰려 되묻기 조건으로 채택.
- **남은 확인 사항:** OpenRouter `:free` 모델별 실제 한국어 Faithfulness·종단 응답 시간 비교(실 운영 키 연결 후), 국외 이전 동의 문구의 학교 개인정보 담당 확인(0037 동일).

[^cf-ai]: https://developers.cloudflare.com/workers-ai/platform/pricing/ , https://developers.cloudflare.com/workers-ai/models/bge-m3/ (2026-12-07 확인)
[^supa-hybrid]: https://supabase.com/docs/guides/ai/hybrid-search
[^pg-range]: https://www.postgresql.org/docs/current/rangetypes.html
[^supa-rbac]: https://supabase.com/docs/guides/database/postgres/custom-claims-and-role-based-access-control-rbac (2026-12-07 확인)
[^owasp-llm]: https://genai.owasp.org/llm-top-10/ (OWASP Top 10 for LLM Applications 2025, 2026-12-07 확인)
[^hydradb]: https://hydradb.com/ , https://github.com/hydra-db/hydradb (AGPL-3.0, Managed Cloud Ship $25/mo~, 2026-12-07 확인)
