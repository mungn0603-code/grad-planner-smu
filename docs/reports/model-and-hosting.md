# 임베딩·리랭커 조합과 운영 위치 결정 (P12, 2026-12-01)

- 관련: 이슈 #107, [ADR 0037](../decisions/0037-chatbot-pipeline.md), [단어 검색 비교](keyword-search-benchmark.md)
- 결과 원본: `etl/smu-cheonan/bench/model-bench-result.json`(sha256 앞 12자 `fd8fb588db25`), 노트북 `etl/smu-cheonan/bench/model_bench.ipynb`

## 1. 요약

| 항목 | 결정 | 한 줄 이유 |
|---|---|---|
| 성능 기준 | 후보 5개 안 정답(R@5)[^recall] 0.95 이상, 후보 20개 안 거의 1.0, 엉뚱한 즉답 0에 가깝게, 응답 3초 안 | LLM은 상위 몇 개만 읽으므로 "넘긴 후보 안에 정답이 있나"가 핵심이다 |
| 질문 임베딩[^embedding] | **bge-m3 + 글자 2개 BM25(키워드) 합치기(RRF)**[^rrf] | R@5 0.972로 기준 통과, Cloudflare에서 무료로 돌릴 수 있다 |
| 운영 위치 | **Cloudflare(화면·서버 함수·임베딩·벡터 검색) + Supabase Pro(DB·로그인·권한)** | 학교 도입 때 월 약 $51(약 7만 원)로 가장 싸다 |
| 리랭커[^reranker] | 지금은 쓰지 않음. bge-reranker-v2-m3는 다음 단계 | 가장 정확하지만 GPU 서버가 필요해 월 수십만 원이 든다 |
| mMiniLM 리랭커 | 기각 | 어느 조합에서나 순위를 오히려 낮췄다 |

## 2. 왜 이렇게 골랐나 (쉬운 설명)

챗봇은 질문을 받으면 ① 관련 있는 문서 조각을 찾고 ② 그중 몇 개를 LLM에게 읽혀 답을 쓰게 한다. 이 보고서는 ①을 무엇으로 할지다.

- **찾기 방법 두 가지를 섞는다.** 단어가 같은 조각을 찾는 키워드 검색(BM25)과, 뜻이 비슷한 조각을 찾는 벡터 검색(임베딩)이다. "학교 그만두기"처럼 단어가 다르면 벡터가, "학점포기"처럼 정확한 용어면 키워드가 잘 찾는다. 두 순위를 합치면(RRF) 서로의 빈틈을 메운다.
- **가장 좋은 모델보다 "기준을 넘는 가장 싼 것".** snowflake-arctic-ko가 1위 적중은 더 높지만, 이 모델을 돌릴 무료·저가 서버를 찾지 못했다. bge-m3는 키워드와 합치면 LLM이 읽을 상위 5개 안에 정답이 들어오는 비율이 snowflake와 같고(0.972), Cloudflare가 무료 한도 안에서 바로 돌려 준다.
- **리랭커는 나중에.** 리랭커는 찾은 후보를 한 번 더 꼼꼼히 읽고 순서를 다시 매기는 모델이다. 1위 적중이 0.75 → 0.85로 크게 오르지만, 큰 모델이라 GPU가 필요하고 질문마다 약 2초가 더 걸린다. 학교가 예산을 쓸 수 있을 때 붙인다.

## 3. 실험 조건

| 항목 | 값 |
|---|---|
| 문서 | `data/smu-cheonan/rules-docs` 629개, 1000자 청크(앞에 제목) 2,108개 |
| 질문 | 108개 v2(`questions.json`, sha256 `fa88022aa492`), 독립 검토 반영 |
| 키워드 검색 | 글자 2개 BM25 + 예상 질문(doc2query, 공통 02~10 204청크) |
| 합치기 | RRF k=60 |
| 리랭커 | 합친 순위 상위 20개 청크만 다시 매김(사용자 결정) |
| 지표 | 문서 단위 R@1·5·20·50, MRR@10[^mrr] |
| 환경 | Google Colab T4 GPU(무료), sentence-transformers, 최대 512토큰. e5-small은 이 PC CPU에서도 같은 결과 |
| 후보 선정 | 다른 학교 챗봇·한국어 RAG 사례와 모델 카드 상위 모델(ADR 0037 5·6 보충). Qwen3-Embedding·KoE5는 사용자 결정으로 제외 |

## 4. 결과

모든 조합에서 R@20·R@50은 1.000이다(정답이 항상 후보 20개 안). 그래서 리랭커에 20개만 넘기는 결정이 충분했다.

| 임베딩 | 방식 | R@1 | R@5 | MRR@10 | 문서 처리(T4) | 질문당 임베딩 | 리랭커 시간 |
|---|---|---|---|---|---|---|---|
| e5-small-ko-v2 (384차원) | 벡터만 | 0.713 | 0.935 | 0.815 | 35초 | 3ms | — |
| | + 키워드 | 0.750 | 0.944 | 0.834 | | | — |
| | + mMiniLM | 0.741 | 0.963 | 0.819 | | | 217ms |
| | + bge-reranker-v2-m3 | 0.843 | 0.972 | 0.906 | | | 1,822ms |
| KURE-v1 (1024) | 벡터만 | 0.796 | 0.972 | 0.873 | 219초 | 5ms | — |
| | + 키워드 | 0.759 | 0.981 | 0.856 | | | — |
| | + mMiniLM | 0.750 | 0.963 | 0.834 | | | 219ms |
| | + bge-reranker-v2-m3 | **0.852** | **0.981** | **0.909** | | | 1,812ms |
| bge-m3 (1024) | 벡터만 | 0.796 | 0.954 | 0.861 | 210초 | 5ms | — |
| | **+ 키워드 (채택)** | 0.731 | **0.972** | 0.839 | | | — |
| | + mMiniLM | 0.741 | 0.963 | 0.823 | | | 217ms |
| | + bge-reranker-v2-m3 | 0.843 | 0.981 | 0.904 | | | 1,814ms |
| snowflake-arctic-ko (1024) | 벡터만 | 0.815 | 0.972 | 0.887 | 254초 | 5ms | — |
| | + 키워드 | 0.769 | 0.981 | 0.858 | | | — |
| | + mMiniLM | 0.750 | 0.944 | 0.828 | | | 215ms |
| | + bge-reranker-v2-m3 | 0.824 | 0.981 | 0.896 | | | 1,811ms |

둘씩 비교(1위 적중 질문 수, 부호 검정)

- KURE+bge-reranker vs e5-small·bge-m3+bge-reranker: 1:0, p=1.0 → 리랭커를 붙이면 임베딩 차이가 사라진다.
- KURE+bge-reranker vs KURE 키워드 합침(리랭커 없음): 14:4, p≈0.031 → 리랭커 효과는 뚜렷하다.
- e5-small 키워드 합침 → +bge-reranker: 17개 오르고 7개 내려감, p≈0.064.

## 5. 최종 후보 3개 비교

| 후보 | 조합 | R@5 | MRR@10 | 기준 통과 | 돌릴 곳·월 비용(하루 1,000 질문, LLM 약 $21 포함) |
|---|---|---|---|---|---|
| ① 가벼움 | e5-small-ko-v2 + 키워드 | 0.944 | 0.834 | **아니오**(R@5 < 0.95) | Vercel 함수 안 가능성(확인 안 함) |
| ② 리랭커 없는 최고 | snowflake-arctic-ko 벡터만 | 0.972 | 0.887 | 예 | 무료로 돌릴 곳 없음. Cloudflare 컨테이너 약 $78, HF 전용 서버 약 $115 |
| ③ 최고 정확도 | KURE(또는 아무 임베딩) + 키워드 + bge-reranker-v2-m3 | 0.981 | 0.909 | 예 | GPU 필요, 약 $450(상시) |
| **채택** | **bge-m3 + 키워드 (Cloudflare)** | **0.972** | 0.839 | **예** | **약 $51** |

## 6. 운영 위치 비교 (2026-12-01 공식 가격표·약관)

| 구성 | 월 합계(LLM 포함) | 판정 | 이유 |
|---|---|---|---|
| Vercel Pro + Supabase Pro + HF 전용 CPU 서버(snowflake) | 약 $115 | 기각 | 가장 비싸다. Vercel 무료 플랜은 약관상 개인·비상업 전용이라 학교 도입 땐 Pro가 필요하다[^vercel-terms] |
| Railway + Supabase Pro (snowflake 3GB 서비스) | 약 $82 (꺼지게 하면 약 $69) | 기각 | 무료 플랜은 램 0.5GB라 안 들어가고, 꺼지게 하면 깨어날 때 느리고 502 오류가 날 수 있다[^railway] |
| Cloudflare 컨테이너(snowflake) + Supabase Pro | 약 $78 | 보류 | 최고 임베딩을 유지하지만 CPU 0.5개에서의 응답 속도를 모른다[^cf-containers] |
| **Cloudflare(Workers AI bge-m3) + Supabase Pro** | **약 $51** | **채택** | bge-m3가 하루 무료 한도 안에서 돈다(하루 1,000 질문 ≈ 54 Neurons, 무료 1만)[^cf-ai]. 무료 플랜도 상업 이용을 막지 않는다[^cf-terms] |

- Supabase는 그대로 둔다. 로그인·권한 규칙(RLS)이 이미 여기 있고, Railway·Cloudflare에 같은 제품을 확인하지 못했다. 무료 플랜은 7일 쓰지 않으면 멈추므로 학교 운영은 Pro($25)[^supabase].
- 개발 단계는 지금처럼 무료로 한다. 위 비용은 학교 도입 때 기준이다.
- 비용 가정: 하루 1,000 질문, 질문당 LLM 입력 약 5천·출력 약 400 토큰(claude-haiku-5.5), 1달러 1,400원(추정).

## 7. 판정 정리

| 대상 | 판정 | 이유 |
|---|---|---|
| bge-m3 + 키워드, Cloudflare Workers AI | **채택** | 기준 통과(R@5 0.972), 무료 한도 안, 가장 싼 구성 |
| snowflake-arctic-ko | 보류 | 리랭커 없을 때 가장 정확(MRR 0.887). 싸게 돌릴 곳이 생기면 다시 본다 |
| bge-reranker-v2-m3 | 보류(다음 단계) | 가장 큰 개선(1위 적중 +0.09~0.12). GPU 비용이 해결되면 붙인다 |
| KURE-v1 | 보류 | 리랭커와 합치면 1위지만 bge-m3와 구분 안 됨 |
| e5-small-ko-v2 | 기각 | 키워드와 합쳐도 R@5 0.944로 기준 미달 |
| mmarco-mMiniLM 리랭커 | 기각 | 순위를 낮춘다 |
| Qwen3-Embedding, KoE5 | 측정 안 함 | 사용자 결정(근거 약함, 시간) |

## 8. 한계

- 질문 108개는 AI가 문서를 보고 썼다. 실제 학생 질문은 더 어렵다. 운영 질문으로 다시 잰다.
- **Cloudflare의 bge-m3가 Hugging Face 원본과 같은 벡터를 내는지 확인 불가**다. Cloudflare 모델 페이지에 한국어·차원 표기가 없다[^cf-bge]. 운영 전에 Cloudflare로 같은 질문 세트를 다시 재서 R@5 0.95 이상인지 확인해야 한다.
- 시간은 T4 GPU 값이다. Cloudflare·CPU에서의 시간은 재지 않았다.
- Cloudflare 무료 계정 가입·Vectorize 무료 사용 가능 여부(가격표에 "Paid 전용"과 무료 열이 함께 있음)[^cf-ai]는 직접 확인해야 한다.

## 9. 인계

**된 것 (2026-12-01)**

- 키워드 검색: 글자 2개 BM25 제안, doc2query 204청크(보고서 [keyword-search-benchmark](keyword-search-benchmark.md))
- 질문 세트 v2 108개, 독립 검토 반영(`etl/smu-cheonan/bench/questions.json`)
- 임베딩 4개 × 리랭커 2개 측정(이 보고서), 채택 기준 확정
- 파이프라인 8단계와 레퍼런스(ADR 0037), DB·관리자(ADR 0036)
- 기록은 모두 PR #113(`docs/P12-db-decision` → dev, 미병합)

**다음에 할 일 (순서대로)**

1. Cloudflare 무료 계정 만들기(사용자 직접) → Workers AI bge-m3로 질문 세트를 다시 재서 R@5 0.95 이상 확인. 안 되면 Cloudflare 컨테이너 + snowflake(약 $78)로 간다.
2. Docling 파서 비교(표 많은 문서 10개), 청킹 후보 3개 비교(ADR 0037 결정 1·2). 이 PC에 sentence-transformers·torch는 설치됨, docling은 아직.
3. Supabase 테이블(`documents`·`chunks`·`curated_answers`) 설계, 문서 임베딩 적재 스크립트(Actions).
4. LLM 생성(P13, #108): OpenRouter `:free` 모델로 지시문·근거 인용 확인. 크레딧은 아직 없음(키는 무료 등급, 유료 모델 402).
5. 배포를 Vercel에서 Cloudflare로 옮기는 일은 운영 레포 배포 설정과 묶여 있어 별도 이슈로 정한다(아직 안 함).

**주의**

- smu 로컬 체크아웃은 다른 작업(`feat/ui-redesign`)이 쓴다. P12 기록은 worktree로 `docs/P12-db-decision`에만 올렸다.
- 실험용 Docker 컨테이너 `p12bench`는 멈춤 상태, Docker Desktop은 꺼 둠(멋피스 DB 컨테이너도 같이 꺼짐).
- 이 PC 모델 캐시는 지웠다. 채택한 모델만 나중에 받는다(사용자 결정).
- `.git/worktrees/`에 권한 오류로 못 지운 기록 폴더 `wt-p12`, `wt-p12b`가 남아 있다(동작 영향 없음).

## 10. 참고

| 출처 | 쓴 곳 |
|---|---|
| 측정 결과 `model-bench-result.json`, 노트북 `model_bench.ipynb` | 4·5장 |
| 다른 학교 챗봇·한국어 RAG 조합 조사 | ADR 0037 "5·6 보충" |
| dragonkue·KURE 모델 카드, AutoRAG 한국어 벤치마크, CSLEE 리랭커 비교 | 후보 선정(ADR 0037 각주) |
| Sentence-Transformers Retrieve & Re-Rank[^sbert], Anthropic Contextual Retrieval[^anthropic-cr] | 리랭커는 후보 안에서만 순서를 바꾼다(R@5·R@20을 기준으로 삼은 이유) |
| Cormack 외, Reciprocal Rank Fusion (SIGIR 2009)[^rrf-paper] | 합치기 방식 |
| Vercel 약관·가격[^vercel-terms], Supabase 가격[^supabase], Railway 가격[^railway], Cloudflare 가격·약관·모델[^cf-ai][^cf-terms][^cf-containers][^cf-bge], HF Inference Endpoints 가격[^hf-ep] | 6장 |

[^recall]: R@5(Recall@5): 정답 문서가 검색 결과 상위 5개 안에 들어온 질문의 비율. LLM에게 상위 몇 개를 넘기므로, 이 값이 낮으면 LLM이 정답을 볼 기회조차 없다.
[^embedding]: 임베딩: 문장을 숫자 묶음(벡터)으로 바꾸는 모델. 뜻이 비슷한 문장은 비슷한 숫자가 돼서 단어가 달라도 찾을 수 있다. 문서와 질문을 같은 모델로 바꿔야 비교가 된다.
[^rrf]: RRF(Reciprocal Rank Fusion): 두 검색의 순위를 합치는 방법. 각 결과에 1/(60+순위) 점수를 주고 더한다. 점수 크기가 다른 두 검색을 순위만으로 공평하게 섞는다.
[^reranker]: 리랭커: 질문과 후보 조각을 한 쌍씩 같이 읽고 관련도를 다시 매기는 모델. 임베딩보다 정확하지만 후보마다 따로 읽어서 느리다.
[^mrr]: MRR@10: 정답이 몇 등에 나왔는지의 역수(1등 1, 2등 0.5, 3등 0.33…)를 평균한 값. 10등 밖은 0. 1에 가까울수록 정답이 위에 있다.
[^vercel-terms]: https://vercel.com/legal/terms , https://vercel.com/pricing
[^railway]: https://docs.railway.com/reference/pricing/plans , https://docs.railway.com/reference/app-sleeping
[^cf-containers]: https://developers.cloudflare.com/containers/pricing/
[^cf-ai]: https://developers.cloudflare.com/workers-ai/platform/pricing/ , https://developers.cloudflare.com/workers/platform/pricing/
[^cf-terms]: https://www.cloudflare.com/terms/
[^cf-bge]: https://developers.cloudflare.com/workers-ai/models/bge-m3/
[^supabase]: https://supabase.com/pricing
[^hf-ep]: https://huggingface.co/docs/inference-endpoints/pricing
[^sbert]: https://www.sbert.net/examples/sentence_transformer/applications/retrieve_rerank/README.html
[^anthropic-cr]: https://www.anthropic.com/news/contextual-retrieval
[^rrf-paper]: https://doi.org/10.1145/1571941.1572114
