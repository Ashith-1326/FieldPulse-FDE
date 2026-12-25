"use client";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { api } from "@/lib/api";
import { ago, fmtDate, pct } from "@/lib/format";
import type { Environment, Overview } from "@/lib/types";
import { motion } from "framer-motion";
import { Badge, Card, CardHead, Counter, Empty, ErrorBox, Meter, Skeleton, Sparkline } from "@/components/ui";
import { HeartbeatRing, staggerChild, staggerParent, useMotion } from "@/components/motion";

function Kpi({ label, value, decimals, suffix, sub, accent }: { label: string; value: number; decimals?: number; suffix?: string; sub: string; accent: string }) {
  const { reduced } = useMotion();
  return <motion.div variants={staggerChild} whileHover={reduced ? undefined : { y: -2 }} transition={{ type: "spring", stiffness: 380, damping: 28 }}>
  <Card className="h-full p-5">
    <p className="flex items-center gap-2 text-xs font-medium text-muted"><span className="h-2 w-2 rounded-full" style={{ background: accent }} />{label}</p>
    <p className="mt-2 text-3xl font-semibold text-ink"><Counter value={value} decimals={decimals} suffix={suffix} /></p>
    <p className="mt-1 text-xs text-muted">{sub}</p>
  </Card></motion.div>;
}

export default function OverviewPage() {
  const overview = useQuery({ queryKey: ["overview"], queryFn: () => api<Overview>("/overview"), refetchInterval: 30_000 });
  const envs = useQuery({ queryKey: ["environments"], queryFn: () => api<Environment[]>("/environments") });
  if (overview.isPending) return <Card><Skeleton rows={6} /></Card>;
  if (overview.isError) return <ErrorBox error={overview.error} retry={() => overview.refetch()} />;
  const o = overview.data;
  const burn = [...(envs.data ?? [])].sort((a, b) => b.burn_rate - a.burn_rate).slice(0, 6);
  return <div className="space-y-5">
    <div className="mesh -mx-1 rounded-2xl border border-line px-5 py-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold text-ink">Client environments at a glance</h2>
        {o.sandbox && <Badge value="sandbox" label="Sandbox Tenant" />}
      </div>
      <p className="mt-1 max-w-2xl text-sm text-muted">Health, release state, incident load and SLA burn across every environment your team operates. Figures refresh from the API every 30 seconds.</p>
    </div>
    <motion.div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" variants={staggerParent} initial="hidden" animate="show">
      <Kpi label="Environments healthy" value={o.environments.healthy} accent="#059669"
        sub={`${o.environments.total} total · ${o.environments.degraded} degraded · ${o.environments.down} down`} />
      <Kpi label="Deployments in flight" value={o.deployments.in_flight} accent="#2563eb"
        sub={`${o.deployments.promoted} promoted · ${o.deployments.rolled_back} rolled back`} />
      <Kpi label="Open incidents" value={o.incidents.open} accent="#e11d48"
        sub={`${o.incidents.sev1} sev1 · ${o.incidents.sev2} sev2`} />
      <Kpi label="Average uptime" value={o.sla.avg_uptime_pct} decimals={2} suffix="%" accent="#7c3aed"
        sub={`Worst SLA burn rate ${o.sla.worst_burn_rate.toFixed(2)}×`} />
    </motion.div>
    <div className="grid gap-5 xl:grid-cols-5">
      <Card className="xl:col-span-3">
        <CardHead title="Telemetry volume" sub="Events and errors reported by connected environments" />
        <div className="p-5"><Sparkline series={o.telemetry_series} height={110} /></div>
        <div className="grid gap-4 border-t border-line px-5 py-4 sm:grid-cols-3">
          <Meter label="Seats" used={o.usage.seats} quota={o.usage.seat_quota} />
          <Meter label="Environments" used={o.usage.environments} quota={o.usage.environment_quota} />
          <Meter label="Telemetry events" used={o.usage.telemetry_events} quota={o.usage.telemetry_quota} />
        </div>
      </Card>
      <Card className="xl:col-span-2">
        <CardHead title="Environment health" sub="Latest heartbeat and version per environment"
          action={<Link href="/app/environments" className="text-xs font-medium text-cobalt hover:underline">View all</Link>} />
        {envs.isPending ? <Skeleton rows={4} /> : envs.isError ? <div className="p-5"><ErrorBox error={envs.error} retry={() => envs.refetch()} /></div>
          : !envs.data.length ? <div className="p-5"><Empty title="No environments connected" sub="Connect a client staging or production environment to start receiving heartbeats." /></div>
          : <ul className="divide-y divide-line">{envs.data.slice(0, 6).map((e) => (
            <li key={e.id} className="flex items-center justify-between gap-3 px-5 py-3">
              <HeartbeatRing status={e.status} />
              <div className="min-w-0 flex-1">
                <Link href={`/app/environments?open=${e.id}`} className="block truncate text-sm font-medium text-ink hover:text-cobalt">{e.name}</Link>
                <p className="truncate text-xs text-muted">{e.client_name} · <span className="mono">{e.current_version}</span> · heartbeat {ago(e.last_heartbeat_at)}</p>
              </div>
              <Badge value={e.status} />
            </li>))}</ul>}
      </Card>
    </div>
    <Card>
      <CardHead title="SLA burn rate" sub="Error-budget consumption relative to target. Above 1× burns budget faster than allowed; above 2× raises a drift incident." />
      <div className="space-y-3 px-5 py-4">
        {envs.isError ? <ErrorBox error={envs.error} retry={() => envs.refetch()} />
          : envs.isPending ? <p className="text-sm text-muted">Loading SLA data…</p>
          : !burn.length && <p className="text-sm text-muted">No environments reporting SLA data yet.</p>}
        {burn.map((e) => {
          const r = Math.min(1, e.burn_rate / 3);
          const color = e.burn_rate > 2 ? "#be123c" : e.burn_rate > 1 ? "#b45309" : "#047857";
          return <div key={e.id} className="grid items-center gap-2 sm:grid-cols-[180px_1fr_170px]">
            <p className="truncate text-[13px] font-medium text-ink">{e.name}</p>
            <div className="h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-label={`${e.name} burn rate`}
              aria-valuenow={Math.round(e.burn_rate * 100) / 100} aria-valuemin={0} aria-valuemax={3}>
              <motion.div className="h-full w-full origin-left rounded-full" style={{ background: color }}
                initial={{ scaleX: 0 }} whileInView={{ scaleX: r }} viewport={{ once: true }}
                transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }} />
            </div>
            <p className="mono text-xs text-muted">{e.burn_rate.toFixed(2)}× · uptime {pct(e.uptime_pct)} / target {pct(e.sla_target_pct)}</p>
          </div>;
        })}
      </div>
    </Card>
    <div className="grid gap-5 xl:grid-cols-2">
      <Card>
        <CardHead title="Recent deployments" action={<Link href="/app/deployments" className="text-xs font-medium text-cobalt hover:underline">View all</Link>} />
        {!o.recent_deployments.length ? <div className="p-5"><Empty title="No deployments yet" sub="Create a deployment from a runbook to see release activity here." /></div>
          : <ul className="divide-y divide-line">{o.recent_deployments.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-3 px-5 py-3">
              <div className="min-w-0">
                <Link href={`/app/deployments?open=${d.id}`} className="block truncate text-sm font-medium text-ink hover:text-cobalt">
                  {d.environment_name}: <span className="mono">{d.from_version} → {d.to_version}</span></Link>
                <p className="text-xs text-muted">{d.runbook_name} · {fmtDate(d.created_at)}</p>
              </div><Badge value={d.state} />
            </li>))}</ul>}
      </Card>
      <Card>
        <CardHead title="Recent incidents" action={<Link href="/app/incidents" className="text-xs font-medium text-cobalt hover:underline">View all</Link>} />
        {!o.recent_incidents.length ? <div className="p-5"><Empty title="No incidents recorded" sub="Webhook, drift and manual incidents will appear here with their SLA deadlines." /></div>
          : <ul className="divide-y divide-line">{o.recent_incidents.map((i) => (
            <li key={i.id} className="flex items-center justify-between gap-3 px-5 py-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-ink">{i.title}</p>
                <p className="text-xs text-muted">{i.environment_name ?? "No environment"} · {i.source} · {fmtDate(i.created_at)}</p>
              </div>
              <span className="flex shrink-0 gap-1.5"><Badge value={i.severity} /><Badge value={i.status} /></span>
            </li>))}</ul>}
      </Card>
    </div>
  </div>;
}
