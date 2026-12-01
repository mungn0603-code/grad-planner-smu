# 핸드오프: 화면 리디자인 (2026-12-01)

## 지금 상태 (브랜치 `feat/ui-redesign`, dev에 PR)
- 다시 만든 화면 셋: 시작 화면·샘물 가져오기, 학점 계산기, 학점 플래너. 결정과 토큰은 [ADR 0038](../decisions/0038-ui-redesign-tailwind.md).
- Tailwind v4(preflight 없이)·`@tailwindcss/vite`·`lucide-react`를 넣었다. 기존 CSS는 `src/styles.css`의 `@layer components` 안에 있고, 맨 끝 '리디자인' 절이 새 토큰·카드·뱃지를 덮어쓴다.
- 체험 계정 1001~1004: 시작 화면과 샘물 가져오기에서 한 번 누르면 결과까지 간다(`src/home.tsx` `DEMOS`·`demo`, `src/join.tsx` `runDemo`·`quick`). 비밀번호는 README에 공개된 `1234`. 로컬은 `private/test-accounts.json`이 있어야 동작한다.
- 확인한 것: `tsc`·`vite build` 통과, `npm test` 73개 통과, 세 화면 데스크톱(1280)·휴대폰(375) 화면 확인.
- 주의: `engine/v3.plan.test.ts`의 시간 검사(p95 < 200ms)는 개발 서버·빌드를 같이 돌리면 실패할 수 있다. 혼자 돌리면 통과한다.

## 이수 현황·마이페이지 리디자인 (끝남, [ADR 0039](../decisions/0039-record-my-redesign.md))

아래는 처음 계획이다. 결과는 0039에 있다. 앱 아이콘은 이미 새 색이었고 theme-color는 흰 메뉴와 맞춰 그대로, preflight는 켜지 않았다.

### 처음 계획
1. 레퍼런스부터 따로 모은다. 사용자가 보낸 5장(학습 대시보드, 학년별 이수 계획표, 2단 로그인, 학사모 로고 2종)과 별개로, design.md·Dribbble에서 화면을 캡처해 모은다.
   - 이수 현황: 학기별 성적·이수 기록 화면(transcript, grade history, course history), 학년별 이수 계획표처럼 학기 열로 보는 구성
   - 마이페이지: 설정·프로필 화면(settings, profile, account), 금융 앱의 내 정보 화면
   - 모은 이미지와 출처 링크를 이슈 댓글에 남기고, 고른 이유를 ADR(다음 번호, 0036·0037은 다른 브랜치가 씀)에 적는다.
2. 디자인 품질이 먼저다. 사용자: "기존 것을 살리려다 디자인 퀄리티가 떨어지는 것은 못 참는다." 기존 마크업·클래스를 지키려 하지 말고, 필요하면 화면 컴포넌트를 새로 쓴다. 동작(상태·dispatch·엔진 호출)만 그대로 둔다.
   - 이수 현황 `src/record.tsx`: 학기 카드(접기), 과목 줄 눌러 고치기(이수/이수 예정·학기·삭제), 밀어서 빼기(이수 예정만), 과목 추가 창, 다시 가져오기
   - 마이페이지 `src/my.tsx`: 내 정보·수정, 계정(구글·카카오 로그인·로그아웃·탈퇴), 입력 항목(`src/checks.tsx`), 과목 추가(`AddCourse`, 이수 현황이 같이 씀)
3. 두 화면을 다 바꾸면 남은 기존 CSS를 걷어내고, Tailwind preflight를 켤지 다시 본다(ADR 0038 '검토한 대안').

## 남은 작은 일
- ~~앱 아이콘·theme-color~~: 아이콘은 이미 `#0E207F`, theme-color는 흰 메뉴와 맞춰 그대로(0039)
- ~~메뉴·탭바 아이콘 lucide로~~: 끝남(0039)
- 이용안내(`TermsPage`)·푸터는 손대지 않았다.

## 이후 (2026-12-01, 이슈 #116)
화면 전체를 Tailwind로 옮기고 preflight를 켜고 shadcn/ui를 넣었다([ADR 0040](../decisions/0040-shadcn-preflight.md)). 아래 'Tailwind와 이름이 같은 클래스' 주의는 옛 CSS가 없어져 더는 해당하지 않는다. 새 부품은 `npx shadcn@4.23.0 add <이름>`, 공통 모양은 `src/ui.tsx`.

## 지킬 것
- Tailwind 유틸리티와 이름이 같은 클래스(`grid`, `fixed`, `hidden`, `flex`, `border`, `relative` 등)를 기존 규칙에 쓰지 않는다. Tailwind가 소스의 단어를 보고 유틸리티를 만들어 덮어쓴다(0038 결정 3).
- 넓은 화면 전용 규칙은 `@media (min-width: 761px)`로 감싼다. 감싸지 않아 휴대폰 요건 카드가 한 번 깨졌다.
- 화면에는 결과와 이용 정보만 쓴다(ADR 0018). 문구는 해요체, 짧게.
- 의존성 추가는 사용자 승인 뒤, PR에 이유·라이선스.
- 이슈 먼저 → 브랜치 → PR(`Closes #N`) → dev. 병합해도 브랜치 유지. 운영 배포는 사용자가 요청할 때.
- 커밋 작성자는 사용자, `Co-Authored-By` 넣지 않는다.
- 미리보기: 원래 폴더(`Credit_Calculator_Planner`)의 `.claude/launch.json` `smu-p7`(포트 5176)이 이 레포 개발 서버를 띄운다.
