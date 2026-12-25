export const fmtDate = (s: string | null | undefined) =>
  s ? new Date(s).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
export const fmtDay = (s: string | null | undefined) =>
  s ? new Date(s).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "—";
export function ago(s: string | null | undefined): string {
  if (!s) return "never";
  const d = Date.now() - new Date(s).getTime();
  if (d < 60_000) return "just now";
  if (d < 3_600_000) return `${Math.floor(d / 60_000)}m ago`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)}h ago`;
  return `${Math.floor(d / 86_400_000)}d ago`;
}
export const num = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 2 });
export const pct = (n: number) => `${n.toFixed(2)}%`;
export const usd = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export function countdown(deadline: string | null, now: number): { label: string; overdue: boolean } {
  if (!deadline) return { label: "no deadline", overdue: false };
  const d = new Date(deadline).getTime() - now;
  const abs = Math.abs(d);
  const h = Math.floor(abs / 3_600_000), m = Math.floor((abs % 3_600_000) / 60_000), s = Math.floor((abs % 60_000) / 1000);
  const core = h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${s}s` : `${s}s`;
  return d >= 0 ? { label: `${core} left`, overdue: false } : { label: `${core} overdue`, overdue: true };
}
