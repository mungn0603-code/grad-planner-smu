# 0037. 학사 챗봇 파이프라인 8단계: 단계별 현황·레퍼런스·정할 것

- 상태: 일부 채택 (2026-12-01. 단계 구성·측정 범위·성능 기준·임베딩·운영 위치는 사용자 결정, 파서·청킹·LLM은 측정 뒤 결정)
- 관련: 이슈 #107(P12), #108(P13), [0035](0035-chatbot-plan.md), [0036](0036-chatbot-db-and-admin.md), [단어 검색 비교 보고서](../reports/keyword-search-benchmark.md)

## 맥락

사용자가 챗봇 흐름을 8단계로 정했다(2026-12-01).

```
크롤링 → 파싱 → 청킹 → 메타데이터 태깅(+예상 질문) → 임베딩·적재 → 검색 → LLM 생성 → 사용자
```

단계마다 지금 된 것과 비어 있는 것을 나누고, 비어 있는 곳은 레퍼런스(공식 문서·논문·공개 사례)를 찾아 우리 안을 붙였다. 조사일은 모두 2026-12-01이다. "추론"으로 적은 것은 레퍼런스가 아니라 우리 판단이다.

## 한눈에

| 단계 | 된 것 | 비어 있는 것 | 제안 | 측정·결정 필요 |
|---|---|---|---|---|
| 1 크롤링 | 수집 스크립트 3종, 문서 629개 | 매주 자동 실행, 바뀐 문서만 처리 | GitHub Actions 주간 + 버튼, 원본 바이트 해시로 바뀐 것만 | — |
| 2 파싱 | pypdf + Tesseract, 손 옮김 6종 | 표 깨짐(학사일정 밀림), 업로드 PDF 처리 | Docling을 현행과 비교 | 표 많은 문서 10개 비교 |
| 3 청킹 | 1000자, 짧으면 통째, 제목 접두 | 조문 경계, 표 분할, 맥락 접두 근거 | 조문 경계 → 길면 1000자, 표는 헤더 반복, 규정명·조 제목 접두 | 질문 세트로 현행과 비교 |
| 4 태깅·예상 질문 | 유형·학과·학번·링크, 예상 질문 204청크 | 업로드 자동 태깅, 운영 예상 질문 생성 | 미리 채우고 확인(0036), 생성은 Actions에서 LLM API | LLM 크레딧 |
| 5 임베딩·적재 | Supabase + pgvector(0036) | 모델, 질문 임베딩 계산 위치, 테이블 | 후보 3개를 이 PC에서 무료로 재고 고름. 질문 임베딩은 외부 API | 모델 측정, API 선택 |
| 6 검색 | 글자 2개 BM25(제안), RRF | 리랭커와 실행 위치, 후보 수, 즉답·되묻기 기준 | 학번·학과 거르기 → BM25 + 벡터 RRF → 리랭커 상위 20~50 | 리랭커 측정, 기준값 |
| 7 LLM 생성 | OpenRouter 비교, 공지 링크(0035) | 모델, 근거만 쓰게 하는 지시문, 답 평가 | 근거 ID 인용 + 서버 확인, RAGAS faithfulness로 비교 | 모델 비교, 크레딧 |
| 8 사용자 | 동의 팝업(0035), 답 못 한 질문 관리(0036) | 지정 답 매칭 방식, 국외 이전 고지 | 지정 답을 질문 임베딩으로 먼저 찾기, 동의 팝업에 국외 이전 5항목 | 학교 개인정보 담당 확인 |

## 1. 크롤링

**현황**: `collect_rules.py`(규정·학사안내·학사일정), `convert_guide.py`(기존 자료 변환), 학과 공지 직접 수집. 주간 실행과 버튼은 0036에서 정했고 아직 없다.

**레퍼런스**

| 출처 | 내용 |
|---|---|
| LangChain 색인 API `index()` + RecordManager[^lc-index] | 내용·메타데이터 해시로 ID를 만들어 같으면 건너뛰고, 바뀐 문서는 새 ID로 넣고 옛 청크는 cleanup(`incremental`·`scoped_full`)으로 지움 |
| HTTP ETag[^etag] | `If-None-Match`로 바뀌지 않은 파일은 `304`로 본문 없이 받음 |

**제안**: 받은 원본(PDF·HTML) 바이트의 SHA-256을 문서 표에 두고, 같으면 파싱·임베딩을 건너뛴다. 바뀐 문서는 그 문서의 청크를 지우고 다시 넣는다. LangChain은 쓰지 않고 이 방식만 따른다(라이브러리 추가 없음). ETag는 학교 서버가 주는지 확인 불가라 해시만 쓴다(추론).

## 2. 파싱

**현황**: pypdf로 글자를 뽑고, 한글이 30자 미만이면 Tesseract(kor)로 읽는다. 질문 세트 검토에서 학사안내 책자의 학사일정 표가 날짜·항목이 한 칸씩 밀려 추출된 것이 나왔다. 졸업이수학점표·교육과정처럼 표가 답인 문서가 많다.

**레퍼런스**

| 도구 | 라이선스·실행 | 표 | 한국어 | 비고 |
|---|---|---|---|---|
| Docling[^docling] | 코드 MIT, CPU·로컬 | TableFormer, 표당 CPU 2~6초(기술보고서[^docling-paper]) | OCR 엔진에 RapidOCR `korean`, tesseract | Marker 측 비교에서 표 88.4[^marker] |
| Marker[^marker] | 코드 Apache-2.0, 가중치는 매출·투자 $5M 이상 유료 | HTML 표 | Surya OCR "all languages" | 가중치 라이선스가 학교 이관 때 걸림 |
| pymupdf4llm[^pymupdf4llm] | AGPL-3.0 | 확인 불가 | 확인 불가 | AGPL |
| Unstructured[^unstructured] | Apache-2.0 | `hi_res`에서만 | Tesseract `kor` | 다단 읽기 순서 약함 |
| MinerU[^mineru] | 추가 조건 붙은 자체 라이선스 | OmniDocBench 표 TEDS 81.88~93.42[^omnidoc] | 확인 불가 | 벤치마크는 중·영만 |
| Upstage Document Parse[^upstage-dp] | 유료 API $0.01~0.03/쪽, 학교 대상 최대 1년 무료 프로그램 | HTML·Markdown | "multilingual"(한국어 명시는 확인 불가) | 문서가 밖으로 나감 |
| LlamaParse[^llamaparse] | 유료 API, 48시간 보관 후 삭제 | — | — | 문서가 밖으로 나감 |

한국어 표 추출을 비교한 공개 수치는 찾지 못했다(확인 불가).

**제안**: 표가 많은 문서 10개(졸업이수학점표, 학사일정, 교육과정, 장학 규정 등)로 현행(pypdf+Tesseract)과 Docling을 비교한다. 기준은 표의 행·열이 원본과 맞는지(사람이 확인)와 그 문서 질문의 R@20. Docling이 나으면 바꾼다. 업로드는 PDF만 받으므로(0036) 같은 파서를 쓴다.

## 3. 청킹

**현황**: 1000자 고정, 1000자 이하 문서는 통째, 겹침 없음, 앞에 문서 제목.

**레퍼런스**

| 출처 | 내용 |
|---|---|
| Chroma, Evaluating Chunking Strategies (2024)[^chroma] | 400토큰 겹침 0이 겹침 200보다 recall이 조금 높고(89.5 vs 88.1), 겹침이 없을수록 IoU(중복 적음)가 좋다 |
| Qu 외, Is Semantic Chunking Worth the Computational Cost? (2024)[^semantic] | 의미 단위 청킹의 계산 비용이 일관된 성능 향상으로 이어지지 않는다 |
| NVIDIA 청킹 비교[^nvidia] | 쪽 단위가 평균 0.648로 가장 좋고, 128·2048토큰 같은 극단 크기는 불리 |
| LlamaIndex 청크 크기 평가[^llamaindex] | 1024토큰에서 faithfulness·relevancy가 가장 높음(문서 1건) |
| Anthropic Contextual Retrieval[^anthropic-cr] | 청크 앞에 50~100토큰 맥락을 붙이면 상위 20 실패율 35% 감소, BM25 더하면 49%, 리랭커까지 67% |
| Docling HybridChunker[^docling-chunk] | 제목·캡션을 청크에 붙이고, 표가 여러 청크에 걸치면 헤더를 반복 |
| Ragie 표 청킹[^ragie] | 표가 한도 안이면 한 청크, 넘으면 행 단위로 나눠 각 청크를 헤더 있는 독립 표로 |

한국 법령을 조문 단위로 자른 연구(ETRI)는 원문 접속이 거부돼 확인 불가.

**제안**(추론): 지금 1000자·겹침 0은 레퍼런스와 어긋나지 않는다. 바꿀 후보는 세 가지이고, 질문 세트로 현행과 비교해 좋아진 것만 채택한다.

1. 규정은 `제n조` 경계에서 먼저 자르고, 1000자를 넘으면 다시 1000자로 자른다.
2. 표는 한 청크에 두고, 넘치면 행 단위로 나누며 헤더를 반복한다.
3. 청크 앞 접두를 문서 제목에서 "문서 제목 > 조 제목(또는 장 제목)"으로 늘린다. LLM으로 맥락을 만드는 Anthropic 방식은 비용이 들어 다음 단계로 미룬다.

## 4. 메타데이터 태깅 + 예상 질문

**현황**: 문서마다 `category`·`dept`·`years`·`campus`·`url`. 업로드 때는 시스템이 미리 채우고 관리자가 확인(0036). 예상 질문은 학교 공통 02~10 204청크에만 붙였고 전체 확장은 보류(0036).

**레퍼런스**: doc2query[^doc2query], 우리 측정(보고서 9장: R@20 0.944→0.963).

**제안**: 업로드·주간 수집 때 Actions에서 LLM API로 청크마다 예상 질문 10개를 만든다(`d2q_gen.py`, 청크 2,108개 전체 약 $1, claude-haiku-5.5 기준). 지금 계정은 크레딧이 없어 결제 전까지는 만들 수 없다. 운영에서 새로 들어오는 문서부터 붙이면 전체 확장이 자연히 된다.

## 5. 임베딩·적재

**현황**: Supabase Postgres + pgvector 0.8.2(0036). 모델·계산 위치·테이블은 미정. 질문을 받을 때(Vercel) 같은 모델로 질문을 임베딩해야 한다.

**레퍼런스: 한국어 검색 점수**(출처마다 데이터셋·지표가 달라 섞어 비교하지 않는다)

| 모델 | dragonkue 카드 7개 평균 NDCG@10[^arctic-ko] | KURE 카드 평균 Recall@10[^kure] | AutoRAG 금융 Recall@5[^autorag-bench] |
|---|---|---|---|
| dragonkue/snowflake-arctic-embed-l-v2.0-ko | **0.740** | — | — |
| dragonkue/BGE-m3-ko | 0.730 | 0.785 | — |
| nlpai-lab/KURE-v1 | 0.728 | **0.797** | — |
| BAAI/bge-m3 | 0.724 | 0.792 | **0.930** |
| multilingual-e5-large | 0.722 | 0.759 | — |
| Upstage Embedding v1 | — | — | 0.895 |
| OpenAI text-embedding-3-large | 0.662 | 0.729 | 0.842 |

각 모델 카드는 그 모델을 만든 쪽이 낸 수치다.

**레퍼런스: 질문 임베딩 계산 위치**

| 방법 | 내용 |
|---|---|
| Vercel 함수 안에서 직접(ONNX) | 함수 한도 250MB[^vercel-limits], bge-m3 ONNX int8도 568MB[^xenova] → 안 들어감 |
| Hugging Face Inference Providers[^hf-pricing] | KURE-v1·bge-m3·bge-reranker-v2-m3가 `hf-inference`로 호출 가능. 무료 계정은 크레딧 구매 필요 |
| Upstage solar-embedding-2[^upstage-embed] | 질문용·문서용 분리, 1024차원, 100만 토큰당 0.02, OpenAI 호환 |
| OpenRouter 임베딩 API[^or-embed] | `POST /api/v1/embeddings` 있음. KURE·bge-m3 제공 여부는 확인 불가 |
| pgvector 한도[^pgvector] | HNSW 인덱스는 `vector` 2,000차원까지. 1024차원은 문제없음 |

**제안**

1. 모델은 우리 질문 세트로 고른다. 후보 KURE-v1, bge-m3, dragonkue/snowflake-arctic-embed-l-v2.0-ko를 이 PC에서 sentence-transformers로 무료로 재고(R@20·R@50, BM25와 RRF 합친 값까지), 상위 모델을 쓴다. 이 측정은 돈이 들지 않는다.
2. 문서 임베딩은 Actions(CPU)에서 같은 모델로 계산해 Supabase에 넣는다. 질문 임베딩은 고른 모델을 부를 수 있는 외부 API(HF Inference 등)로 한다. 고른 모델을 부를 곳이 없으면 Upstage solar-embedding-2를 같은 질문 세트로 재서 대안으로 둔다.
3. 테이블: `documents`(문서 표시·원본 해시·상태·적용 학번), `chunks`(본문·예상 질문·`embedding vector(1024)`·BM25용 조각), `curated_answers`(8단계). 권한은 0036의 RLS. 청크 2,108개는 HNSW 없이 정확 검색으로도 충분할 수 있어 인덱스는 측정 뒤 정한다.
4. BM25 계산 위치: 청크 2,000개 규모라 Vercel 함수가 BM25용 조각 통계를 읽어 메모리에서 계산할 수 있다(이 PC Python 기준 질문당 15ms). Postgres 함수로 할지는 Vercel에서 재고 정한다(추론).

## 6. 검색

**현황**: 키워드는 글자 2개 BM25(제안, 보고서), 키워드+벡터는 RRF(k=60)로 합친다.

**레퍼런스**

| 출처 | 내용 |
|---|---|
| Sentence-Transformers retrieve & re-rank[^sbert] | 1단계가 후보 약 100개를 뽑고 리랭커가 재정렬 |
| Anthropic Contextual Retrieval[^anthropic-cr] | 후보 150개를 리랭커로 재정렬해 20개 선택 |
| 한양대 RAG 챗봇[^hanyang] | BM25 + 벡터 RRF(k=60) → bge-reranker-v2-m3 |
| dragonkue/bge-reranker-v2-m3-ko[^reranker-ko] | AutoRAG 금융 Top-1 F1 0.912(원본 v2-m3 0.877). 호스팅 제공처 확인 불가 |
| BAAI/bge-reranker-v2-m3[^reranker-hf] | HF `hf-inference`로 호출 가능 |
| Cohere rerank 3.5, Jina reranker, Voyage rerank-2.5[^cohere][^jina][^voyage] | 한국어 점수 확인 불가. Cohere 무료 키는 상업 사용 불가 |
| Kamath 외, Selective QA (ACL 2020)[^selqa] | 확률 하나로 거절을 정하면 범위 밖 질문에 과신. 별도 판정으로 같은 정확도에서 더 많이 답함 |
| QnA Maker active learning[^qnamaker] | 1·2위 점수 차가 작으면 애매함으로 봄 |

**제안**

1. 학생의 학번·학과(앱이 이미 앎)로 적용 학번·학과 문서를 먼저 거른다. 그래서 학번을 되물을 일이 줄어든다.
2. BM25와 벡터 각각 상위 50개를 RRF로 합치고, 상위 20~50개를 리랭커에 넘긴다(우리 측정: 키워드만으로 R@20 0.963, R@50 0.991).
3. 리랭커 후보 bge-reranker-v2-m3와 -ko판을 이 PC에서 무료로 재고, 실행 위치는 HF Inference로 시작한다. -ko판은 직접 띄울 곳이 필요하다.
4. 즉답·되묻기·거절은 리랭커 점수와 1·2위 점수 차로 시작하고, 기준값은 질문 세트로 정한다. 운영에서 담당자가 매긴 정답·오답이 쌓이면 다시 맞춘다. automation-portal에서도 점수 하나의 한계로 되묻기를 둔 것과 같은 방향이다.

### 5·6 보충: 다른 학교 챗봇·한국어 RAG의 임베딩·리랭커 조합 (2026-12-01 조사, 사용자 요청)

| 사례 | 임베딩 | 리랭커 | 키워드 | 비고 |
|---|---|---|---|---|
| automation-portal(같은 사용자) | dragonkue/multilingual-e5-small-ko-v2 | mmarco-mMiniLMv2-L12 | 없음(측정 뒤 지움) | 문서 4개 규모 |
| 가톨릭대 규정 챗봇[^moagwa] | dragonkue/multilingual-e5-small-ko | 없음 | BM25(2글자) + RRF k=60 | 질문 31개 MRR: 의미만 0.944, 섞음 0.954, BM25만 0.80. bge-m3는 크기로 제외 |
| 학사규정 챗봇(wonil1129)[^wonil] | nlpai-lab/KoE5 | bge-reranker-v2-m3 (15→5) | 없음 | Chroma, exaone3.5 |
| academic-rag(world-con)[^worldcon] | KURE-v1 | BGE Reranker(체크포인트 확인 불가) | 없음 | FAISS, qwen3 |
| 나사렛대·충남도립대[^ksw] | KURE-v1 | 없음 | 없음 | Chroma |
| 한성대 CampusRAG[^hansung] | jhgan/ko-sroberta-multitask | 없음 | 없음 | Chroma |
| 한양대 HF Space[^hanyang-ingest] | text-embedding-3-small | bge-reranker-v2-m3 (상위 5) | BM25 + RRF | 청크 600자 |
| 고려대 hoBIT(arXiv 2608.26604)[^hobit] | text-embedding-3-small | 없음(bge-reranker-v2-m3는 기준선) | Kiwi BM25 + RRF k=60 | 임베딩 MRR: BGE-M3 0.665, Qwen3-Embedding 0.651, OpenAI 3-small 0.596. 학생 정보를 안 보는 리랭커는 오히려 낮아짐 |
| 아주대·성균관대[^ajou][^skku] | OpenAI 임베딩 | 없음 | 없음 | — |

리랭커를 같은 조건에서 비교한 한국어 수치(CSLEE 블로그[^cslee], Allganize 한국어 평가 세트, 1차 bge-m3 후보 20개, GPU L4): 리랭커 없음 nDCG@10 0.612, bge-reranker-v2-m3 0.676, dragonkue/bge-reranker-v2-m3-ko 0.689, Qwen3-Reranker-0.6B 0.666.

정리: 공개된 학교 챗봇 중 임베딩+리랭커 조합을 쓴 곳은 둘뿐이고, 대부분은 리랭커 없이 쓴다. 조합을 같은 데이터로 비교한 학교 사례는 찾지 못했다. 그래서 우리 질문 세트로 직접 잰다. 후보는 이 표의 조합과 모델 카드 상위 모델(snowflake-arctic-ko, Qwen3-Embedding-0.6B, Dongjin-kr/ko-reranker)이다. jina-reranker-v2는 비상업 라이선스라, embeddinggemma는 약관 동의가 필요해 뺐다.

## 7. LLM 생성

**현황**: OpenRouter(OpenAI 호환)로 모델 비교, 개발 예산 $10, 답변에 공지 원문 링크(0035). 지금 키는 무료 등급이고 크레딧이 없어 유료 모델 호출은 402로 막힌다.

**레퍼런스**

| 출처 | 내용 |
|---|---|
| Anthropic, Reduce hallucinations[^ant-halluc] | 모르면 모른다고 해도 된다고 쓰기, 주장마다 근거 인용, 인용을 못 찾으면 그 주장 지우기, 주어진 문서 밖 지식 쓰지 않기 |
| Anthropic Citations[^ant-cite] | 문서를 넘기면 인용 위치를 구조화해 돌려줌. OpenRouter 경로에서 되는지는 확인 불가 |
| OpenAI Cookbook[^oai-cookbook] | "답을 못 찾으면 '찾지 못했습니다'라고 쓰라" 지시 |
| RAGAS[^ragas] | Faithfulness(답의 주장 중 근거가 뒷받침하는 비율), Answer Relevancy, Context Precision·Recall. LLM 심판을 여러 번 부름 |
| TruLens RAG triad[^trulens], DeepEval[^deepeval], ARES[^ares] | 같은 계열 평가 방식 |
| Allganize 한국어 RAG 평가 세트[^allganize] | 300문항, 심판 4개 다수결로 O/X, 사람 채점과 약 8% 차이(금융) |
| OpenRouter 가격(2026-12-01 조회)[^or-models] | claude-haiku-5.5 0.10/0.50, gemini-2.5-flash-lite 0.10/0.40, gpt-5-nano 0.05/0.40, upstage/solar-pro4 0.15/0.60, solar-mini4 0.05/0.20, qwen3.7-flash 0.03/0.13 (입력/출력, 100만 토큰당 $) |
| OpenRouter 무료 모델 한도[^or-limits] | 누적 충전 10크레딧 미만이면 하루 50회, 이상이면 하루 1,000회. 크레딧 0일 때 쓸 수 있는지는 확인 불가 |

**제안**

1. 지시문: 넘긴 공지 조각 밖의 내용은 답하지 않고, 문장마다 공지 ID를 인용하게 한다. 서버는 인용 ID가 실제로 넘긴 조각 중 하나인지 확인하고, 없거나 틀리면 거절로 바꾼다. 인용 ID로 공지 원문 링크를 붙인다.
2. 모델 비교: 후보 claude-haiku-5.5, gemini-2.5-flash-lite, solar-pro4(한국 회사, 학교 도입 때 엔터프라이즈 후보). 질문 세트 일부(30~50개)로 RAGAS Faithfulness와 사람 확인을 같이 본다. 비용은 $10 안으로 예상되지만 직접 재지 않았다(추론). 크레딧 충전이 먼저다.
3. 모델 교체: OpenRouter가 OpenAI 호환이므로 주소·키·모델 이름을 환경변수로 둔다. LangChain·LiteLLM은 쓰지 않는다.

## 8. 사용자

**현황**: 학적 정보 공유 동의 팝업(0035), 답 못 한·엉뚱한 답 질문을 담당자가 답 지정(0036).

**레퍼런스**

| 출처 | 내용 |
|---|---|
| QnA Maker active learning[^qnamaker] | 비슷한 질문이 모이면 대체 질문으로 제안하고, 사람이 수락해야만 반영 |
| Copilot Studio 분석[^copilot] | 답한·못 한 비율, 👍/👎, 주제별 묶기 |
| Intercom Fin 미해결 질문[^fin] | 관리자가 같은 답에 여러 질문 표현(snippet)을 붙임 |
| 개인정보 보호법 제28조의8(국외 이전)[^pipa][^pipc] | 국외 이전은 별도 동의 등이 필요하고, 동의 받을 때 이전 항목·국가·시기·방법, 받는 자 이름·연락처, 이용 목적·보유 기간, 거부 방법·효과를 알려야 함 |

**제안**

1. 로그: 질문, 응답 종류(즉답·되묻기·거절), 근거 청크, 리랭커 점수, 👍/👎를 남긴다. 학적 정보는 로그에 남기지 않는다(0035: 서버에 저장하지 않음).
2. 담당자 화면: 거절·👎 질문을 비슷한 것끼리 묶어 보여 주고, 담당자가 답(과 근거 공지)을 지정한다. 담당자가 승인해야만 반영한다.
3. 지정 답 매칭: `curated_answers`에 대표 질문과 비슷한 질문들을 임베딩해 두고, 새 질문이 기준값 이상 가까우면 LLM보다 먼저 그 답을 쓴다. 기준값은 지정 답이 쌓인 뒤 잰다(추론).
4. 동의 팝업: 졸업현황을 해외 LLM으로 보내므로 제28조의8의 고지 항목(OpenRouter와 실제 모델 제공사, 국가 포함)을 넣는다. 학교 도입 전에 학교 개인정보 담당 확인이 필요하다. 화면 문구는 0018대로 짧게 쓴다.

## 결정 (사용자, 2026-12-01)

| # | 항목 | 결정 |
|---|---|---|
| 1 | 파서 비교 범위 | 현행(pypdf+Tesseract) vs Docling. 문서를 밖으로 보내지 않는다(Upstage 제외) |
| 2 | 청킹 후보 3개 | 질문 세트로 현행과 비교해 좋아진 것만 채택 |
| 3 | 임베딩·리랭커 | 지금 후보 두 조합(automation-portal의 e5-small-ko + mMiniLM, 한양대의 bge-m3 계열 + bge-reranker-v2-m3)에 그치지 않고, 다른 학교 챗봇·한국어 RAG 사례의 조합을 더 찾아 여러 조합을 우리 질문 세트로 재서 최적 조합을 고른다 |
| 4 | 유료 API | 지금은 무료 모델만 쓴다. LLM·예상 질문은 OpenRouter `:free` 모델(누적 충전 10크레딧 미만이면 하루 50회), 임베딩·리랭커는 이 PC에서 직접 재고 호스팅은 뒤에 정한다 |
| 5 | 국외 이전 고지 확인 | 남음(학교 도입 전) |
| 6 | 검색 성능 기준 | R@5 0.95 이상, R@20 거의 1.0, 엉뚱한 즉답 0에 가깝게, 응답 3초 안 (2026-12-01 채택) |
| 7 | 임베딩·리랭커 | **bge-m3 + 글자 2개 BM25 RRF** 채택(R@5 0.972). bge-reranker-v2-m3는 다음 단계(GPU 비용), mMiniLM 기각, e5-small 기각(R@5 0.944). 근거: [보고서](../reports/model-and-hosting.md) |
| 8 | 운영 위치 | **Cloudflare(화면·Workers·Workers AI bge-m3) + Supabase Pro(DB·벡터·로그인·RLS)**. 학교 도입 때 월 약 $51(LLM 포함, 하루 1,000 질문 가정). 실제 이전은 별도 이슈. 벡터 저장 위치는 9에서 Vectorize → pgvector로 바꿈 |
| 9 | 벡터 저장 위치 (2026-12-03) | **Supabase pgvector** (`chunks.embedding vector(1024)`). Cloudflare는 질문·문서를 벡터로 바꾸는 데만 쓴다(Workers AI bge-m3). Vectorize는 쓰지 않는다. 근거는 아래 |
| 10 | Cloudflare bge-m3 재측정 (2026-12-03) | 생략(사용자 결정). 호출 확인만 함: 1024차원, pooling `cls`로 원본 bge-m3 dense와 같은 방식. 원본과 벡터 값이 같은지는 확인 안 함 |

| 11 | 파서 (2026-12-03) | **현행 유지(pypdf + Tesseract), Docling 안 씀**. 검색 차이 없음(R@20 0.991 vs 1.000), 병합 칸 많은 졸업이수학점표에서 숫자를 틀리게 붙임(2026학번 31행 모두 한 칸 빠짐), 10개 문서에 23초 vs 17분. 근거: [파서 비교 보고서](../reports/parser-benchmark.md) |

### 9의 근거: pgvector vs Vectorize

| 기준 | Supabase pgvector | Cloudflare Vectorize |
|---|---|---|
| 혼합 검색(결정 7) | 글자 검색 + 벡터 검색을 RRF로 합치는 SQL 함수 하나가 공식 예시로 있다[^supa-hybrid] | 공식 문서에 키워드·혼합 검색 언급 없음[^cf-vectorize]. BM25는 다른 곳에 두고 두 결과를 앱 코드에서 합쳐야 한다 |
| 정확도 | 인덱스 없으면 정확 검색, "perfect recall"[^pgvector]. 청크 2,108개라 정확 검색으로 충분(추론, 응답 시간은 미측정). R@5 0.972도 전체 비교(`E @ Q`)로 잰 값이라 조건이 같다 | 문서에 정확·근사 여부 표기 없음[^cf-vectorize] |
| 거르기·권한 | 학번별 판·학과·공개 상태가 같은 DB 행이라 SQL `where`와 0036의 RLS가 그대로 적용된다 | 메타데이터로 복제해야 한다. 메타데이터 인덱스 10개, 값당 64바이트 제한[^cf-vectorize-limits] |
| 동기화 | 청크 본문과 벡터가 한 행. 문서 수정·삭제가 한 번에 반영된다 | 청크(Supabase)와 벡터(Vectorize)를 따로 고쳐야 하고 어긋날 수 있다 |
| 비용 | Supabase Pro 안 | 무료 플랜에 포함, 저장 500만 차원[^cf-vectorize-price]. 2,108 × 1024 ≈ 216만 차원이라 무료 안. **비용은 고른 이유가 아니다** |

- 놓는 것: Vectorize는 Workers 안에서 바로 부를 수 있다. pgvector는 Workers → Supabase 왕복이 한 번 생긴다. 3초 기준 안인지는 연결 뒤 잰다.
- 다시 볼 때: 청크가 수십만 개로 늘어 정확 검색이 3초를 넘으면 HNSW 인덱스를 먼저 넣는다(근사 검색이라 recall이 조금 준다[^pgvector]).

[^lc-index]: https://github.com/langchain-ai/langchain/blob/master/libs/core/langchain_core/indexing/api.py
[^etag]: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/ETag
[^docling]: https://github.com/docling-project/docling , https://docling-project.github.io/docling/concepts/OCR/
[^docling-paper]: https://arxiv.org/html/2408.09869v5
[^marker]: https://github.com/datalab-to/marker
[^pymupdf4llm]: https://github.com/pymupdf/pymupdf4llm
[^unstructured]: https://github.com/Unstructured-IO/unstructured , https://docs.unstructured.io/open-source/core-functionality/partitioning
[^mineru]: https://github.com/opendatalab/MinerU
[^omnidoc]: https://github.com/opendatalab/OmniDocBench
[^upstage-dp]: https://www.upstage.ai/pricing , https://console.upstage.ai/docs/capabilities/document-digitization/document-parsing
[^llamaparse]: https://developers.llamaindex.ai/llamaparse/general/pricing/
[^chroma]: https://www.trychroma.com/research/evaluating-chunking
[^semantic]: https://arxiv.org/abs/2410.13070
[^nvidia]: https://developer.nvidia.com/blog/finding-the-best-chunking-strategy-for-accurate-ai-responses/
[^llamaindex]: https://www.llamaindex.ai/blog/evaluating-the-ideal-chunk-size-for-a-rag-system-using-llamaindex-6207e5d3fec5
[^anthropic-cr]: https://www.anthropic.com/news/contextual-retrieval
[^docling-chunk]: https://docling-project.github.io/docling/concepts/chunking/
[^ragie]: https://www.ragie.ai/blog/our-approach-to-table-chunking
[^doc2query]: https://arxiv.org/abs/1904.08375
[^arctic-ko]: https://huggingface.co/dragonkue/snowflake-arctic-embed-l-v2.0-ko
[^kure]: https://huggingface.co/nlpai-lab/KURE-v1
[^autorag-bench]: https://github.com/Marker-Inc-Korea/AutoRAG-example-korean-embedding-benchmark
[^vercel-limits]: https://vercel.com/docs/functions/limitations
[^xenova]: https://huggingface.co/Xenova/bge-m3/tree/main/onnx
[^hf-pricing]: https://huggingface.co/docs/inference-providers/pricing
[^upstage-embed]: https://console.upstage.ai/docs/capabilities/embed
[^or-embed]: https://openrouter.ai/docs/api/reference/embeddings
[^supa-hybrid]: https://supabase.com/docs/guides/ai/hybrid-search (2026-12-03 확인)
[^cf-vectorize]: https://developers.cloudflare.com/vectorize/ (2026-12-03 확인)
[^cf-vectorize-limits]: https://developers.cloudflare.com/vectorize/platform/limits/ (2026-12-03 확인)
[^cf-vectorize-price]: https://developers.cloudflare.com/vectorize/platform/pricing/ (2026-12-03 확인)
[^pgvector]: https://github.com/pgvector/pgvector , https://supabase.com/docs/guides/ai/vector-indexes/hnsw-indexes
[^sbert]: https://www.sbert.net/examples/sentence_transformer/applications/retrieve_rerank/README.html
[^hanyang]: https://huggingface.co/spaces/restvatikan/hanyang-chatbot/blob/main/server.py
[^reranker-ko]: https://huggingface.co/dragonkue/bge-reranker-v2-m3-ko
[^reranker-hf]: https://huggingface.co/BAAI/bge-reranker-v2-m3
[^cohere]: https://cohere.com/pricing , https://docs.cohere.com/docs/rate-limits
[^jina]: https://jina.ai/reranker/
[^voyage]: https://docs.voyageai.com/docs/pricing
[^selqa]: https://arxiv.org/abs/2006.09462
[^qnamaker]: https://learn.microsoft.com/en-us/azure/ai-services/qnamaker/how-to/use-active-learning
[^ant-halluc]: https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-hallucinations
[^ant-cite]: https://platform.claude.com/docs/en/build-with-claude/citations
[^oai-cookbook]: https://developers.openai.com/cookbook/examples/question_answering_using_embeddings
[^ragas]: https://docs.ragas.io/en/stable/concepts/metrics/available_metrics/faithfulness/
[^trulens]: https://www.trulens.org/getting_started/core_concepts/rag_triad/
[^deepeval]: https://deepeval.com/docs/metrics-faithfulness
[^ares]: https://arxiv.org/abs/2311.09476
[^allganize]: https://huggingface.co/datasets/allganize/RAG-Evaluation-Dataset-KO
[^or-models]: https://openrouter.ai/api/v1/models
[^or-limits]: https://openrouter.ai/docs/api/reference/limits
[^copilot]: https://learn.microsoft.com/en-us/microsoft-copilot-studio/analytics-improve-agent-effectiveness
[^fin]: https://www.intercom.com/help/en/articles/7837535-fin-ai-agent-unresolved-questions
[^pipa]: https://itwiki.kr/w/개인정보_보호법_제28조의8 (2차 자료, 법령 원문과 직접 대조 못함)
[^pipc]: https://pipc.go.kr/np/default/page.do?mCode=D060040000
[^moagwa]: https://github.com/Moa-Gwa/chatbot , https://github.com/Moa-Gwa/chatbot/blob/main/docs/decisions.md
[^wonil]: https://github.com/wonil1129/chatbot
[^worldcon]: https://github.com/world-con/academic-rag
[^ksw]: https://github.com/ksw1295/univ-rag-chatbot
[^hansung]: https://github.com/jwlee1008/HSChatBot
[^hanyang-ingest]: https://huggingface.co/spaces/restvatikan/hanyang-chatbot/blob/main/ingest.py
[^hobit]: https://arxiv.org/html/2608.26604
[^ajou]: https://softcon.ajou.ac.kr/upload/work/2025-1/자기주도 프로젝트/pdf/sc_20256313229_신수민.pdf
[^skku]: https://arxiv.org/html/2409.06192v1
[^cslee]: https://blog.cslee.co.kr/rag-%EC%8B%9C%EC%8A%A4%ED%85%9C%EC%9D%98-%EC%9E%AC%EC%88%9C%EC%9C%84%ED%99%94reranking-%EA%B5%AC%EC%A1%B0%EC%99%80-%EB%B0%9C%EC%A0%84%EB%B6%80%ED%84%B0-%EB%A6%AC%EB%9E%AD%EC%BB%A4-%EC%84%A0/
