# 0036. 학사 챗봇 DB와 문서 관리: Supabase + pgvector, 관리자 3단계, GitHub Actions 처리

- 상태: 채택 (2026-12-01, 사용자 결정). 관리자 단계·권한 판단 부분은 [0047](0047-chatbot-roles-and-audit.md)로 대체
- 관련: 이슈 #105(계획), #107(P12 DB·검색·평가), [0035](0035-chatbot-plan.md)

## 맥락

P11에서 문서 629개(약 172만 자, 1000자 청크로 약 2~3천 개)를 모았다. 0035는 "개발자가 아닌 담당자도 문서를 올리면 반영"을 정했지만, 누가·어떤 단위로·학번이 다른 판을 어떻게 다룰지는 정하지 않았다. 629개가 15개 폴더와 학과에 흩어져 있어 관리자가 문서 위치를 찾기 어렵다. DB 종류도 이 요구에 맞춰 골라야 한다.

## 결정: 문서 관리 (사용자 결정, 2026-12-01 인터뷰)

| 항목 | 결정 | 이유 |
|---|---|---|
| 목표 사용자 | 지금은 개발자 1명, 나중에 학교 비개발자 담당자가 클릭으로 올리고 지움 | 학교 이관 |
| 관리자 단계 | 전체 관리자(모두) / 단과대 운영자(소속 학과 문서, 학과 담당자 지정) / 학과 담당자(자기 학과만) | 학교 조직 단위와 같게 |
| 공통 문서 | 01~10 학교 공통, 13 교양, 12 SM-CDR은 전체 관리자만 | 학과가 바꿀 문서가 아님 |
| 권한 판단 | Supabase RLS | 아래 '권한 처리 방식' |
| 유형 | 지금 15개 폴더를 유형으로 쓰고, 교육과정·학과안내·학과공지는 학과별로도 나눔 | 629개 중 475개가 학과 문서 |
| 학번이 다른 판 | 문서마다 '적용 학번'. 올리면 시스템이 유형·학과·적용 학번·대신할 문서 후보를 미리 채우고 관리자는 확인만. 적용 학번이 겹치면 경고. 여러 학번이 섞인 PDF는 통째로 '전체'로 두고 본문 속 학번 문구로 검색. 교체된 옛 판은 보관 | 아래 '학번별 판 점검' |
| 수정 | 표시(제목·유형·학과·적용 학번·원문 링크)와 본문 글자 | 글자 인식 오타를 화면에서 고침 |
| 반영 | 읽은 글 미리보기 후 '공개' | 스캔 오타가 검색에 바로 들어가는 것을 막음 |
| 삭제 | 휴지통(되돌리기 가능), 비우기는 전체 관리자만 | 실수 삭제 복구 |
| 파일 형식 | PDF만. HWP는 한글에서 PDF로 저장해 올리도록 안내 | 서버에 HWP 변환 도구(hwp5html, AGPL)를 두지 않음. 자동 수집의 HWP 첨부는 지금처럼 수집 때만 변환 |
| 자동 수집 | 매주 + 관리 화면 버튼 | 학과 공지·학사일정 변화 반영, 큰 변화는 즉시 |
| 답 못 한 질문 | 챗봇이 답하지 못했거나(거절) 엉뚱하게 답한 질문을 목록으로 모으고, 담당자가 그 질문의 답을 직접 지정한다. 지정한 답은 다음 같은 질문부터 쓰인다 | 학교 지식을 개발 단계에서 하나하나 완벽하게 맞출 수 없다(사용자 결정, 2026-12-01). 운영 질문으로 담당자가 채운다. automation-portal의 '답 못 한 질문 목록'과 같은 방향 |
| 처리 위치 | GitHub Actions(수집·PDF 읽기·글자 인식) | 아래 '처리 위치' |

### 학번별 판 점검

처음 안은 "적용 학번 + 같은 제목이면 교체"였다. 점검에서 세 문제가 나왔다.

1. 제목이 해마다 바뀐다(`2026-2 학사안내` → `2027-1 학사안내`). 제목으로 맞추면 교체가 안 돼 옛 판이 남는다.
2. 적용 학번이 겹치면(`2023~`과 `2024~`) 두 판이 같이 검색돼 답이 엇갈린다.
3. 학사안내 책자처럼 PDF 하나에 학번 구간이 여러 개 섞인 문서는 P11에서도 손으로 나눴다. 관리자에게 맡기면 피로가 크다.

그래서 제목 대신 같은 유형·학과의 비슷한 문서를 후보로 보여 주고, 겹침은 경고하고, 섞인 PDF는 나누지 않는다. 관리자가 쪽 범위를 입력하는 방법도 있었지만 손이 더 가서 고르지 않았다.

### 권한 처리 방식

| 안 | 장점 | 단점 | 채택 |
|---|---|---|---|
| Spring 서버에서 판단 | Java·Spring 경험을 보여 줌 | 서버 1개 추가. Vercel 공식 런타임에 Java가 없음(Node.js·Bun·Python·Rust·Go·Ruby·Wasm·Edge·Container)[^vercel] | 아니오 |
| Supabase RLS | 이미 쓰는 Supabase. 공식 RBAC 가이드(역할 테이블 + Auth Hook으로 JWT에 역할 + 정책에서 `authorize()`)[^rbac] | 정책 SQL을 잘못 쓰면 새는 범위가 큼 → 역할별 시험 필요 | 예 (사용자 결정) |

### 처리 위치

스캔 PDF 글자 인식(Tesseract)과 수집 스크립트(Python)는 프로그램 설치가 필요해 Vercel·Supabase 함수에 그대로 올릴 수 없다.

| 안 | 장점 | 단점 | 채택 |
|---|---|---|---|
| GitHub Actions | 공개 레포는 표준 러너 무료[^gha-bill]. 기존 `etl/` 스크립트 그대로. 매주(`schedule`)·버튼(`workflow_dispatch` REST API[^gha-api]) 둘 다 기본 기능 | 반영에 몇 분. 공개 레포는 60일 활동이 없으면 `schedule`이 꺼짐(버튼은 됨)[^gha-sched]. 학교 이관 때 레포도 넘겨야 함 | 예 (사용자 결정) |
| 별도 Python 서버(Render·Fly 등) | 반영 빠름 | 서비스·비용 추가, 무료 서버는 잠듦 | 아니오 |

몇 분 걸리는 것은 '미리보기 후 공개'로 정해 문제가 되지 않는다(올림 → 읽는 중 → 미리보기).

## 결정: DB — Supabase Postgres + pgvector (사용자 승인, 2026-12-01)

조건: 문서 629개·청크 약 2~3천 개, 관리자 업로드, 3단계 권한(RLS), 미리보기·휴지통·보관 상태, 한국어 키워드 + 벡터 섞은 검색, 개발 예산 $10.

| 안 | 무료 한도 | 한국어 키워드·하이브리드 | 권한 | 판단 |
|---|---|---|---|---|
| **Supabase Postgres + pgvector** | DB 500 MB, 파일 1 GB, 7일 쓰지 않으면 일시정지[^sb-price] | 하이브리드 가이드(RRF)[^sb-hybrid] 있음. 기본 전문 검색에 Korean 사전 없음[^pg-dict] → PGroonga[^pgroonga]·`pg_trgm`·BM25 비교, 글자 2개 단위 BM25가 나음(아래 비교) | RLS 그대로[^rbac] | **추천** |
| Neon(Postgres + pgvector) | 1 GB, 5분 유휴 시 0으로 축소[^neon] | Postgres라 방법은 같음(Neon 문서로 확인 안 함) | Postgres RLS 가능하나 로그인은 Supabase에 있어 둘을 이어야 함 | 서비스만 하나 늘어남 |
| Qdrant Cloud | 1 GB RAM·4 GB 디스크, 1주 미사용 정지·4주 뒤 삭제[^qdrant] | sparse+dense RRF 지원[^qdrant-hy] | 행 권한 기능 확인 못 함 → 권한은 별도 계층 | 서비스 추가 + 권한 이중 관리 |
| Pinecone Starter | 2 GB, us-east-1만[^pinecone] | 희소 모델이 영어용(`pinecone-sparse-english-v0`) | 확인 못 함 | 한국어 키워드 약함 |
| Upstash Vector | 1 GB, 하루 1만 회[^upstash] | 하이브리드 지원, 한국어 토크나이저 확인 못 함 | 확인 못 함 | 서비스 추가 |
| Turso(libSQL) | 5 GB[^turso] | 벡터 있음, 전문 검색 확인 못 함 | 확인 못 함 | 서비스 추가 |
| 저장소 안 파일(JSON·SQLite) | — | 직접 구현 | 없음 | 관리자 업로드가 배포를 거쳐야 해 탈락 |

추천 이유

1. 권한을 RLS로 정했으므로, 문서·청크·권한·상태가 한 DB에 있어야 정책 하나로 모두 막힌다. 다른 벡터 DB는 행 권한을 문서에서 찾지 못해 권한을 두 곳에서 맞춰야 한다.
2. 규모가 작다. 384차원 벡터 3천 개는 약 4.6 MB로 500 MB 한도에 여유가 있다(계산값). pgvector는 인덱스 없이 정확 검색(재현율 100%)을 하고[^pgvector], 인덱스는 HNSW를 권장한다[^sb-index]. 몇 행부터 인덱스가 필요한지는 공식 기준이 없어 측정 때 같이 잰다.
3. 서비스·계정이 늘지 않는다. 학교 이관 때 넘길 것이 Vercel·Supabase·GitHub 세 곳으로 그대로다.

위험과 대응

- 한국어 키워드 검색: PGroonga 문서는 "Japanese, Chinese, etc."만 적어 Korean 동작은 확인 불가였다 → 아래 '한국어 단어 검색 비교'에서 10가지를 재어 글자 2개 단위 BM25를 제안.
- 무료 플랜 7일 일시정지: 매주 수집이 DB에 쓰므로 활동이 생긴다(추정, 운영에서 확인).

### 한국어 단어 검색 비교 (2026-12-01, 제안: 글자 2개 단위 BM25, 승인 대기)

자세한 조건·방법별 비교 이유·원인·참고문헌은 [보고서](../reports/keyword-search-benchmark.md). 1차 시험(아래)이 작아서, 문서 629개 전체·질문 108개(독립 검토 반영 v2)로 10가지를 다시 쟀다(사용자 결정: 레퍼런스의 여러 방법을 모두 비교해 맞는 것을 고른다). 리랭커는 후보 안에서만 순서를 바꾸므로 주 지표는 R@20·R@50이다.

| 방법 | R@20 | R@50 | MRR@10 | 질문당 | 판정 |
|---|---|---|---|---|---|
| 글자 2개 단위 BM25 (분석기 없음) | **0.944** | **0.972** | **0.726** | 15ms | **채택 제안** |
| Kiwi 형태소 + BM25 | **0.944** | 0.954 | 0.703 | 9ms | 보류 (구분 안 됨, 모델 104MB) |
| `pg_trgm` `word_similarity` | 0.880 | 0.935 | 0.628 | 319ms | 기각 |
| Kiwi + Postgres `ts_rank_cd` | 0.796 | 0.898 | 0.432 | 28ms | 기각 |
| PGroonga OR / AND | 0.778 / 0.037 | 0.861 / 0.037 | 0.390 / 0.037 | 3ms / 1ms | 기각 |

- 순위를 가른 것은 자르는 방식보다 점수(BM25의 드문 단어 가중치)다. 조사·어미는 글자 2개 조각으로 흡수돼 형태소 분석의 이득이 없었다.
- 모든 방법이 놓친 질문은 다른 단어로 바꿔 말한 질문(그만두다↔자퇴, 와이파이↔무선인터넷)이다 → doc2query(사용자 제안): 학교 공통 02~10 204청크에 예상 질문 10개씩 붙이자 R@20 0.944→0.963, R@50 0.972→0.991. 다만 질문을 안 붙인 문서 쪽 질문이 0.960→0.940으로 밀린다(보고서 9장). 지금은 여기서 멈추고(사용자 결정), 남은 빈틈은 운영 중 담당자 답변 지정으로 채운다.
- 한계: 질문을 AI가 문서를 보고 썼다. 누출 18문항·모호 3문항 고쳐 쓰기와 빠진 주제 보강이 남았고, 실제 학생 질문으로 다시 재야 한다.

#### 1차 시험 (질문 14개·문서 57개, 운영 Supabase)

운영 Supabase(Postgres)에 확장 `pgroonga` 3.2.5·`pg_trgm` 1.6이 있고 둘 다 켜져 있지 않았다. 시험용 스키마에 넣어 재고, 끝난 뒤 스키마와 확장을 모두 지웠다.

- 문서: 학교 공통 02~09 폴더 57개(학과별 포트폴리오 제외), 1000자 청크 141개, 약 11만 자
- 질문 14개: 학생 말투(조사 포함, 예: "장학금 받고 휴학하면", "학사경고 받으면")와 정답 문서. 정답은 제목으로 골랐다
- 순위는 문서 단위(청크 중 가장 높은 점수)

| 방법 | 1위 적중 | 5위 안 적중 | MRR@10 | 못 찾은 질문 |
|---|---|---|---|---|
| PGroonga, 단어 모두 포함(AND) | 7/14 | 7/14 | 0.500 | 7개(조사 붙은 말, 본문에 없는 말이 섞이면 0건) |
| PGroonga, 단어 하나라도(OR) | 3/14 | 12/14 | 0.437 | 순위가 약함(점수가 단어 개수 위주) |
| **`pg_trgm` `word_similarity`** | **10/14** | **13/14** | **0.804** | "복수전공 신청" 6위 |

해석

- PGroonga 기본 토크나이저는 질문을 그대로 맞추므로 "휴학하면"처럼 조사·어미가 붙은 말을 못 찾는다. 형태소 분석을 붙이면 나아질 수 있으나 Supabase에서 한국어 형태소 플러그인을 쓸 수 있는지는 확인 불가.
- `pg_trgm`은 글자 3개 단위 비슷함이라 조사가 붙어도 겹치는 부분으로 찾는다. Supabase DB에서 한글 글자를 단어로 인식해 동작함을 확인했다.
- 한계: 질문 14개·문서 57개로 작다. 정답 세트(#107)가 생기면 전체 629개로 다시 재고, 벡터 검색과 섞은 결과(RRF)로 최종 판단한다. 이번 시험은 인덱스 없이 전체를 훑었다. 청크 3천 개에서 속도는 재지 않았다.

## 남은 결정

- 임베딩·리랭커 모델, 질문 임베딩을 어디서 계산할지
- 질문·정답 세트, Recall@k·MRR, 즉답·되묻기 기준값
- LLM 모델(OpenRouter 비교)

[^autorag]: https://autorag-docs.nomadamas.org/legacy/nodes/retrieval/bm25.html
[^autorag-bench]: https://github.com/Marker-Inc-Korea/AutoRAG-example-korean-embedding-benchmark
[^allganize]: https://huggingface.co/datasets/allganize/RAG-Evaluation-Dataset-KO
[^hanyang]: https://huggingface.co/spaces/restvatikan/hanyang-chatbot/blob/main/server.py
[^anthropic-cr]: https://www.anthropic.com/news/contextual-retrieval
[^sbert]: https://www.sbert.net/examples/sentence_transformer/applications/retrieve_rerank/README.html
[^vercel]: https://vercel.com/docs/functions/runtimes
[^rbac]: https://supabase.com/docs/guides/database/postgres/custom-claims-and-role-based-access-control-rbac
[^gha-bill]: https://docs.github.com/en/billing/concepts/product-billing/github-actions
[^gha-api]: https://docs.github.com/en/rest/actions/workflows
[^gha-sched]: https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows
[^sb-price]: https://supabase.com/pricing
[^sb-hybrid]: https://supabase.com/docs/guides/ai/hybrid-search
[^pg-dict]: https://www.postgresql.org/docs/current/textsearch-dictionaries.html
[^pgroonga]: https://supabase.com/docs/guides/database/extensions/pgroonga
[^neon]: https://neon.com/pricing
[^qdrant]: https://qdrant.tech/pricing/ , https://qdrant.tech/documentation/cloud/create-cluster/
[^qdrant-hy]: https://qdrant.tech/documentation/concepts/hybrid-queries/
[^pinecone]: https://www.pinecone.io/pricing/
[^upstash]: https://upstash.com/pricing/vector , https://upstash.com/docs/vector/features/hybridindexes
[^turso]: https://turso.tech/pricing , https://docs.turso.tech/features/ai-and-embeddings
[^pgvector]: https://github.com/pgvector/pgvector
[^sb-index]: https://supabase.com/docs/guides/ai/vector-indexes
