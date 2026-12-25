"use client";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError, api, errMsg, logout } from "@/lib/api";
import { useAuth } from "@/lib/auth-store";
import type { Deployment, Environment, Incident, Me } from "@/lib/types";
import { Badge, cx } from "./ui";
import { AmbientAurora, MotionToggle, useMotion } from "./motion";

const NAV = [
  { href: "/app", label: "Overview", icon: "M4 13h4V4H4v9Zm6 7h4V11h-4v9Zm6 0h4V7h-4v13Z" },
  { href: "/app/environments", label: "Environments", icon: "M4 5a8 3 0 1 0 16 0 8 3 0 0 0-16 0Zm0 0v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" },
  { href: "/app/deployments", label: "Deployments", icon: "M12 3v12m0 0 4-4m-4 4-4-4M4 19h16" },
  { href: "/app/incidents", label: "Incidents", icon: "M12 4 3 20h18L12 4Zm0 6v4m0 3v.5" },
  { href: "/app/billing", label: "Billing", icon: "M3 7h18v11H3zM3 11h18" },
  { href: "/app/audit", label: "Audit", icon: "M7 3h8l4 4v14H7zM15 3v4h4M10 12h6m-6 4h6" },
  { href: "/app/settings", label: "Settings", icon: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm8 3a8 8 0 0 1-.1 1.2l2 1.6-2 3.4-2.4-1a8 8 0 0 1-2 1.2L15 21h-4l-.5-2.6a8 8 0 0 1-2-1.2l-2.4 1-2-3.4 2-1.6A8 8 0 0 1 4 12a8 8 0 0 1 .1-1.2l-2-1.6 2-3.4 2.4 1a8 8 0 0 1 2-1.2L9 3h4l.5 2.6a8 8 0 0 1 2 1.2l2.4-1 2 3.4-2 1.6c.06.4.1.8.1 1.2Z" },
];
const TITLES: Record<string, string> = Object.fromEntries(NAV.map((n) => [n.href, n.label]));

function RouteProgress() {
  const pathname = usePathname();
  const [active, setActive] = useState(false);
  const first = useRef(true);
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      const a = (e.target as HTMLElement).closest("a");
      if (!a || a.target === "_blank") return;
      const href = a.getAttribute("href");
      if (!href?.startsWith("/") || href.startsWith("//")) return;
      const dest = href.split("#")[0];
      if (dest && dest !== pathname) setActive(true);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [pathname]);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const t = setTimeout(() => setActive(false), 250);
    return () => clearTimeout(t);
  }, [pathname]);
  useEffect(() => { // failsafe: never leave the bar stuck if navigation is cancelled
    if (!active) return;
    const t = setTimeout(() => setActive(false), 4000);
    return () => clearTimeout(t);
  }, [active]);
  return <AnimatePresence>{active && (
    <motion.div className="fixed inset-x-0 top-0 z-[80] h-0.5 origin-left bg-cobalt"
      initial={{ scaleX: 0, opacity: 1 }} animate={{ scaleX: 0.85 }} exit={{ scaleX: 1, opacity: 0 }}
      transition={{ duration: 0.45, ease: "easeOut" }} />)}</AnimatePresence>;
}

interface Item { id: string; group: string; label: string; hint: string; href: string }
function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const { reduced, spring } = useMotion();
  const [q, setQ] = useState(""); const [idx, setIdx] = useState(0);
  const envs = useQuery({ queryKey: ["environments"], queryFn: () => api<Environment[]>("/environments"), enabled: open });
  const deps = useQuery({ queryKey: ["deployments", "all"], queryFn: () => api<Deployment[]>("/deployments"), enabled: open });
  const incs = useQuery({ queryKey: ["incidents", "all"], queryFn: () => api<Incident[]>("/incidents"), enabled: open });
  useEffect(() => { if (open) { setQ(""); setIdx(0); } }, [open]);
  const items = useMemo<Item[]>(() => {
    const all: Item[] = [
      ...NAV.map((n) => ({ id: n.href, group: "Pages", label: n.label, hint: n.href, href: n.href })),
      ...(envs.data ?? []).map((e) => ({ id: `env-${e.id}`, group: "Environments", label: e.name, hint: `${e.client_name} · ${e.status}`, href: `/app/environments?open=${e.id}` })),
      ...(deps.data ?? []).map((d) => ({ id: `dep-${d.id}`, group: "Deployments", label: `${d.environment_name} ${d.from_version} → ${d.to_version}`, hint: d.state.toLowerCase(), href: `/app/deployments?open=${d.id}` })),
      ...(incs.data ?? []).map((i) => ({ id: `inc-${i.id}`, group: "Incidents", label: i.title, hint: `${i.severity} · ${i.status}`, href: "/app/incidents" })),
    ];
    const needle = q.trim().toLowerCase();
    return needle ? all.filter((i) => `${i.label} ${i.hint} ${i.group}`.toLowerCase().includes(needle)) : all;
  }, [q, envs.data, deps.data, incs.data]);
  useEffect(() => { setIdx(0); }, [q]);
  if (!open) return null;
  const go = (item: Item | undefined) => { if (item) { onClose(); router.push(item.href); } };
  return <>
    <motion.div className="fixed inset-0 z-[70] bg-ink/35" onClick={onClose}
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} />
    <motion.div className="fixed inset-x-0 top-[12vh] z-[71] mx-auto w-[min(560px,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-line bg-white shadow-2xl" role="dialog" aria-label="Command palette"
      initial={{ opacity: 0, scale: reduced ? 1 : 0.97, y: reduced ? 0 : -8 }} animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={reduced ? { duration: 0 } : spring}>
      <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Jump to an environment, deployment, incident or page…"
        className="w-full border-b border-line px-4 py-3 text-sm" aria-label="Search commands"
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setIdx((i) => Math.min(items.length - 1, i + 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); }
          else if (e.key === "Enter") go(items[idx]);
          else if (e.key === "Escape") onClose();
        }} />
      <ul className="max-h-[50vh] overflow-y-auto p-2" role="listbox">
        {(envs.isError || deps.isError || incs.isError) && (
          <li className="px-3 py-2 text-xs text-rose" role="alert">
            Some results could not load ({errMsg(envs.error ?? deps.error ?? incs.error)}). Pages below still work.
          </li>)}
        {(envs.isPending || deps.isPending || incs.isPending) && (
          <li className="px-3 py-2 text-xs text-muted">Loading environments, deployments and incidents…</li>)}
        {items.length === 0 && <li className="px-3 py-6 text-center text-sm text-muted">No matches for “{q}”.</li>}
        {items.map((item, i) => (
          <li key={item.id}>
            <motion.button onMouseEnter={() => setIdx(i)} onClick={() => go(item)}
              whileTap={reduced ? undefined : { scale: 0.98 }}
              className={cx("relative flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm text-ink")}>
              {i === idx && <motion.span layoutId="cmdk-active" className="absolute inset-0 rounded-lg bg-cobalt/10"
                transition={reduced ? { duration: 0 } : spring} />}
              <span className="relative min-w-0"><span className="block truncate font-medium">{item.label}</span>
                <span className="block truncate text-xs text-muted">{item.hint}</span></span>
              <span className="relative shrink-0 text-[11px] text-muted">{item.group}</span>
            </motion.button>
          </li>))}
      </ul>
      <p className="border-t border-line px-4 py-2 text-[11px] text-muted">Arrow keys to move · Enter to open · Esc to close</p>
    </motion.div></>;
}

export default function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { reduced: reduce, spring } = useMotion();
  const { user, org, role, set, clear } = useAuth();
  const [palette, setPalette] = useState(false);
  const [checked, setChecked] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    api<Me>("/auth/me").then((me) => { if (live) { set(me.user, me.org, me.role); setChecked(true); } })
      .catch((e: unknown) => {
        if (!live) return;
        if (e instanceof ApiError && (e.status === 401 || e.status === 403)) { clear(); router.replace("/login"); }
        else setAuthError(errMsg(e)); // API unreachable: do not pretend the session ended
      });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);
  const signOut = async () => {
    const ok = await logout();
    if (!ok) { setSignOutError("Sign-out could not reach the API, so your session may still be active. Check the connection and retry."); return; }
    clear(); router.replace("/login");
  };
  useEffect(() => {
    const fn = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((p) => !p); }
    };
    window.addEventListener("keydown", fn);
    return () => window.removeEventListener("keydown", fn);
  }, []);

  if (authError) return <main className="mesh grid min-h-screen place-items-center px-4">
    <section role="alert" className="w-full max-w-md rounded-2xl border border-line bg-white p-6 text-center">
      <h1 className="text-base font-semibold text-ink">Could not verify your session</h1>
      <p className="mt-2 text-sm text-muted">{authError}</p>
      <button className="mt-4 rounded-lg bg-cobalt px-4 py-2 text-sm font-medium text-white hover:bg-[#1e40af]"
        onClick={() => { setAuthError(null); setAttempt((a) => a + 1); }}>Retry</button>
    </section></main>;
  if (!checked) return <main className="mesh grid min-h-screen place-items-center text-sm text-muted">Loading your workspace…</main>;
  const title = TITLES[pathname] ?? "FieldPulse";
  return <div className="relative min-h-screen bg-canvas lg:grid lg:grid-cols-[228px_1fr]">
    <AmbientAurora pathname={pathname} />
    <RouteProgress />
    <aside className="relative z-10 border-b border-line bg-white/85 backdrop-blur lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col lg:border-r lg:border-b-0">
      <div className="flex items-center gap-2.5 px-4 py-4">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/icon.svg" alt="" className="h-8 w-8 rounded-lg" />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-ink">FieldPulse FDE</p>
          <p className="truncate text-[11px] text-muted">{org?.name ?? "Workspace"}</p>
        </div>
        {org?.sandbox && <Badge value="sandbox" label="Sandbox Tenant" />}
      </div>
      <nav aria-label="Primary" className="flex gap-1 overflow-x-auto px-3 pb-3 lg:flex-col lg:overflow-visible">
        {NAV.map((n) => {
          const active = n.href === "/app" ? pathname === "/app" : pathname.startsWith(n.href);
          return <Link key={n.href} href={n.href} aria-current={active ? "page" : undefined}
            className={cx("relative flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium transition-colors",
              active ? "text-cobalt" : "text-muted hover:bg-canvas hover:text-ink")}>
            {active && <motion.span layoutId="nav-pill" className="absolute inset-0 rounded-lg bg-cobalt/10"
              transition={reduce ? { duration: 0 } : spring} />}
            <svg viewBox="0 0 24 24" className="relative h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d={n.icon} /></svg>
            <span className="relative">{n.label}</span>
          </Link>;
        })}
      </nav>
      <div className="mt-auto hidden border-t border-line px-4 py-3 lg:block">
        <p className="truncate text-xs font-medium text-ink">{user?.email}</p>
        <p className="mt-0.5 text-[11px] text-muted">Role: {role?.replace("_", " ") ?? "—"}{role === "viewer" ? " · read only" : ""}</p>
        <button className="mt-2 text-xs font-medium text-cobalt hover:underline" onClick={signOut}>Sign out</button>
      </div>
    </aside>
    <div className="relative z-10 min-w-0">
      <header className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-line bg-white/85 px-4 py-3 backdrop-blur sm:px-6">
        <h1 className="min-w-0 truncate text-base font-semibold text-ink">{title}</h1>
        <div className="flex items-center gap-3">
          <MotionToggle />
          {org?.sandbox && <span className="hidden sm:inline-flex"><Badge value="sandbox" label="Sandbox Tenant" /></span>}
          <motion.button onClick={() => setPalette(true)} whileTap={reduce ? undefined : { scale: 0.98 }}
            className="flex items-center gap-2 rounded-lg border border-line bg-white px-3 py-1.5 text-[13px] text-muted hover:bg-canvas">
            <span className="hidden sm:inline">Search or jump…</span><span className="sm:hidden">Search</span>
            <kbd className="mono hidden rounded border border-line bg-canvas px-1 text-[10px] sm:inline">⌘K</kbd>
          </motion.button>
          <button className="shrink-0 rounded-lg border border-line px-3 py-1.5 text-[13px] text-muted lg:hidden"
            onClick={signOut}>Sign out</button>
        </div>
      </header>
      {signOutError && <p role="alert" className="mx-auto mt-4 w-full max-w-6xl px-4 sm:px-6">
        <span className="block rounded-xl border border-rose/25 bg-rose/5 px-4 py-3 text-sm text-rose">{signOutError}</span></p>}
      <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6">{children}</main>
    </div>
    <CommandPalette open={palette} onClose={() => setPalette(false)} />
  </div>;
}
