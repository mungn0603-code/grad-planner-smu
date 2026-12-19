// 루트 렌더 오류 경계: 예상하지 못한 렌더 예외가 화면 전체를 백지로 만들지 않도록 안내 화면과 새로고침 버튼을 보여 준다.
import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // 학번·성적 등 개인정보를 남기지 않고 오류 이름·메시지·컴포넌트 위치만 기록한다.
    console.error('render error', error.name, error.message);
    if (info.componentStack) console.error(info.componentStack);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="flex min-h-dvh items-center justify-center bg-page px-4 py-10">
        <section
          role="alert"
          className="w-full max-w-md rounded-2xl border border-line bg-white p-6 text-center shadow-card"
        >
          <h1 className="text-lg font-bold tracking-tight text-foreground">
            화면을 불러오는 중 문제가 생겼어요
          </h1>
          <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">
            예상하지 못한 오류로 화면이 멈췄어요. 새로고침하면 대부분 다시 이용할 수 있어요.
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={() => location.reload()}
              className="inline-flex h-10 items-center justify-center rounded-xl bg-brand px-4 text-sm font-semibold text-white transition hover:bg-brand-d"
            >
              새로고침
            </button>
            <button
              type="button"
              onClick={() => { location.hash = '#/'; location.reload(); }}
              className="inline-flex h-10 items-center justify-center rounded-xl border border-line bg-white px-4 text-sm font-semibold text-foreground transition hover:bg-muted"
            >
              홈으로 이동
            </button>
          </div>
        </section>
      </div>
    );
  }
}
