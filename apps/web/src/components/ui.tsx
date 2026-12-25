"use client";
import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { errMsg } from "@/lib/api";
import { useMotion } from "./motion";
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
  degraded: "bg-amber/10 text-[#92400e]", VERIFYING: "bg-amber/10 text-[#92400e]", acknowledged: "bg-amber/10 text-[#92400e]", open: "bg-amber/10 text-[#92400e]",
  down: "bg-rose/10 text-rose", FAILED: "bg-rose/10 text-rose", sev1: "bg-rose/10 text-rose",
  sev2: "bg-amber/10 text-[#92400e]", ROLLED_BACK: "bg-rose/10 text-rose",
  DRAFT: "bg-cobalt/10 text-cobalt", AUDITED: "bg-violet/10 text-violet", sev3: "bg-cobalt/10 text-cobalt",
  unknown: "bg-slate-100 text-muted", sev4: "bg-slate-100 text-muted", void: "bg-slate-100 text-muted",
  production: "bg-violet/10 text-violet", staging: "bg-slate-100 text-muted", sandbox: "bg-amber/10 text-[#92400e]",
};
export function Badge({ value, label, layoutId }: { value: string; label?: string; layoutId?: string }) {
  const { reduced, spring } = useMotion();
  return <motion.span layoutId={layoutId} transition={reduced ? { duration: 0 } : spring}
    className={cx("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap", tones[value] ?? "bg-slate-100 text-muted")}>
    <span className="h-1.5 w-1.5 rounded-full bg-current" />{label ?? value.replaceAll("_", " ").toLowerCase()}
  </motion.span>;
}
export function Btn({ children, onClick, variant = "primary", disabled, type = "button", className }: {
  children: ReactNode; onClick?: () => void; variant?: "primary" | "ghost" | "danger" | "soft"; disabled?: boolean; type?: "button" | "submit"; className?: string;
}) {
  const v = { primary: "bg-cobalt text-white hover:bg-[#1e40af]", ghost: "border border-line bg-white text-ink hover:bg-canvas",
    danger: "bg-rose text-white hover:bg-[#9f1239]", soft: "bg-cobalt/10 text-cobalt hover:bg-cobalt/15" }[variant];
  const { reduced } = useMotion();
  return <motion.button type={type} disabled={disabled} onClick={onClick}
    whileTap={reduced || disabled ? undefined : { scale: 0.98 }}
    whileHover={reduced || disabled ? undefined : { scale: 1.015 }}
    transition={{ type: "spring", stiffness: 520, damping: 30 }}
    className={cx("inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50", v, className)}>{children}</motion.button>;
}
export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return <label className="block"><span className="mb-1 block text-xs font-medium text-ink">{label}</span>{children}
    {hint && <span className="mt-1 block text-[11px] text-muted">{hint}</span>}</label>;
}
export const inputCls = "w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink placeholder:text-slate-500";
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
export function Counter({ value, decimals = 0, suffix = "", prefix = "" }: { value: number; decimals?: number; suffix?: string; prefix?: string }) {
  const { reduced: reduce, dur } = useMotion();
  const [display, setDisplay] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    if (reduce) { setDisplay(value); return; }
    const start = performance.now(), origin = from.current, durMs = dur(0.7) * 1000;
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / Math.max(1, durMs)), eased = 1 - Math.pow(1 - p, 3);
      setDisplay(origin + (value - origin) * eased);
      if (p < 1) raf = requestAnimationFrame(tick); else from.current = value;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, reduce, dur]);
  return <span className="tnum">{prefix}{display.toLocaleString("en-IN", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}{suffix}</span>;
}
export function Meter({ used, quota, label }: { used: number; quota: number; label: string }) {
  const { dur } = useMotion();
  const r = quota > 0 ? used / quota : 0;
  const color = r >= 1 ? "#be123c" : r >= 0.8 ? "#b45309" : "#1d4ed8";
  return <div>
    <div className="flex justify-between text-xs"><span className="font-medium text-ink">{label}</span>
      <span className="mono text-muted">{used.toLocaleString("en-IN")} / {quota.toLocaleString("en-IN")}</span></div>
    <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={Math.round(r * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <motion.div className="h-full w-full origin-left rounded-full" style={{ background: color }}
        initial={{ scaleX: 0 }} animate={{ scaleX: Math.min(1, r) }}
        transition={{ duration: dur(0.65), ease: [0.22, 1, 0.36, 1] }} />
    </div>
    {r >= 1 && <p className="mt-1 text-[11px] font-medium text-rose">Quota reached — new resources are plan-gated.</p>}
  </div>;
}
export function Sparkline({ series, height = 72 }: { series: TelemetryPoint[]; height?: number }) {
  const { reduced, dur } = useMotion();
  const [hover, setHover] = useState<number | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const raf = useRef(0);
  if (!series.length) return <Empty title="No telemetry yet" sub="Events will chart here once environments start reporting heartbeats and metrics." />;
  const w = 720, h = height, pad = 6;
  const max = Math.max(1, ...series.map((pt) => pt.events));
  const X = (i: number) => pad + (i / Math.max(1, series.length - 1)) * (w - pad * 2);
  const Y = (v: number, m: number) => h - pad - (v / m) * (h - pad * 2);
  const line = (get: (pt: TelemetryPoint) => number, m: number) =>
    series.map((pt, i) => `${i === 0 ? "M" : "L"}${X(i).toFixed(1)},${Y(get(pt), m).toFixed(1)}`).join(" ");
  const area = `${line((pt) => pt.events, max)} L${w - pad},${h - pad} L${pad},${h - pad} Z`;
  const totalErrors = series.reduce((a, pt) => a + pt.errors, 0);
  const avgLat = series.reduce((a, pt) => a + pt.avg_latency_ms, 0) / series.length;
  const onMove = (e: React.MouseEvent) => {
    const el = wrapRef.current; if (!el) return;
    const clientX = e.clientX;
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      const r = el.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
      setHover(Math.round(frac * (series.length - 1))); // magnetic snap to nearest point
    });
  };
  const hp = hover != null ? series[hover] : null;
  return <div>
    <div ref={wrapRef} className="relative" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full" style={{ height }} role="img"
        aria-label={`Telemetry chart: ${series.reduce((a, pt) => a + pt.events, 0)} events, ${totalErrors} errors`}>
        <motion.path d={area} fill="rgba(37,99,235,.10)" initial={{ opacity: 0 }} whileInView={{ opacity: 1 }}
          viewport={{ once: true }} transition={{ duration: dur(0.6), delay: dur(0.25) }} />
        <motion.path d={line((pt) => pt.events, max)} fill="none" stroke="#2563eb" strokeWidth="2" strokeLinejoin="round"
          initial={{ pathLength: reduced ? 1 : 0 }} whileInView={{ pathLength: 1 }} viewport={{ once: true }}
          transition={{ duration: dur(0.9), ease: "easeOut" }} />
        <motion.path d={line((pt) => pt.errors, max)} fill="none" stroke="#e11d48" strokeWidth="1.6" strokeLinejoin="round"
          initial={{ pathLength: reduced ? 1 : 0 }} whileInView={{ pathLength: 1 }} viewport={{ once: true }}
          transition={{ duration: dur(0.9), delay: dur(0.15), ease: "easeOut" }} />
        {hp && hover != null && <>
          <line x1={X(hover)} y1={pad} x2={X(hover)} y2={h - pad} stroke="#94a3b8" strokeDasharray="3 3" />
          <motion.circle cx={X(hover)} cy={Y(hp.events, max)} r="4" fill="#2563eb" stroke="#fff" strokeWidth="1.6"
            initial={{ scale: 0.4 }} animate={{ scale: 1 }} style={{ originX: `${X(hover)}px`, originY: `${Y(hp.events, max)}px` }} />
        </>}
      </svg>
      {hp && hover != null && (
        <div className="mono pointer-events-none absolute -top-1 z-10 -translate-x-1/2 rounded-lg border border-line bg-white px-2 py-1 text-[11px] whitespace-nowrap text-ink shadow-md"
          style={{ left: `clamp(76px, ${(X(hover) / w) * 100}%, calc(100% - 76px))` }}>
          {hp.events.toLocaleString("en-IN")} events · {hp.errors} errors · {hp.avg_latency_ms.toFixed(0)} ms
        </div>
      )}
    </div>
    <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-muted">
      <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-cobalt" />Events</span>
      <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-rose" />Errors ({totalErrors.toLocaleString("en-IN")})</span>
      <span className="mono">avg latency {avgLat.toFixed(0)} ms</span>
    </div>
  </div>;
}
export function Drawer({ open, onClose, title, sub, children, morphId }: { open: boolean; onClose: () => void; title: string; sub?: string; children: ReactNode; morphId?: string }) {
  const { reduced: reduce, spring } = useMotion();
  useEffect(() => {
    if (!open) return;
    const fn = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", fn);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", fn); document.body.style.overflow = prev; };
  }, [open, onClose]);
  return <AnimatePresence>{open && <>
    <motion.div className="fixed inset-0 z-40 bg-ink/30" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
    <motion.aside role="dialog" aria-modal="true" aria-label={title} className="fixed inset-y-0 right-0 z-50 flex w-full max-w-xl flex-col bg-white shadow-2xl"
      initial={{ x: reduce ? 0 : "100%" }} animate={{ x: 0 }} exit={{ x: reduce ? 0 : "100%" }}
      transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 320, damping: 34 }}>
      <header className="flex items-start justify-between border-b border-line px-5 py-4">
        <div>
          {morphId
            ? <motion.h2 layoutId={morphId} transition={reduce ? { duration: 0 } : spring}
                className="text-base font-semibold text-ink">{title}</motion.h2>
            : <h2 className="text-base font-semibold text-ink">{title}</h2>}
          {sub && <p className="mt-0.5 text-xs text-muted">{sub}</p>}
        </div>
        <motion.button onClick={onClose} aria-label="Close panel" whileTap={reduce ? undefined : { scale: 0.92 }}
          className="rounded-lg border border-line px-2 py-1 text-sm text-muted hover:bg-canvas">✕</motion.button>
      </header>
      <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
    </motion.aside></>}</AnimatePresence>;
}
export function Modal({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const { reduced: reduce, amp, dur } = useMotion();
  useEffect(() => {
    if (!open) return;
    const fn = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", fn);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", fn); document.body.style.overflow = prev; };
  }, [open, onClose]);
  return <AnimatePresence>{open && <>
    <motion.div className="fixed inset-0 z-50 bg-ink/35" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
    <div className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto p-4 pointer-events-none">
      <motion.div role="dialog" aria-modal="true" aria-label={title} className="pointer-events-auto w-full max-w-md rounded-2xl border border-line bg-white p-5 shadow-2xl"
        initial={{ opacity: 0, scale: reduce ? 1 : 1 - 0.03 * amp, y: reduce ? 0 : 8 * amp }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: reduce ? 1 : 0.98 }}
        transition={{ duration: dur(0.18) }}>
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
