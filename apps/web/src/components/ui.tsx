"use client";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { errMsg } from "@/lib/api";
import type { TelemetryPoint } from "@/lib/types";

export const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(" ");

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cx("rounded-2xl border border-line bg-card shadow-[0_1px_2px_rgba(15,23,42,.04)]", className)}>{children}</section>;
}
export function CardHead({ title, sub, action }: { title: string; sub?: string; action?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
      <div><h2 className="text-sm font-semibold text-ink">{title}</h2>{sub && <p className="mt-0.5 text-xs text-muted">{sub}</p>}</div>
      {action}
    </header>
  );
}
const tones: Record<string, string> = {
  healthy: "bg-emerald/10 text-emerald", PROMOTED: "bg-emerald/10 text-emerald", paid: "bg-emerald/10 text-emerald", resolved: "bg-emerald/10 text-emerald",
  degraded: "bg-amber/10 text-amber", VERIFYING: "bg-amber/10 text-amber", acknowledged: "bg-amber/10 text-amber", open: "bg-amber/10 text-amber",
  down: "bg-rose/10 text-rose", FAILED: "bg-rose/10 text-rose", sev1: "bg-rose/10 text-rose",
  sev2: "bg-amber/10 text-amber", ROLLED_BACK: "bg-rose/10 text-rose",
  DRAFT: "bg-cobalt/10 text-cobalt", AUDITED: "bg-violet/10 text-violet", sev3: "bg-cobalt/10 text-cobalt",
  unknown: "bg-slate-100 text-muted", sev4: "bg-slate-100 text-muted", void: "bg-slate-100 text-muted",
  production: "bg-violet/10 text-violet", staging: "bg-slate-100 text-muted", sandbox: "bg-amber/10 text-amber",
};
export function Badge({ value, label }: { value: string; label?: string }) {
  return <span className={cx("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap", tones[value] ?? "bg-slate-100 text-muted")}>
    <span className="h-1.5 w-1.5 rounded-full bg-current" />{label ?? value.replaceAll("_", " ").toLowerCase()}
  </span>;
}
export function Btn({ children, onClick, variant = "primary", disabled, type = "button", className }: {
  children: ReactNode; onClick?: () => void; variant?: "primary" | "ghost" | "danger" | "soft"; disabled?: boolean; type?: "button" | "submit"; className?: string;
}) {
  const v = { primary: "bg-cobalt text-white hover:bg-[#1d4ed8]", ghost: "border border-line bg-white text-ink hover:bg-canvas",
    danger: "bg-rose text-white hover:bg-[#be123c]", soft: "bg-cobalt/10 text-cobalt hover:bg-cobalt/15" }[variant];
  return <button type={type} disabled={disabled} onClick={onClick}
    className={cx("inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50", v, className)}>{children}</button>;
}
export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return <label className="block"><span className="mb-1 block text-xs font-medium text-ink">{label}</span>{children}
    {hint && <span className="mt-1 block text-[11px] text-muted">{hint}</span>}</label>;
}
export const inputCls = "w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink placeholder:text-slate-400";
export function ErrorBox({ error, retry }: { error: unknown; retry?: () => void }) {
  return <div role="alert" className="rounded-xl border border-rose/25 bg-rose/5 px-4 py-3 text-sm text-rose">
    <p className="font-medium">Could not load this data</p><p className="mt-0.5 text-[13px]">{errMsg(error)}</p>
    {retry && <Btn variant="ghost" className="mt-2" onClick={retry}>Retry</Btn>}</div>;
}
export function Empty({ title, sub, action }: { title: string; sub: string; action?: ReactNode }) {
  return <div className="mesh rounded-xl px-5 py-10 text-center">
    <p className="text-sm font-semibold text-ink">{title}</p><p className="mx-auto mt-1 max-w-sm text-[13px] text-muted">{sub}</p>
    {action && <div className="mt-4">{action}</div>}</div>;
}
export function Skeleton({ rows = 4 }: { rows?: number }) {
  return <div aria-label="Loading" className="space-y-2 p-5">{Array.from({ length: rows }).map((_, i) =>
    <div key={i} className="h-9 animate-pulse rounded-lg bg-slate-100" />)}</div>;
}
export function Counter({ value, decimals = 0, suffix = "" }: { value: number; decimals?: number; suffix?: string }) {
  const reduce = useReducedMotion();
  const [display, setDisplay] = useState(reduce ? value : 0);
  const from = useRef(0);
  useEffect(() => {
    if (reduce) { setDisplay(value); return; }
    const start = performance.now(), origin = from.current, dur = 700;
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / dur), eased = 1 - Math.pow(1 - p, 3);
      setDisplay(origin + (value - origin) * eased);
      if (p < 1) raf = requestAnimationFrame(tick); else from.current = value;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, reduce]);
  return <span className="tnum">{display.toLocaleString("en-IN", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}{suffix}</span>;
}
export function Meter({ used, quota, label }: { used: number; quota: number; label: string }) {
  const r = quota > 0 ? used / quota : 0;
  const color = r >= 1 ? "#e11d48" : r >= 0.8 ? "#d97706" : "#2563eb";
  return <div>
    <div className="flex justify-between text-xs"><span className="font-medium text-ink">{label}</span>
      <span className="mono text-muted">{used.toLocaleString("en-IN")} / {quota.toLocaleString("en-IN")}</span></div>
    <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={Math.round(r * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <motion.div className="h-full rounded-full" style={{ background: color }} initial={{ width: 0 }}
        animate={{ width: `${Math.min(100, r * 100)}%` }} transition={{ duration: 0.6, ease: "easeOut" }} />
    </div>
    {r >= 1 && <p className="mt-1 text-[11px] font-medium text-rose">Quota reached — new resources are plan-gated.</p>}
  </div>;
}
export function Sparkline({ series, height = 72 }: { series: TelemetryPoint[]; height?: number }) {
  if (!series.length) return <Empty title="No telemetry yet" sub="Events will chart here once environments start reporting heartbeats and metrics." />;
  const w = 720, h = height, pad = 6;
  const max = Math.max(1, ...series.map((p) => p.events));
  const pts = (get: (p: TelemetryPoint) => number, m: number) =>
    series.map((p, i) => `${pad + (i / Math.max(1, series.length - 1)) * (w - pad * 2)},${h - pad - (get(p) / m) * (h - pad * 2)}`).join(" ");
  const area = `${pad},${h - pad} ${pts((p) => p.events, max)} ${w - pad},${h - pad}`;
  const totalErrors = series.reduce((a, p) => a + p.errors, 0);
  const avgLat = series.reduce((a, p) => a + p.avg_latency_ms, 0) / series.length;
  return <div>
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full" style={{ height }} role="img"
      aria-label={`Telemetry chart: ${series.reduce((a, p) => a + p.events, 0)} events, ${totalErrors} errors`}>
      <polygon points={area} fill="rgba(37,99,235,.10)" />
      <polyline points={pts((p) => p.events, max)} fill="none" stroke="#2563eb" strokeWidth="2" strokeLinejoin="round" />
      <polyline points={pts((p) => p.errors, max)} fill="none" stroke="#e11d48" strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
    <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-muted">
      <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-cobalt" />Events</span>
      <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-rose" />Errors ({totalErrors.toLocaleString("en-IN")})</span>
      <span className="mono">avg latency {avgLat.toFixed(0)} ms</span>
    </div>
  </div>;
}
export function Drawer({ open, onClose, title, sub, children }: { open: boolean; onClose: () => void; title: string; sub?: string; children: ReactNode }) {
  const reduce = useReducedMotion();
  useEffect(() => {
    const fn = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    if (open) window.addEventListener("keydown", fn);
    return () => window.removeEventListener("keydown", fn);
  }, [open, onClose]);
  return <AnimatePresence>{open && <>
    <motion.div className="fixed inset-0 z-40 bg-ink/30" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
    <motion.aside role="dialog" aria-label={title} className="fixed inset-y-0 right-0 z-50 flex w-full max-w-xl flex-col bg-white shadow-2xl"
      initial={{ x: reduce ? 0 : "100%" }} animate={{ x: 0 }} exit={{ x: reduce ? 0 : "100%" }}
      transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 320, damping: 34 }}>
      <header className="flex items-start justify-between border-b border-line px-5 py-4">
        <div><h2 className="text-base font-semibold text-ink">{title}</h2>{sub && <p className="mt-0.5 text-xs text-muted">{sub}</p>}</div>
        <button onClick={onClose} aria-label="Close panel" className="rounded-lg border border-line px-2 py-1 text-sm text-muted hover:bg-canvas">✕</button>
      </header>
      <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
    </motion.aside></>}</AnimatePresence>;
}
export function Modal({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const reduce = useReducedMotion();
  return <AnimatePresence>{open && <>
    <motion.div className="fixed inset-0 z-50 bg-ink/35" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
    <div className="fixed inset-0 z-[60] grid place-items-center p-4 pointer-events-none">
      <motion.div role="dialog" aria-modal="true" aria-label={title} className="pointer-events-auto w-full max-w-md rounded-2xl border border-line bg-white p-5 shadow-2xl"
        initial={{ opacity: 0, scale: reduce ? 1 : 0.97, y: reduce ? 0 : 8 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0 }}
        transition={{ duration: reduce ? 0 : 0.18 }}>
        <h2 className="text-base font-semibold text-ink">{title}</h2>
        <div className="mt-3">{children}</div>
      </motion.div>
    </div></>}</AnimatePresence>;
}
/** Approval checkpoint: explicit confirm checkbox + required reason. */
export function ConfirmReasonModal({ open, title, body, actionLabel, danger, busy, error, onClose, onConfirm }: {
  open: boolean; title: string; body: string; actionLabel: string; danger?: boolean; busy?: boolean; error?: string | null;
  onClose: () => void; onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState(""); const [checked, setChecked] = useState(false);
  useEffect(() => { if (open) { setReason(""); setChecked(false); } }, [open]);
  return <Modal open={open} onClose={onClose} title={title}>
    <p className="text-sm text-muted">{body}</p>
    <div className="mt-4 space-y-3">
      <Field label="Reason (recorded in the audit trail)">
        <textarea className={inputCls} rows={3} value={reason} onChange={(e) => setReason(e.target.value)}
          placeholder="Why is this change safe to proceed?" autoFocus /></Field>
      <label className="flex items-start gap-2 text-sm text-ink">
        <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[#2563eb]" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
        I confirm this action and understand it is recorded with my identity.</label>
      {error && <p role="alert" className="rounded-lg bg-rose/5 px-3 py-2 text-[13px] text-rose">{error}</p>}
      <div className="flex justify-end gap-2 pt-1">
        <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
        <Btn variant={danger ? "danger" : "primary"} disabled={!checked || !reason.trim() || busy}
          onClick={() => onConfirm(reason.trim())}>{busy ? "Working…" : actionLabel}</Btn>
      </div>
    </div>
  </Modal>;
}
export function ConfirmModal({ open, title, body, actionLabel, danger, busy, error, onClose, onConfirm }: {
  open: boolean; title: string; body: string; actionLabel: string; danger?: boolean; busy?: boolean; error?: string | null;
  onClose: () => void; onConfirm: () => void;
}) {
  const [checked, setChecked] = useState(false);
  useEffect(() => { if (open) setChecked(false); }, [open]);
  return <Modal open={open} onClose={onClose} title={title}>
    <p className="text-sm text-muted">{body}</p>
    <label className="mt-4 flex items-start gap-2 text-sm text-ink">
      <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[#2563eb]" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
      I confirm this action.</label>
    {error && <p role="alert" className="mt-3 rounded-lg bg-rose/5 px-3 py-2 text-[13px] text-rose">{error}</p>}
    <div className="mt-4 flex justify-end gap-2">
      <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
      <Btn variant={danger ? "danger" : "primary"} disabled={!checked || busy} onClick={onConfirm}>{busy ? "Working…" : actionLabel}</Btn>
    </div>
  </Modal>;
}
export const tableCls = "w-full text-left text-[13px]";
export const thCls = "px-4 py-2.5 text-[11px] font-medium tracking-wide text-muted uppercase";
export const tdCls = "px-4 py-3 align-middle";
