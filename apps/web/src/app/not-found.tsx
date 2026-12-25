import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mesh grid min-h-screen place-items-center px-4 py-10">
      <section className="w-full max-w-md rounded-2xl border border-line bg-white p-6 text-center shadow-[0_8px_30px_rgba(15,23,42,.06)]">
        <p className="mono text-sm font-semibold text-cobalt">404</p>
        <h1 className="mt-1 text-lg font-semibold text-ink">Page not found</h1>
        <p className="mt-2 text-sm text-muted">The page you asked for does not exist or has moved.</p>
        <div className="mt-5 flex justify-center gap-2">
          <Link href="/" className="rounded-lg bg-cobalt px-4 py-2 text-sm font-medium text-white hover:bg-[#1e40af]">Home</Link>
          <Link href="/app" className="rounded-lg border border-line bg-white px-4 py-2 text-sm font-medium text-ink hover:bg-canvas">Go to console</Link>
        </div>
      </section>
    </main>
  );
}
