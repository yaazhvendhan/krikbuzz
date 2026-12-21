import { healthResponseSchema } from '@krikbuzz/shared';
import { useEffect, useState } from 'react';

type ApiStatus = 'checking' | 'ok' | 'error';

export function App() {
  const [apiStatus, setApiStatus] = useState<ApiStatus>('checking');

  useEffect(() => {
    const controller = new AbortController();

    fetch('/api/health', { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const data: unknown = await res.json();
        const parsed = healthResponseSchema.safeParse(data);
        setApiStatus(parsed.success ? 'ok' : 'error');
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        setApiStatus('error');
      });

    return () => {
      controller.abort();
    };
  }, []);

  const badgeStyles =
    apiStatus === 'ok'
      ? 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/30'
      : apiStatus === 'checking'
        ? 'bg-amber-500/15 text-amber-300 ring-amber-500/30'
        : 'bg-rose-500/15 text-rose-300 ring-rose-500/30';

  const badgeLabel =
    apiStatus === 'ok'
      ? 'API Online'
      : apiStatus === 'checking'
        ? 'Checking API...'
        : 'API Unreachable';

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-6 py-12 text-center">
      <h1 className="text-3xl font-bold tracking-tight text-white">Krikbuzz Live</h1>
      <p className="mt-2 text-sm text-slate-400">Real-time cricket match centre scaffold.</p>
      <div
        role="status"
        aria-live="polite"
        className={`mt-6 inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-medium ring-1 ring-inset ${badgeStyles}`}
      >
        <span className="h-2 w-2 rounded-full bg-current" aria-hidden="true" />
        {badgeLabel}
      </div>
    </main>
  );
}
