/** India-first formatting: en-IN grouping, ₹ INR, IST (Asia/Kolkata) times. */
const IST = "Asia/Kolkata";
const valid = (s: string | null | undefined): Date | null => {
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
};
export const fmtDate = (s: string | null | undefined) => {
  const d = valid(s);
  return d ? d.toLocaleString("en-IN", { timeZone: IST, month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: true }) + " IST" : "—";
};
export const fmtDay = (s: string | null | undefined) => {
  const d = valid(s);
  return d ? d.toLocaleDateString("en-IN", { timeZone: IST, year: "numeric", month: "short", day: "numeric" }) : "—";
};
export function ago(s: string | null | undefined): string {
  const t = valid(s);
  if (!t) return "never";
  const d = Date.now() - t.getTime();
  if (d < 60_000) return "just now";
  if (d < 3_600_000) return `${Math.floor(d / 60_000)}m ago`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)}h ago`;
  return `${Math.floor(d / 86_400_000)}d ago`;
}
export const num = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 2 });
export const pct = (n: number) => `${n.toFixed(2)}%`;
export const inr = (rupees: number) =>
  "₹" + rupees.toLocaleString("en-IN", { minimumFractionDigits: Number.isInteger(rupees) ? 0 : 2, maximumFractionDigits: 2 });
export const inrPaise = (paise: number) => inr(paise / 100);
export function countdown(deadline: string | null, now: number): { label: string; overdue: boolean } {
  const end = valid(deadline);
  if (!end) return { label: "no deadline", overdue: false };
  const d = end.getTime() - now;
  const abs = Math.abs(d);
  const h = Math.floor(abs / 3_600_000), m = Math.floor((abs % 3_600_000) / 60_000), s = Math.floor((abs % 60_000) / 1000);
  const core = h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${s}s` : `${s}s`;
  return d >= 0 ? { label: `${core} left`, overdue: false } : { label: `${core} overdue`, overdue: true };
}
