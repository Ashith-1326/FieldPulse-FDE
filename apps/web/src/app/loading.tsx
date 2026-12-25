export default function Loading() {
  return (
    <main className="mesh grid min-h-screen place-items-center px-4" aria-busy="true">
      <div className="w-full max-w-md space-y-2" aria-label="Loading">
        <div className="h-9 animate-pulse rounded-lg bg-slate-200/70" />
        <div className="h-9 animate-pulse rounded-lg bg-slate-200/70" />
        <div className="h-9 w-2/3 animate-pulse rounded-lg bg-slate-200/70" />
      </div>
    </main>
  );
}
