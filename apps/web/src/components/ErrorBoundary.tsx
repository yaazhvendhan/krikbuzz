import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public override state: ErrorBoundaryState = { hasError: false };

  public static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  public override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Uncaught UI error:', error, info.componentStack);
  }

  private readonly handleReload = (): void => {
    window.location.reload();
  };

  public override render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#F2F4F7] p-6 text-[#111827]">
          <div className="w-full max-w-sm rounded-lg border border-[#E2E8F0] bg-white p-6 text-center">
            <h1 className="text-base font-bold text-[#111827]">Something went wrong</h1>
            <p className="mt-2 text-sm text-[#52606D]">
              The match centre hit an unexpected error. Reload to reconnect to the live feed.
            </p>
            <button
              type="button"
              onClick={this.handleReload}
              className="mt-4 inline-flex items-center justify-center rounded-md bg-[#009270] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[#007A5E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009270] focus-visible:ring-offset-2"
            >
              Reload match centre
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
