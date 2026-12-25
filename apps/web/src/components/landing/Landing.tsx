"use client";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import {
  AnimatePresence, motion, useMotionValue, useReducedMotion, useScroll,
  useSpring, useTransform,
} from "framer-motion";


const GlobeCanvas = dynamic(() => import("./GlobeCanvas"), {
  ssr: false,
  loading: () => (
    <div aria-hidden="true" className="grid h-full w-full place-items-center">
      <div className="h-56 w-56 rounded-full border border-cobalt/25 bg-[radial-gradient(circle_at_35%_35%,rgba(37,99,235,.14),rgba(124,58,237,.05)_65%,transparent)]" />
    </div>
  ),
});

const EASE = [0.22, 1, 0.36, 1] as const;
const PLANS = [
  { name: "Starter", price: 4999, seats: 3, envs: 3, events: "10k" },
  { name: "Growth", price: 19999, seats: 10, envs: 15, events: "100k" },
  { name: "Enterprise", price: 79999, seats: 50, envs: 100, events: "1M" },
];

function Logo({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect x="1" y="1" width="30" height="30" rx="8" fill="#2563eb" />
      <path d="M6 19h5l2.5-7 4 12 2.5-5H26" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Magnetic({ children, onClick, primary }: { children: ReactNode; onClick: () => void; primary?: boolean }) {
  const reduce = useReducedMotion();
  const x = useMotionValue(0), y = useMotionValue(0);
  const sx = useSpring(x, { stiffness: 260, damping: 18 }), sy = useSpring(y, { stiffness: 260, damping: 18 });
  return (
    <motion.button type="button" onClick={onClick}
      style={reduce ? undefined : { x: sx, y: sy }}
      onPointerMove={(e) => {
        if (reduce) return;
        const r = e.currentTarget.getBoundingClientRect();
        x.set(Math.max(-8, Math.min(8, (e.clientX - r.left - r.width / 2) * 0.25)));
        y.set(Math.max(-6, Math.min(6, (e.clientY - r.top - r.height / 2) * 0.3)));
      }}
      onPointerLeave={() => { x.set(0); y.set(0); }}
      whileTap={reduce ? undefined : { scale: 0.97 }}
      className={primary
        ? "rounded-xl bg-cobalt px-6 py-3 text-sm font-semibold text-white shadow-[0_10px_30px_-10px_rgba(37,99,235,.55)]"
        : "rounded-xl border border-line bg-white/80 px-6 py-3 text-sm font-semibold text-ink backdrop-blur-md"}>
      {children}
    </motion.button>
  );
}

function Headline({ reduce }: { reduce: boolean }) {
  const words = "Every client rollout, verified. Every regression, rolled back.".split(" ");
  return (
    <h1 className="text-balance text-5xl font-semibold leading-[1.04] tracking-tight text-ink sm:text-6xl lg:text-7xl">
      {words.map((w, i) => (
        <span key={i} className="inline-block overflow-hidden pb-1 align-bottom">
          <motion.span className={`inline-block ${["verified.", "rolled", "back."].includes(w) ? "bg-[linear-gradient(92deg,#2563eb,#7c3aed_55%,#059669)] bg-clip-text text-transparent" : ""}`}
            initial={reduce ? false : { y: "112%" }} animate={{ y: 0 }}
            transition={{ duration: 0.65, delay: 0.25 + i * 0.07, ease: EASE }}>
            {w}{i < words.length - 1 ? "\u00a0" : ""}
          </motion.span>
        </span>
      ))}
    </h1>
  );
}

function useTicker(target: number, reduce: boolean) {
  const [v, setV] = useState(0); // deterministic SSR/hydration initial
  useEffect(() => {
    if (reduce) { setV(target); return; }
    const t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const u = Math.min((now - t0) / 1400, 1);
      setV(Math.round(target * (1 - Math.pow(1 - u, 3))));
      if (u < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, reduce]);
  return v;
}

function Pill({ label, value, className, delay, reduce }: { label: string; value: string; className: string; delay: number; reduce: boolean }) {
  return (
    <motion.div initial={reduce ? false : { opacity: 0, y: 14, scale: 0.94 }} animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.6, delay, ease: EASE }}
      className={`absolute z-10 rounded-2xl border border-white/70 bg-white/70 px-4 py-2.5 shadow-[0_16px_40px_-18px_rgba(15,23,42,.35)] backdrop-blur-md ${className}`}>
      <div className="mono text-base font-semibold leading-none text-ink">{value}</div>
      <div className="mt-1 text-[11px] font-medium text-muted">{label}</div>
    </motion.div>
  );
}

function Sparkline({ points, color, reduce }: { points: string; color: string; reduce: boolean }) {
  return (
    <svg viewBox="0 0 200 56" className="h-14 w-full" aria-hidden="true">
      <motion.path d={points} fill="none" stroke={color} strokeWidth="2.4" strokeLinecap="round"
        initial={{ pathLength: reduce ? 1 : 0 }} whileInView={{ pathLength: 1 }}
        viewport={{ once: true, margin: "-60px" }} transition={{ duration: 1.4, ease: "easeOut" }} />
    </svg>
  );
}

function BentoCard({ title, body, children, span }: { title: string; body: string; children?: ReactNode; span?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const raf = useRef(0);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  const paint = (x: number, y: number) => {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      if (ref.current) ref.current.style.backgroundImage =
        `radial-gradient(280px circle at ${x}px ${y}px, rgba(37,99,235,.09), transparent 65%)`;
    });
  };
  return (
    <div ref={ref} onPointerMove={(e) => {
      const r = ref.current!.getBoundingClientRect();
      paint(e.clientX - r.left, e.clientY - r.top);
    }} onPointerLeave={() => paint(-400, -400)}
      className={`relative overflow-hidden rounded-3xl border border-line bg-white p-6 ${span ?? ""}`}>
      <h3 className="text-base font-semibold text-ink">{title}</h3>
      <p className="mt-1.5 text-sm leading-relaxed text-muted">{body}</p>
      {children}
    </div>
  );
}

const TABS = [
  { key: "deployments", label: "Deployments", title: "Runbooks with a persisted rollback state machine", body: "Dry-run diff before promotion, approval checkpoint with reason, one-click rollback to the last promoted release — every transition atomic and audited.", color: "#2563eb", points: "M0 44 L30 40 L60 42 L90 28 L120 30 L150 16 L200 10" },
  { key: "incidents", label: "Incidents", title: "Drift and SLA triage in one inbox", body: "Heartbeat staleness and SLA burn-rate open incidents automatically. Severity filters, owner assignment and SLA timers keep client rollouts honest.", color: "#d97706", points: "M0 18 L30 24 L60 20 L90 34 L120 30 L150 42 L200 46" },
  { key: "billing", label: "Billing", title: "Metered usage, plan gating, Razorpay + UPI", body: "Seats, active environments and telemetry events metered per tenant, enforced server-side, with UPI checkout, GST invoices and idempotent webhooks wired end to end.", color: "#7c3aed", points: "M0 48 L30 44 L60 36 L90 38 L120 24 L150 20 L200 8" },
] as const;

export default function Landing() {
  const router = useRouter();
  const osReduce = useReducedMotion() ?? false;
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  const reduce = mounted && osReduce; // server + first client render agree
  const [leaving, setLeaving] = useState(false);
  const [tab, setTab] = useState<(typeof TABS)[number]["key"]>("deployments");
  const [copied, setCopied] = useState("");
  
  const states = useTicker(5, reduce);
  const envs = useTicker(3, reduce);
  const deckRef = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({ target: deckRef, offset: ["start end", "center center"] });
  const deckRotate = useTransform(scrollYProgress, [0, 1], [reduce ? 0 : 16, 0]);
  const deckScale = useTransform(scrollYProgress, [0, 1], [reduce ? 1 : 0.94, 1]);
  const tiltX = useMotionValue(0), tiltY = useMotionValue(0);
  const sTiltX = useSpring(tiltX, { stiffness: 160, damping: 20 });
  const sTiltY = useSpring(tiltY, { stiffness: 160, damping: 20 });

  const entering = useRef(false);
  const enter = async () => {
    if (entering.current) return;
    entering.current = true;
    let dest = "/login";
    try { await api("/auth/me"); dest = "/app"; } catch { /* signed out or API unreachable: login surfaces the error */ }
    if (reduce) { router.push(dest); return; }
    setLeaving(true);
    setTimeout(() => router.push(dest), 320);
  };
  const copy = async (label: string, text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(label); }
    catch { setCopied(`failed:${label}`); }
    setTimeout(() => setCopied(""), 2000);
  };
  const activeTab = TABS.find((t) => t.key === tab)!;

  return (
    <div className="mesh relative min-h-screen overflow-x-clip">
      {/* one-time opening progress */}
      {!reduce && (
        <motion.div aria-hidden="true" className="fixed inset-x-0 top-0 z-50 h-[3px] origin-left bg-[linear-gradient(90deg,#2563eb,#7c3aed,#059669)]"
          initial={{ scaleX: 0, opacity: 1 }} animate={{ scaleX: 1, opacity: 0 }}
          transition={{ scaleX: { duration: 1.15, ease: EASE }, opacity: { delay: 1.25, duration: 0.4 } }} />
      )}
      {/* hairline grid sweep */}
      {!reduce && (
        <motion.div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-[720px] bg-[linear-gradient(rgba(15,23,42,.055)_1px,transparent_1px),linear-gradient(90deg,rgba(15,23,42,.055)_1px,transparent_1px)] bg-[size:56px_56px]"
          initial={{ clipPath: "inset(0 100% 0 0)", opacity: 1 }} animate={{ clipPath: "inset(0 0% 0 0)", opacity: 0.55 }}
          transition={{ clipPath: { duration: 1.1, ease: EASE }, opacity: { delay: 0.9, duration: 0.8 } }} />
      )}
      <AnimatePresence>
        {leaving && (
          <motion.div aria-hidden="true" className="fixed inset-0 z-[60] bg-canvas"
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.3 }} />
        )}
      </AnimatePresence>

      <header className="relative z-20 mx-auto flex max-w-7xl items-center justify-between px-5 py-5 sm:px-8">
        <motion.a href="/" className="flex items-center gap-2.5"
          initial={reduce ? false : { opacity: 0, scale: 0.8, rotate: -8 }} animate={{ opacity: 1, scale: 1, rotate: 0 }}
          transition={{ duration: 0.55, ease: EASE }}>
          <Logo />
          <span className="text-[17px] font-semibold tracking-tight text-ink">FieldPulse <span className="text-cobalt">FDE</span></span>
        </motion.a>
        <nav className="hidden items-center gap-7 text-sm font-medium text-muted md:flex">
          <a className="hover:text-ink" href="#features">Features</a>
          <a className="hover:text-ink" href="#rollback">Rollback</a>
          <a className="hover:text-ink" href="#pricing">Pricing</a>
          <a className="hover:text-ink" href="#demo">Live demo</a>
        </nav>
        <div className="flex items-center gap-2">
          <button type="button" onClick={enter} className="hidden rounded-xl px-4 py-2 text-sm font-semibold text-ink hover:bg-white sm:block">Sign in</button>
          <button type="button" onClick={enter} className="rounded-xl bg-cobalt px-4 py-2 text-sm font-semibold text-white">Enter Console</button>
        </div>
      </header>

      <main className="relative z-10">
        {/* HERO */}
        <section className="mx-auto grid max-w-7xl items-center gap-10 px-5 pb-16 pt-8 sm:px-8 lg:grid-cols-[1.05fr_1fr] lg:pt-14">
          <div>
            <motion.p initial={reduce ? false : { opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.15, duration: 0.5 }}
              className="mb-5 inline-flex items-center gap-2 rounded-full border border-line bg-white/75 px-3.5 py-1.5 text-xs font-semibold text-muted backdrop-blur-md">
              <span className="h-2 w-2 rounded-full bg-emerald" /> Customer deployment &amp; reliability command center
            </motion.p>
            <Headline reduce={reduce} />
            <motion.p initial={reduce ? false : { opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.85, duration: 0.6, ease: EASE }}
              className="mt-6 max-w-xl text-lg leading-relaxed text-muted">
              FieldPulse gives forward deployed engineers one control plane for client environments,
              deployment runbooks, SLA burn-rate, incident triage and signed evidence bundles.
            </motion.p>
            <motion.div initial={reduce ? false : { opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 1.0, duration: 0.6, ease: EASE }}
              className="mt-8 flex flex-wrap gap-3">
              <Magnetic primary onClick={enter}>Enter Console</Magnetic>
              <Magnetic onClick={() => document.getElementById("demo")?.scrollIntoView({ behavior: reduce ? "auto" : "smooth" })}>Book Live Demo</Magnetic>
            </motion.div>
            <motion.p initial={reduce ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 1.2, duration: 0.6 }}
              className="mt-5 text-xs font-medium text-muted">
              Sandbox tenant included · no card required · bright, fast, keyboard-first (Cmd+K)
            </motion.p>
          </div>

          <motion.div initial={reduce ? false : { opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }}
            transition={{ delay: 0.45, duration: 0.9, ease: EASE }}
            className="relative mx-auto aspect-square w-full max-w-[560px]">
            <GlobeCanvas reduced={reduce} />
            <Pill reduce={reduce} delay={1.05} className="left-0 top-[12%]" value={`${envs} environments`} label="sandbox tenant, labeled in-app" />
            <Pill reduce={reduce} delay={1.2} className="right-0 top-[30%]" value={`${states}-state machine`} label="draft to audited rollback" />
            <Pill reduce={reduce} delay={1.35} className="bottom-[14%] left-[4%]" value="SLA burn-rate" label="tracked per environment" />
            <Pill reduce={reduce} delay={1.5} className="bottom-[4%] right-[6%]" value="Telemetry ingest" label="API-key authenticated, idempotent" />
          </motion.div>
        </section>

        {/* TRUST STRIP */}
        <section className="mx-auto max-w-7xl px-5 sm:px-8">
          <div className="flex flex-wrap items-center justify-center gap-x-10 gap-y-3 border-y border-line py-5 text-sm font-semibold text-muted">
            <span>Built for FDE teams</span><span className="text-cobalt">Tenant-isolated</span>
            <span className="text-violet">Signed evidence</span><span className="text-emerald">SLA visibility</span>
            <span className="text-amber">Drift triage</span><span>RBAC by default</span>
          </div>
        </section>

        {/* PRODUCT DECK */}
        <section ref={deckRef} className="mx-auto max-w-6xl px-5 py-20 sm:px-8" style={{ perspective: 1200 }}>
          <motion.div style={{ rotateX: deckRotate, scale: deckScale, transformStyle: "preserve-3d" }}
            onPointerMove={(e) => {
              if (reduce) return;
              const r = e.currentTarget.getBoundingClientRect();
              tiltY.set(((e.clientX - r.left) / r.width - 0.5) * 5);
              tiltX.set(-((e.clientY - r.top) / r.height - 0.5) * 5);
            }}
            onPointerLeave={() => { tiltX.set(0); tiltY.set(0); }}>
            <motion.div style={reduce ? undefined : { rotateX: sTiltX, rotateY: sTiltY }}
              className="overflow-hidden rounded-3xl border border-line bg-white shadow-[0_40px_90px_-40px_rgba(15,23,42,.35)]">
              <div className="flex items-center gap-2 border-b border-line px-5 py-3">
                <span className="h-2.5 w-2.5 rounded-full bg-rose/70" /><span className="h-2.5 w-2.5 rounded-full bg-amber/70" /><span className="h-2.5 w-2.5 rounded-full bg-emerald/70" />
                <span className="mono ml-3 text-xs text-muted">fieldpulse console · Sandbox Tenant</span>
              </div>
              <div className="grid gap-4 p-5 sm:grid-cols-3">
                {([["Environments healthy", "2 / 3", "#059669", "M0 44 L40 38 L80 40 L120 26 L160 28 L200 14"],
                  ["SLA burn-rate", "0.42×", "#2563eb", "M0 20 L40 26 L80 22 L120 32 L160 30 L200 38"],
                  ["Open incidents", "2", "#d97706", "M0 30 L40 30 L80 18 L120 34 L160 26 L200 30"]] as const).map(([label, value, color, points]) => (
                  <div key={label} className="rounded-2xl border border-line bg-canvas p-4">
                    <div className="text-xs font-semibold text-muted">{label}</div>
                    <div className="mono mt-1 text-2xl font-semibold text-ink">{value}</div>
                    <Sparkline points={points} color={color} reduce={reduce} />
                  </div>
                ))}
              </div>
              <div className="space-y-2 px-5 pb-5">
                {([["acme-prod", "Promoted", "#059669"], ["globex-staging", "Verifying", "#2563eb"], ["initech-prod", "Rolled back", "#e11d48"]] as const).map(([name, state, color]) => (
                  <div key={name} className="flex items-center justify-between rounded-xl border border-line px-4 py-2.5 text-sm">
                    <span className="mono font-medium text-ink">{name}</span>
                    <span className="inline-flex items-center gap-2 font-semibold" style={{ color }}>
                      <span className="h-2 w-2 rounded-full" style={{ background: color }} />{state}
                    </span>
                  </div>
                ))}
                <p className="pt-1 text-[11px] font-medium text-muted">Representative sandbox data — the live console reads your tenant from Postgres.</p>
              </div>
            </motion.div>
          </motion.div>
        </section>

        {/* FEATURE TABS */}
        <section id="features" className="mx-auto max-w-7xl px-5 pb-20 sm:px-8">
          <h2 className="text-3xl font-semibold tracking-tight text-ink sm:text-4xl">One plane for the whole rollout</h2>
          <div className="mt-7 inline-flex max-w-full overflow-x-auto rounded-2xl border border-line bg-white p-1.5" role="tablist" aria-label="Feature areas">
            {TABS.map((t) => (
              <button key={t.key} role="tab" aria-selected={tab === t.key} type="button" onClick={() => setTab(t.key)}
                className={`relative rounded-xl px-5 py-2.5 text-sm font-semibold ${tab === t.key ? "text-white" : "text-muted hover:text-ink"}`}>
                {tab === t.key && <motion.span layoutId="landing-tab-pill" className="absolute inset-0 rounded-xl bg-cobalt"
                  transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 420, damping: 34 }} />}
                <span className="relative">{t.label}</span>
              </button>
            ))}
          </div>
          <AnimatePresence mode="wait">
            <motion.div key={activeTab.key} initial={reduce ? false : { opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={reduce ? undefined : { opacity: 0, y: -8 }}
              transition={{ duration: 0.32, ease: EASE }}
              className="mt-6 grid items-center gap-8 rounded-3xl border border-line bg-white p-7 sm:p-9 lg:grid-cols-2">
              <div>
                <h3 className="text-2xl font-semibold tracking-tight text-ink">{activeTab.title}</h3>
                <p className="mt-3 leading-relaxed text-muted">{activeTab.body}</p>
              </div>
              <Sparkline points={activeTab.points} color={activeTab.color} reduce={reduce} />
            </motion.div>
          </AnimatePresence>

          <div className="mt-6 grid gap-5 md:grid-cols-3">
            <BentoCard title="Client environments" body="Staging and prod connectors with heartbeat health, SLA targets and burn-rate — masked secrets, never returned by the API." span="md:col-span-2">
              <Sparkline points="M0 40 L40 34 L80 38 L120 22 L160 26 L200 12" color="#059669" reduce={reduce} />
            </BentoCard>
            <BentoCard title="Evidence bundles" body="JSON export with SHA-256 manifest and Ed25519 signature, verifiable from the console." />
            <BentoCard title="RBAC + audit" body="Owner, FDE, Client Admin and Viewer roles. Every mutation lands in an immutable audit trail." />
            <BentoCard title="Ingestion API" body="API-key authenticated telemetry and incident webhooks, HMAC-verifiable and idempotent by event id." span="md:col-span-2">
              <p className="mono mt-4 rounded-xl bg-canvas px-4 py-3 text-xs text-muted">POST /api/v1/ingest/heartbeat · X-API-Key · Idempotency-Key</p>
            </BentoCard>
          </div>
        </section>

        {/* ROLLBACK */}
        <section id="rollback" className="mx-auto max-w-7xl px-5 pb-20 sm:px-8">
          <div className="rounded-3xl border border-line bg-white p-7 sm:p-10">
            <h2 className="text-3xl font-semibold tracking-tight text-ink">How rollback works</h2>
            <p className="mt-3 max-w-2xl leading-relaxed text-muted">
              Deployments move through a persisted state machine. Verification failure or an operator
              decision rolls back to the last promoted release, then the whole trail is audited and exportable.
            </p>
            <div className="relative mt-10">
              <svg viewBox="0 0 1000 40" className="absolute inset-x-0 top-5 hidden h-10 w-full sm:block" aria-hidden="true" preserveAspectRatio="none">
                <line x1="60" y1="20" x2="940" y2="20" stroke="#e2e8f0" strokeWidth="2" />
                <motion.line x1="60" y1="20" x2="940" y2="20" stroke="#2563eb" strokeWidth="2"
                  initial={{ pathLength: reduce ? 1 : 0 }} whileInView={{ pathLength: 1 }} viewport={{ once: true }}
                  transition={{ duration: 1.6, ease: "easeOut" }} />
                {!reduce && (
                  <motion.circle r="5" cy="20" fill="#7c3aed"
                    animate={{ cx: [60, 940] }} transition={{ duration: 3.2, repeat: Infinity, ease: "easeInOut" }} />
                )}
              </svg>
              <ol className="relative grid gap-6 sm:grid-cols-5">
                {[["Draft", "Runbook + dry-run diff", "#64748b"], ["Verifying", "Health + SLA checks", "#2563eb"],
                  ["Promoted", "Approval checkpoint", "#059669"], ["Rolled back", "One-click restore", "#e11d48"],
                  ["Audited", "Signed evidence bundle", "#7c3aed"]].map(([name, sub, color], i) => (
                  <motion.li key={name} initial={reduce ? false : { opacity: 0, y: 16 }} whileInView={{ opacity: 1, y: 0 }}
                    viewport={{ once: true }} transition={{ delay: i * 0.14, duration: 0.5, ease: EASE }} className="text-center sm:text-left">
                    <span className="mx-auto grid h-10 w-10 place-items-center rounded-full border-2 bg-white sm:mx-0" style={{ borderColor: color }}>
                      <span className="h-2.5 w-2.5 rounded-full" style={{ background: color }} />
                    </span>
                    <div className="mt-3 text-sm font-semibold text-ink">{name}</div>
                    <div className="mt-0.5 text-xs text-muted">{sub}</div>
                  </motion.li>
                ))}
              </ol>
            </div>
          </div>
        </section>

        {/* PRICING */}
        <section id="pricing" className="mx-auto max-w-7xl px-5 pb-20 sm:px-8">
          <h2 className="text-3xl font-semibold tracking-tight text-ink sm:text-4xl">Pricing that meters what you use</h2>
          <p className="mt-3 max-w-2xl text-muted">Seats, active environments and telemetry events — enforced server-side, Prices in ₹, excl. GST. Pay by UPI, cards or netbanking via Razorpay; GST invoice on every payment.</p>
          <div className="mt-8 grid gap-5 md:grid-cols-3">
            {PLANS.map((p, i) => (
              <motion.div key={p.name} initial={reduce ? false : { opacity: 0, y: 18 }} whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true }} transition={{ delay: i * 0.1, duration: 0.5, ease: EASE }}
                className={`rounded-3xl border bg-white p-7 ${p.name === "Growth" ? "border-cobalt/50 shadow-[0_24px_60px_-30px_rgba(37,99,235,.45)]" : "border-line"}`}>
                <div className="flex items-center justify-between">
                  <h3 className="font-semibold text-ink">{p.name}</h3>
                  {p.name === "Growth" && <span className="rounded-full bg-cobalt/10 px-2.5 py-1 text-[11px] font-semibold text-cobalt">Most teams</span>}
                </div>
                <div className="mono mt-4 text-4xl font-semibold text-ink">₹{p.price.toLocaleString("en-IN")}<span className="text-sm font-medium text-muted">/mo excl. GST</span></div>
                <ul className="mt-5 space-y-2 text-sm text-muted">
                  <li>{p.seats} seats</li><li>{p.envs} active environments</li><li>{p.events} telemetry events / mo</li>
                </ul>
                <button type="button" onClick={enter}
                  className={`mt-6 w-full rounded-xl py-2.5 text-sm font-semibold ${p.name === "Growth" ? "bg-cobalt text-white" : "border border-line text-ink hover:bg-canvas"}`}>
                  Start with {p.name}
                </button>
              </motion.div>
            ))}
          </div>
        </section>

        {/* DEMO */}
        <section id="demo" className="mx-auto max-w-7xl px-5 pb-24 sm:px-8">
          <div className="relative overflow-hidden rounded-3xl border border-line bg-white p-7 sm:p-10">
            <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[radial-gradient(520px_260px_at_85%_-10%,rgba(124,58,237,.12),transparent_65%),radial-gradient(460px_240px_at_8%_115%,rgba(37,99,235,.12),transparent_65%)]" />
            <div className="relative grid items-center gap-8 lg:grid-cols-2">
              <div>
                <h2 className="text-3xl font-semibold tracking-tight text-ink">See it live in the sandbox</h2>
                <p className="mt-3 leading-relaxed text-muted">
                  A labeled Sandbox Tenant with three client environments, deployments, incidents and
                  invoices — real Postgres-backed data, safe to explore and roll back.
                </p>
                <div className="mt-6">
                  <Magnetic primary onClick={enter}>Launch Console</Magnetic>
                </div>
              </div>
              <div className="rounded-2xl border border-line bg-canvas p-5">
                <div className="text-xs font-semibold text-muted">Sandbox login</div>
                {[["Email", "demo@fieldpulse.dev"], ["Password", "fieldpulse-demo"]].map(([label, value]) => (
                  <div key={label} className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl border border-line bg-white px-4 py-3">
                    <span className="text-xs font-semibold text-muted">{label}</span>
                    <span className="mono min-w-0 text-sm break-all text-ink">{value}</span>
                    <button type="button" onClick={() => copy(label!, value!)} className="text-xs font-semibold text-cobalt">
                      {copied === label ? "Copied" : copied === `failed:${label}` ? "Copy failed — select manually" : "Copy"}
                    </button>
                  </div>
                ))}
                <p className="mt-3 text-[11px] font-medium text-muted">Demo credentials for the seeded sandbox only — rotate before any real tenant use.</p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="relative z-10 border-t border-line">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-5 py-7 text-sm text-muted sm:px-8">
          <span className="flex items-center gap-2 font-semibold text-ink"><Logo size={22} /> FieldPulse FDE</span>
          <span>Deployment &amp; reliability command center for forward deployed teams.</span>
          <button type="button" onClick={enter} className="font-semibold text-cobalt">Enter Console</button>
        </div>
      </footer>
    </div>
  );
}
