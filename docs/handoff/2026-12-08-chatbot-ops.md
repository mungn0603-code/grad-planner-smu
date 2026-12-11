# 핸드오프: 학사 챗봇 운영 가동 (2026-12-08)

## 지금 상태

학사 챗봇이 운영(https://grad-planner-dusky.vercel.app/#/chat)에서 동작한다. 2026-12-11 실측 최적화(PR `#187` → `#188`)로 `#180` AI 요약 실패를 해결하고, 응답 속도(평균 1.04초)·문맥(-22%)·모바일 화면·스크롤 고정까지 반영 완료했다([성능 개선 보고서](../reports/chatbot-latency-context-optimization.md)).

| 단계 | 결과 |
|---|---|
| 권한 재설계 | PR #165(dev 병합). 관리자/담당자(파트)/운영자(만료일), 단일 판정 함수 `chatbot_can`, 트리거 감사 기록 ([ADR 0047](../decisions/0047-chatbot-roles-and-audit.md)) |
| 운영 DB | Supabase `Grad-planner`에 `supabase/migrations/20261207120000_chatbot_core.sql` 적용. `chatbot_*` 표 11개(RLS 전부 켜짐), 정책 25개, 검색 함수 `match_chatbot_chunks`·`match_chatbot_curated` |
| 첫 관리자 | 사용자 계정 1명을 `chatbot_admin_roles`에 `role='admin'`으로 등록 |
| 키 | 아래 '키 위치' 표 전부 등록 |
| 문서 적재 | Actions `Chatbot Weekly Sync`(`force=true`, main): 문서 629개(전부 공개), 조각 2,107개(임베딩 완료), 2글자 색인 435,085행, 그래프 노드 882·연결 3,937 |
| 운영 배포 | PR #179(dev → main) 병합, Vercel 운영 배포 READY |

## 운영 점검 (2026-12-08)

| 질문 | 결과 |
|---|---|
| 졸업에 필요한 최소 학점은? | `gemini-3.5-flash-lite` 답변 + 원문 링크('졸업의 요건'), 3.5초. 👍 피드백이 `chatbot_logs.feedback`에 저장됨 |
| 휴학은 최대 몇 학기? | 2회 모두 AI 요약 실패 → 원문 링크 3개만(`fallback:links`), 6~12초. 원인은 로그에 남지 않아 확인 불가 (#180) |
| 서울대 기숙사 신청 방법 | 거절이 아니라 되묻기(clarify). 다른 대학 정보를 지어내지는 않음 (#181) |

## 키 위치 (값은 저장소에 두지 않는다)

| 이름 | GitHub Actions | Vercel(Production) |
|---|---|---|
| `SUPABASE_URL` | ✓ | ✓ |
| `SUPABASE_SERVICE_ROLE_KEY` (Legacy `service_role`) | ✓ | ✓ |
| `SUPABASE_DATABASE_URL` (Session pooler URI) | ✓ | — |
| `SUPABASE_ANON_KEY` | — | ✓ |
| `GEMINI_API_KEY` | ✓ | ✓ |
| `CF_ACCOUNT_ID`, `CF_API_TOKEN` (Workers AI) | ✓ | ✓ |
| `GITHUB_ACTIONS_TOKEN` (fine-grained, 이 저장소 Actions 읽기·쓰기, 90일) | — | ✓ |

- `SUPABASE_DATABASE_URL`은 `postgresql://`로 시작하는 한 줄이어야 한다. 비밀번호의 `@ : / # %` 같은 문자는 URL 인코딩(`@` → `%40`)한다. 처음 두 번의 적재 실패 원인이 이것이었다.
- GitHub의 `CLOUDFLARE_API_TOKEN`은 워크플로가 읽지 않는 옛 이름이다.
- `GITHUB_ACTIONS_TOKEN`은 만료되면 관리 화면의 문서 처리·자동 수집 버튼만 멈춘다. 새로 만들어 바꿔 넣는다.

## 다음 작업 (순서대로)

1. ~~**#180 AI 요약 실패**~~: **완료 (2026-12-11, PR `#187` → `#188`, `#186` 함께 종료).** Gemini 3.5 추론 최소(`minimal`, 추론 0토큰)·`json_object` 강제·`finish_reason: length` 전환·공용 12초 마감·실패 사유 기록·문맥 5조각/단위 압축·모바일 `100dvh` 고정 레이아웃까지 반영 완료. 자세한 실측은 [챗봇 응답 속도·문맥 최적화 보고서](../reports/chatbot-latency-context-optimization.md).
2. **#181 남은 일**: 시험 질문 로그(id 2~4) 정리, 파트·담당자 지정, 배포 전 체크(스크린샷·README·Obsidian), PDF 올리기 화면과 Storage 버킷, 감사 기록 이름 표시(PR `#185`), CI `db` 필수 검사.

## 참고

- 운영 DB의 마이그레이션 이력 버전은 파일 이름과 다르다(MCP `apply_migration`이 적용 시각으로 붙임). 기존 마이그레이션도 같다.
- 자동 수집은 매번 수집부터 다시 한다(약 15~20분). 중간 결과는 남지 않는다.
- Supabase advisor 경고 중 `chatbot_*` SECURITY DEFINER 함수의 anon 실행은 의도된 것이다(공개 문서 RLS 정책이 anon으로 `chatbot_can`을 부른다).
