# 0040. 화면 전체 Tailwind 전환: preflight 켜기, shadcn/ui 도입, 옛 CSS 걷어내기

- 상태: 채택 (2026-12-01, 사용자 결정)
- 관련: 이슈 #116, 브랜치 `feat/shadcn-ui`, [0038](0038-ui-redesign-tailwind.md), [0039](0039-record-my-redesign.md)(결정 5를 대체), `src/components/ui/`, `src/ui.tsx`, `src/styles.css`, `components.json`

## 맥락

0038·0039는 화면을 다시 만들면서 Tailwind 기본 리셋(preflight)을 끄고 옛 `styles.css`(약 800줄)를 Tailwind와 섞어 썼다. 0039 결정 5는 "켜면 다섯 화면을 다시 맞춰야 한다"는 이유로 preflight를 켜지 않았다. 사용자는 이를 뒤집었다: "기회비용을 아끼는 프로그램이 아니라 제대로 된 산출물이 중요하다."

섞어 쓴 상태의 문제:

- 옛 클래스 이름이 Tailwind 유틸리티와 겹치면 화면이 깨진다(`grid`·`fixed`, 0038 결정 3).
- 브라우저 기본 스타일 위에 덧칠해서 버튼·목록·제목 여백이 화면마다 다르다.
- 버튼·창·스위치·탭을 화면마다 따로 만들어 모양과 접근성(키보드, 포커스)이 제각각이다.

사용자가 "Java·Tailwind·TypeScript 같은 제대로 된 프레임워크"를 물었다. 화면은 이미 React 19 + TypeScript + Vite + Tailwind다. Java는 서버 쪽 언어라 화면 품질과 관계없고, Spring 서버 안은 P12 때 서버가 늘어 기각했다. 그래서 언어는 그대로 두고 부품 체계를 갖추기로 했다.

## 결정

1. **preflight를 켠다.** `styles.css`는 `@import "tailwindcss"` 전체로 시작한다.
2. **shadcn/ui를 쓴다.** 부품 코드를 `src/components/ui/`에 복사해 우리 것으로 고쳐 쓰는 방식이다. 쓰는 부품은 button·badge·card·input·label·native-select·switch·checkbox·tabs·dialog·alert-dialog·separator·skeleton·progress·toggle·toggle-group·collapsible·table이다. 스타일은 Radix 기반(`radix-nova`)이다.
   - 고친 것: 버튼 높이(32px → 40px, 큰 버튼 48px), 입력 칸(44px, 16px 글자. iOS는 16px보다 작은 입력 칸을 누르면 화면을 확대한다), 스위치(24×40px), 창(휴대폰은 아래에서 올라오는 시트), 카드 모서리·그림자, 알약 토글 변형(`pill`), 확인 창 크기.
   - 학과·학기 고르기는 Radix Select 대신 `native-select`를 쓴다. 휴대폰 기본 선택 화면이 학생에게 익숙하고, 긴 학과 목록도 운영체제가 처리한다.
3. **공통 부품은 `src/ui.tsx` 한 곳에 둔다.** shadcn 부품 위에 이 앱의 모양을 입힌다: 카드(`Box`), 상태 알약(`Pill`: 부족·입력 필요·충족), 이수구분 뱃지(`Cat`), 입력 칸 묶음(`Field`), 이름·값 표(`InfoTable`), 과목 표(`DataTable`), 접기(`Fold`), 창(`Modal`), 확인 창(`Confirm`), 학기 카드(`TermCard`·`CR`).
4. **옛 CSS를 걷어낸다.** `styles.css`에는 색·모양 토큰(0038 값), 숫자 굴리기(`count.tsx`), 움직임 줄이기만 남는다(약 120줄). 화면 스타일은 모두 컴포넌트의 Tailwind 클래스로 옮겼다.
5. **로그아웃·탈퇴 확인은 브라우저 `confirm()` 대신 확인 창(AlertDialog)으로 한다.** 문구는 그대로다.
6. **`dark:` 변형은 `.dark` 클래스 아래에서만 적용한다.** shadcn 기본 설정과 같다. 이 앱은 밝은 화면만 쓰는데, 설정이 없으면 기기 다크 모드를 따라가 스위치 손잡이가 검게 나왔다(실제로 확인).

## 의존성 (사용자 승인 2026-12-01, "A: shadcn/ui 도입")

| 패키지 | 버전 | 라이선스 | 종류 | 이유 |
|---|---|---|---|---|
| `radix-ui` | 1.8.1 | MIT | 런타임 | 창·스위치·탭·접기·토글의 키보드·포커스·ARIA 동작 |
| `class-variance-authority` | 0.7.1 | Apache-2.0 | 런타임 | 부품 변형(크기·종류) 정의 |
| `cn` | 0.5.2 | MIT | 런타임 | 클래스 합치기(겹치는 Tailwind 클래스는 뒤엣것이 이김). shadcn-ui 조직 패키지, clsx + tailwind-merge 대체 |
| `tw-animate-css` | 1.4.0 | MIT | 개발 | 창 열고 닫기 애니메이션(`animate-in` 등) |

- 버전은 배포 2주 이상 지난 것으로 고정했다(`-E`). 부품 생성기는 `npx shadcn@4.23.0`(2026-10-27 배포)으로 돌렸다.
- **`shadcn` 패키지(CLI)는 설치하지 않았다.** 공식 수동 설치 안내는 `npm install shadcn`을 권하지만, 설치하면 개발 의존성에 `cross-spawn` critical 취약점(GHSA-ghv9-86vm-4v8m)이 늘어난다. 실제로 필요한 것은 부품이 쓰는 Tailwind 변형 파일(`dist/tailwind.css`) 하나라서 `src/shadcn.css`로 출처(MIT)를 적어 옮겼다.
- `cross-spawn` 7.0.6은 원래부터 `@capacitor/cli`(개발 도구)를 통해 들어와 있었다. 이번 변경과 별개라 따로 다룬다.

## 근거

- shadcn/ui 공식 문서: Vite 설치(`tsconfig` paths `@/*`, Vite alias), 수동 설치(`components.json`, `cn`, `tw-animate-css`, `shadcn/tailwind.css`), 테마 CSS 변수(`@theme inline`).
- Tailwind v4 공식 문서: preflight는 `@import "tailwindcss"`에 포함, `@custom-variant`.
- Vite alias는 `@types/node` 없이 프로젝트 루트 경로(`'/src/'`)로 쓴다. 이 저장소의 vite 설정은 일부러 `@types/node`를 쓰지 않는다.

## 검토한 대안

- **B: preflight + Tailwind 전환, 부품은 직접 만들기**: 의존성은 늘지 않지만 창·확인 창의 포커스 가두기, Esc 닫기, 스크롤 잠금, ARIA를 직접 만들고 검증해야 한다. 사용자가 A를 골랐다.
- **preflight를 끈 채 유지(0039 결정 5)**: 수고는 적지만 옛 CSS와 섞인 문제가 남는다. 사용자가 기각했다.
- **Radix Select**: 모양을 맞추기 쉽지만 휴대폰에서 운영체제 기본 선택 화면보다 불편하고 긴 목록 스크롤을 직접 다뤄야 한다. `native-select`를 썼다.
- **Base UI 기반 shadcn(`base-nova`, CLI 기본값)**: 새 기본값이지만 `@base-ui/react`가 Radix보다 짧게 쓰였다. 오래 검증된 Radix를 골랐다.

## 결과·한계

- 화면 8개(시작·샘물 가져오기·이용안내·계산기·플래너·전공제도·이수 현황·마이페이지)와 메뉴·탭바·알림을 모두 다시 썼다. 동작(상태·dispatch·엔진 호출)은 그대로이고 `engine/`·`data/`·`api/`는 바꾸지 않았다.
- 요건 카드의 한 줄 배치(제목·값·막대·상태)는 1024px 이상에서만 쓴다. 플래너 안처럼 폭이 좁으면 두 줄 배치로 바뀐다.
- 카드 모서리는 0038의 16px 대신 20px(`rounded-2xl`, `--radius` 0.75rem 기준)이다.
- shadcn 부품을 새로 받으면(`npx shadcn add`) 이미 고친 `button.tsx`를 덮어쓰겠냐고 묻는다. 덮어쓰지 않는다.
