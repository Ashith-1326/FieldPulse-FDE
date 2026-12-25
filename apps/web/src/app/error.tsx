"use client";
import { useEffect } from "react";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <main className="mesh grid min-h-screen place-items-center px-4 py-10">
      <section role="alert" className="w-full max-w-md rounded-2xl border border-line bg-white p-6 text-center shadow-[0_8px_30px_rgba(15,23,42,.06)]">
        <h1 className="text-lg font-semibold text-ink">Something went wrong</h1>
        <p className="mt-2 text-sm text-muted">
          This page failed to render. Your data is safe on the server — retry, or head back to the console.
        </p>
        {error.digest && <p className="mono mt-2 text-[11px] text-muted">Reference {error.digest}</p>}
        <div className="mt-5 flex justify-center gap-2">
          <button onClick={reset} className="rounded-lg bg-cobalt px-4 py-2 text-sm font-medium text-white hover:bg-[#1e40af]">Retry</button>
          <a href="/app" className="rounded-lg border border-line bg-white px-4 py-2 text-sm font-medium text-ink hover:bg-canvas">Go to console</a>
        </div>
      </section>
    </main>
  );
}
