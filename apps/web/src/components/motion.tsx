"use client";
/** App-wide motion continuity engine.
 * One provider at the root: MotionConfig + LayoutGroup + intensity context.
 * Intensity scales duration/amplitude; Reduced (or prefers-reduced-motion)
 * disables ambient drift, magnetic/press physics and travelling tokens.
 * Only transform / opacity / clip-path (+ SVG pathLength) are animated. */
import { LayoutGroup, MotionConfig, motion, useReducedMotion } from "framer-motion";
import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
  type CSSProperties, type MouseEvent, type ReactNode,
} from "react";

export type MotionIntensity = "full" | "balanced" | "reduced";
const STORAGE_KEY = "fieldpulse.motion.v1";

interface MotionCtx {
  intensity: MotionIntensity;
  setIntensity: (i: MotionIntensity) => void;
  /** true when motion should be effectively off */
  reduced: boolean;
  /** amplitude multiplier: full 1, balanced 0.55, reduced 0 */
  amp: number;
  /** scale a base duration (seconds) for the current intensity */
  dur: (base: number) => number;
  spring: { type: "spring"; stiffness: number; damping: number };
}
const Ctx = createContext<MotionCtx>({
  intensity: "full", setIntensity: () => {}, reduced: false, amp: 1,
  dur: (b) => b, spring: { type: "spring", stiffness: 420, damping: 36 },
});
export const useMotion = () => useContext(Ctx);

export function MotionEngineProvider({ children }: { children: ReactNode }) {
  const prefersReduced = useReducedMotion();
  const [intensity, setIntensityState] = useState<MotionIntensity>("full");
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    let stored: string | null = null;
    try { stored = localStorage.getItem(STORAGE_KEY); } catch { /* private mode */ }
    if (stored === "full" || stored === "balanced" || stored === "reduced") setIntensityState(stored);
    else if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) setIntensityState("reduced");
    setHydrated(true);
  }, []);
  const setIntensity = useCallback((i: MotionIntensity) => {
    setIntensityState(i);
    try { localStorage.setItem(STORAGE_KEY, i); } catch { /* ignore */ }
  }, []);
  const value = useMemo<MotionCtx>(() => {
    const reduced = intensity === "reduced" || (hydrated && !!prefersReduced);
    const amp = reduced ? 0 : intensity === "balanced" ? 0.55 : 1;
    return {
      intensity, setIntensity, reduced, amp,
      dur: (base) => (reduced ? 0 : intensity === "balanced" ? base * 0.7 : base),
      spring: { type: "spring", stiffness: intensity === "balanced" ? 320 : 420, damping: 36 },
    };
  }, [intensity, setIntensity, prefersReduced, hydrated]);
  return (
    <Ctx.Provider value={value}>
      <MotionConfig reducedMotion="user">
        <LayoutGroup id="fieldpulse">
          <div data-motion={hydrated ? intensity : "full"}>{children}</div>
        </LayoutGroup>
      </MotionConfig>
    </Ctx.Provider>
  );
}

/** Segmented control with a shared layoutId pill. */
export function Segmented<T extends string>({ id, options, value, onChange, label, size = "sm" }: {
  id: string; options: { value: T; label: string }[]; value: T;
  onChange: (v: T) => void; label: string; size?: "sm" | "xs";
}) {
  const { reduced, spring } = useMotion();
  return (
    <div role="group" aria-label={label}
      className="inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-full border border-line bg-white p-0.5">
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button key={o.value} type="button" aria-pressed={active} onClick={() => onChange(o.value)}
            className={`relative rounded-full font-medium whitespace-nowrap transition-colors ${size === "xs" ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-1 text-xs"} ${active ? "text-cobalt" : "text-muted hover:text-ink"}`}>
            {active && <motion.span layoutId={`seg-${id}`} className="absolute inset-0 rounded-full bg-cobalt/10"
              transition={reduced ? { duration: 0 } : spring} />}
            <span className="relative">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function MotionToggle() {
  const { intensity, setIntensity } = useMotion();
  return (
    <div className="hidden items-center gap-2 md:flex" title="Motion intensity">
      <span className="text-[11px] text-muted">Motion</span>
      <Segmented id="motion-intensity" label="Motion intensity" size="xs" value={intensity} onChange={setIntensity}
        options={[{ value: "full", label: "Full" }, { value: "balanced", label: "Balanced" }, { value: "reduced", label: "Reduced" }]} />
    </div>
  );
}

/** Ambient telemetry aurora behind the app shell. Static-blur blobs moved by
 * transform keyframes only; hue family shifts with the active route. */
const AURORA: Record<string, [string, string, string]> = {
  incidents: ["rgba(217,119,6,.16)", "rgba(225,29,72,.10)", "rgba(37,99,235,.10)"],
  deployments: ["rgba(225,29,72,.10)", "rgba(124,58,237,.12)", "rgba(37,99,235,.12)"],
  billing: ["rgba(5,150,105,.13)", "rgba(37,99,235,.11)", "rgba(124,58,237,.08)"],
  audit: ["rgba(124,58,237,.13)", "rgba(37,99,235,.10)", "rgba(5,150,105,.08)"],
  calm: ["rgba(37,99,235,.13)", "rgba(124,58,237,.10)", "rgba(5,150,105,.10)"],
};
export function AmbientAurora({ pathname }: { pathname: string }) {
  const { intensity, reduced } = useMotion();
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const fn = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", fn);
    return () => document.removeEventListener("visibilitychange", fn);
  }, []);
  const key = pathname.includes("/incidents") ? "incidents"
    : pathname.includes("/deployments") ? "deployments"
    : pathname.includes("/billing") ? "billing"
    : pathname.includes("/audit") ? "audit" : "calm";
  const [a, b, c] = AURORA[key] ?? AURORA.calm!;
  const play = reduced || !visible ? "paused" : "running";
  const slow = intensity === "balanced" ? 1.8 : 1;
  const blob = (bg: string, secs: number): CSSProperties => ({
    background: `radial-gradient(closest-side, ${bg}, transparent)`,
    animation: `fp-drift ${secs * slow}s ease-in-out infinite alternate`,
    animationPlayState: play, willChange: "transform",
  });
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 overflow-hidden" style={{ zIndex: 0 }}>
      <div className="absolute -top-40 -left-32 h-[480px] w-[640px] rounded-full" style={blob(a, 26)} />
      <div className="absolute -top-32 right-[-160px] h-[440px] w-[600px] rounded-full" style={blob(b, 32)} />
      <div className="absolute right-[18%] -bottom-56 h-[420px] w-[560px] rounded-full" style={blob(c, 38)} />
    </div>
  );
}

/** rAF-throttled cursor spotlight: writes --mx/--my custom properties only. */
export function useSpotlight<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const raf = useRef(0);
  const { reduced } = useMotion();
  const onMouseMove = useCallback((e: MouseEvent<T>) => {
    if (reduced) return;
    const el = ref.current; if (!el) return;
    const { clientX, clientY } = e;
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      const r = el.getBoundingClientRect();
      el.style.setProperty("--mx", `${clientX - r.left}px`);
      el.style.setProperty("--my", `${clientY - r.top}px`);
    });
  }, [reduced]);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  return { ref, onMouseMove };
}

const STATUS_COLOR: Record<string, string> = {
  healthy: "#059669", degraded: "#d97706", down: "#e11d48", unknown: "#94a3b8",
};
/** Heartbeat ring: SVG stroke pulse, faster when degraded, still when down/reduced. */
export function HeartbeatRing({ status, size = 18 }: { status: string; size?: number }) {
  const { reduced } = useMotion();
  const color = STATUS_COLOR[status] ?? STATUS_COLOR.unknown;
  const period = status === "degraded" ? 1.1 : 2.2;
  const animate = !reduced && status !== "down" && status !== "unknown";
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="shrink-0">
      <circle cx="12" cy="12" r="3.2" fill={color} />
      {animate && [0, 0.5].map((delay) => (
        <motion.circle key={delay} cx="12" cy="12" r="5" fill="none" stroke={color} strokeWidth="1.6"
          initial={{ scale: 0.55, opacity: 0.65 }} style={{ originX: "12px", originY: "12px" }}
          animate={{ scale: 2.1, opacity: 0 }}
          transition={{ duration: period, repeat: Infinity, delay: delay * period, ease: "easeOut" }} />
      ))}
      {!animate && <circle cx="12" cy="12" r="7.5" fill="none" stroke={color} strokeWidth="1.4" opacity="0.45" />}
    </svg>
  );
}

/** SLA countdown ring: fraction of the window remaining, ticks with `now`. */
export function SlaRing({ createdAt, deadlineAt, now, size = 30 }: {
  createdAt: string; deadlineAt: string | null; now: number; size?: number;
}) {
  const { reduced } = useMotion();
  if (!deadlineAt) return null;
  const start = new Date(createdAt).getTime(), end = new Date(deadlineAt).getTime();
  const frac = end > start ? Math.max(0, Math.min(1, (end - now) / (end - start))) : 0;
  const overdue = now > end;
  const color = overdue || frac < 0.15 ? "#e11d48" : frac < 0.4 ? "#d97706" : "#059669";
  const r = 10, circ = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="shrink-0 -rotate-90">
      <circle cx="12" cy="12" r={r} fill="none" stroke="#e2e8f0" strokeWidth="2.4" />
      <motion.circle cx="12" cy="12" r={r} fill="none" stroke={color} strokeWidth="2.4" strokeLinecap="round"
        strokeDasharray={circ} initial={false}
        animate={{ strokeDashoffset: circ * (1 - frac) }}
        transition={{ duration: reduced ? 0 : 0.6, ease: "easeOut" }} />
    </svg>
  );
}

export type PipelineState = "DRAFT" | "VERIFYING" | "PROMOTED" | "ROLLED_BACK" | "AUDITED" | "FAILED";
const PIPELINE: { state: PipelineState; label: string; color: string }[] = [
  { state: "DRAFT", label: "Draft", color: "#2563eb" },
  { state: "VERIFYING", label: "Verifying", color: "#d97706" },
  { state: "PROMOTED", label: "Promoted", color: "#059669" },
  { state: "ROLLED_BACK", label: "Rolled back", color: "#e11d48" },
  { state: "AUDITED", label: "Audited", color: "#7c3aed" },
];
/** Interactive state-machine pipeline with a travelling energy token on the
 * active edge and a one-time rollback shockwave. */
export function StatePipeline({ state }: { state: PipelineState }) {
  const { reduced, dur } = useMotion();
  const idx = PIPELINE.findIndex((p) => p.state === state);
  const W = 560, H = 74, pad = 52, y = 30;
  const x = (i: number) => pad + (i * (W - pad * 2)) / (PIPELINE.length - 1);
  const activeColor = idx >= 0 ? PIPELINE[idx]!.color : "#e11d48";
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img"
        aria-label={`Deployment state pipeline, current state ${state.toLowerCase().replace("_", " ")}`}>
        <line x1={x(0)} y1={y} x2={x(PIPELINE.length - 1)} y2={y} stroke="#e2e8f0" strokeWidth="2" />
        {idx > 0 && (
          <motion.line x1={x(0)} y1={y} x2={x(idx)} y2={y} stroke={activeColor} strokeWidth="2"
            initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: dur(0.7), ease: "easeOut" }} />
        )}
        {!reduced && idx >= 0 && idx < PIPELINE.length - 1 && (
          <motion.circle cy={y} r="3.5" fill={activeColor}
            initial={{ cx: x(idx), opacity: 0 }}
            animate={{ cx: [x(idx), x(idx + 1)], opacity: [0, 1, 1, 0] }}
            transition={{ duration: 1.8, repeat: Infinity, repeatDelay: 0.7, ease: "easeInOut" }} />
        )}
        {PIPELINE.map((p, i) => {
          const done = idx >= 0 && i < idx, current = i === idx;
          return (
            <g key={p.state}>
              {current && state === "ROLLED_BACK" && !reduced && (
                <motion.circle cx={x(i)} cy={y} r="12" fill="none" stroke="#e11d48" strokeWidth="2"
                  initial={{ scale: 0.4, opacity: 0.8 }} style={{ originX: `${x(i)}px`, originY: `${y}px` }}
                  animate={{ scale: 2.6, opacity: 0 }} transition={{ duration: 0.9, ease: "easeOut" }} />
              )}
              <motion.circle cx={x(i)} cy={y} r={current ? 11 : 8}
                fill={current || done ? p.color : "#ffffff"} stroke={current || done ? p.color : "#cbd5e1"} strokeWidth="2"
                initial={{ scale: 0.6, opacity: 0 }} style={{ originX: `${x(i)}px`, originY: `${y}px` }}
                animate={{ scale: 1, opacity: 1 }} transition={{ delay: dur(i * 0.07), type: "spring", stiffness: 380, damping: 24 }} />
              {(done || current) && (
                <path d={`M ${x(i) - 3.5} ${y} l 2.4 2.4 l 4.4 -4.8`} fill="none" stroke="#ffffff"
                  strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              )}
              <text x={x(i)} y={y + 30} textAnchor="middle" fontSize="11"
                fontWeight={current ? 600 : 400} fill={current ? "#0f172a" : "#64748b"}>{p.label}</text>
            </g>
          );
        })}
        {state === "FAILED" && (
          <text x={W / 2} y={14} textAnchor="middle" fontSize="11" fontWeight="600" fill="#e11d48">Failed</text>
        )}
      </svg>
    </div>
  );
}

/** Staggered cryptographic verification checklist + hash-seal lock-in. */
export function VerifyChecklist({ items }: { items: { label: string; ok: boolean | null }[] }) {
  const { reduced, dur } = useMotion();
  const allOk = items.length > 0 && items.every((i) => i.ok);
  return (
    <div className="flex items-start gap-3">
      <motion.span aria-hidden
        className={`grid h-9 w-9 shrink-0 place-items-center rounded-full ${allOk ? "bg-emerald/10 text-emerald" : "bg-rose/10 text-rose"}`}
        initial={{ scale: reduced ? 1 : 1.5, rotate: reduced ? 0 : -10, opacity: 0 }}
        animate={{ scale: 1, rotate: 0, opacity: 1 }}
        transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 340, damping: 20 }}>
        <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" width="18" height="18" fill="none" stroke="currentColor"
          strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" />
        </svg>
      </motion.span>
      <ul className="space-y-1">
        {items.map((item, i) => (
          <motion.li key={item.label} className="flex items-center gap-2 text-[13px]"
            initial={{ opacity: 0, x: reduced ? 0 : -8 }} animate={{ opacity: 1, x: 0 }}
            transition={{ delay: dur(0.12 + i * 0.16), duration: dur(0.25) }}>
            <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden fill="none"
              stroke={item.ok == null ? "#94a3b8" : item.ok ? "#047857" : "#be123c"} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              {item.ok == null
                ? <path d="M5 12h14" />
                : item.ok
                ? <motion.path d="M4 12.5 9.5 18 20 6.5" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }}
                    transition={{ delay: dur(0.18 + i * 0.16), duration: dur(0.35) }} />
                : <path d="M6 6l12 12M18 6L6 18" />}
            </svg>
            <span className={item.ok == null ? "text-muted" : item.ok ? "text-ink" : "font-medium text-rose"}>{item.label}</span>
          </motion.li>
        ))}
      </ul>
    </div>
  );
}

/** Stagger container/item helpers (transform+opacity only). */
export const staggerParent = {
  hidden: {},
  show: { transition: { staggerChildren: 0.05 } },
};
export const staggerChild = {
  hidden: { opacity: 0, y: 8 },
  show: { opacity: 1, y: 0, transition: { duration: 0.3, ease: "easeOut" as const } },
};
