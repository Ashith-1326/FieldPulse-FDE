"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Suspense, useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import { api, del, errMsg, patch, post } from "@/lib/api";
import { canApprove, canWrite, useAuth } from "@/lib/auth-store";
import { ago, fmtDate, pct } from "@/lib/format";
import type { Environment, EnvironmentDetail } from "@/lib/types";
import { motion } from "framer-motion";
import { Badge, Btn, Card, CardHead, ConfirmModal, Drawer, Empty, ErrorBox, Field, Skeleton, Sparkline, inputCls, tableCls, tdCls, thCls } from "@/components/ui";
import { HeartbeatRing, Segmented, useMotion } from "@/components/motion";

function Detail({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const role = useAuth((s) => s.role);
  const q = useQuery({ queryKey: ["environment", id], queryFn: () => api<EnvironmentDetail>(`/environments/${id}`) });
  const [desired, setDesired] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const invalidate = () => { qc.invalidateQueries({ queryKey: ["environments"] }); qc.invalidateQueries({ queryKey: ["environment", id] }); qc.invalidateQueries({ queryKey: ["overview"] }); };
  const save = useMutation({ mutationFn: () => patch(`/environments/${id}`, { desired_version: desired }),
    onSuccess: () => { setMsg("Desired version updated. Drift detection will flag environments that stay behind."); invalidate(); },
    onError: (e) => setMsg(errMsg(e)) });
  const remove = useMutation({ mutationFn: () => del(`/environments/${id}?confirm=true`),
    onSuccess: () => { invalidate(); onClose(); }, onError: (e) => setMsg(errMsg(e)) });
  const e = q.data;
  return <Drawer open onClose={onClose} morphId={`env-name-${id}`} title={e?.name ?? "Environment"} sub={e ? `${e.client_name} · ${e.kind}` : undefined}>
    {q.isPending ? <Skeleton rows={5} /> : q.isError ? <ErrorBox error={q.error} retry={() => q.refetch()} /> : e && <div className="space-y-5">
      <div className="flex flex-wrap gap-1.5"><Badge value={e.status} /><Badge value={e.kind} /></div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
        {[["Current version", e.current_version], ["Desired version", e.desired_version ?? "—"],
          ["Last heartbeat", `${ago(e.last_heartbeat_at)} (${fmtDate(e.last_heartbeat_at)})`],
          ["Uptime", `${pct(e.uptime_pct)} vs target ${pct(e.sla_target_pct)}`],
          ["SLA burn rate", `${e.burn_rate.toFixed(2)}×`], ["Connected since", fmtDate(e.created_at)],
          ["Connector type", e.connector_type], ["Connector endpoint", e.connector_endpoint],
          ["Connector secret", e.connector_secret_masked ?? "not set"]].map(([k, v]) => (
          <div key={k}><dt className="text-xs text-muted">{k}</dt><dd className="mono mt-0.5 break-all text-[13px] text-ink">{v}</dd></div>))}
      </dl>
      <div><h3 className="mb-2 text-sm font-semibold text-ink">Telemetry</h3><Sparkline series={e.telemetry_series} height={96} />
        <LatencyTrail events={e.recent_events} /></div>
      <div>
        <h3 className="mb-2 text-sm font-semibold text-ink">Recent events</h3>
        {!e.recent_events.length ? <p className="text-sm text-muted">No telemetry events received yet. Point the environment agent or webhook at the ingest API with an API key.</p>
          : <ul className="divide-y divide-line rounded-xl border border-line">{e.recent_events.slice(0, 12).map((ev) => (
            <li key={ev.id} className="flex items-center justify-between gap-3 px-3 py-2 text-[13px]">
              <span className="min-w-0"><span className="font-medium text-ink">{ev.kind}</span>
                {ev.message && <span className="block truncate text-xs text-muted">{ev.message}</span>}</span>
              <span className="mono shrink-0 text-xs text-muted">{ev.latency_ms != null ? `${ev.latency_ms} ms · ` : ""}{ago(ev.received_at)}{ev.error ? " · error" : ""}</span>
            </li>))}</ul>}
      </div>
      {canWrite(role) && <form className="space-y-3 rounded-xl border border-line bg-canvas p-4"
        onSubmit={(ev: FormEvent) => { ev.preventDefault(); if (desired.trim()) save.mutate(); }}>
        <Field label="Set desired version" hint="Deployments promote the environment to this version through the approval checkpoint.">
          <input className={inputCls} value={desired} onChange={(ev) => setDesired(ev.target.value)} placeholder={e.desired_version ?? "v1.4.0"} /></Field>
        <Btn type="submit" disabled={!desired.trim() || save.isPending}>{save.isPending ? "Saving…" : "Save desired version"}</Btn>
      </form>}
      {msg && <p className="rounded-lg bg-cobalt/5 px-3 py-2 text-[13px] text-ink">{msg}</p>}
      {canApprove(role) && <div className="border-t border-line pt-4">
        <Btn variant="danger" onClick={() => setConfirmDelete(true)}>Delete environment</Btn>
        <p className="mt-1.5 text-xs text-muted">Removes the environment and its connector. Deployment and audit history is retained.</p>
      </div>}
      <ConfirmModal open={confirmDelete} title="Delete this environment?" danger busy={remove.isPending}
        body={`“${e.name}” will stop reporting and can no longer receive deployments. This cannot be undone.`}
        actionLabel="Delete environment" onClose={() => setConfirmDelete(false)} onConfirm={() => remove.mutate()} />
    </div>}
  </Drawer>;
}

/** Real per-event latency trail from recent telemetry; draws on hover/entry. */
function LatencyTrail({ events }: { events: { id: string; latency_ms: number | null; error: boolean }[] }) {
  const { reduced, dur } = useMotion();
  const pts = events.filter((e) => e.latency_ms != null).slice(0, 24).reverse();
  if (pts.length < 2) return null;
  const max = Math.max(1, ...pts.map((e) => e.latency_ms ?? 0));
  const W = 520, H = 44, pad = 4;
  const X = (i: number) => pad + (i / (pts.length - 1)) * (W - pad * 2);
  const Y = (v: number) => H - pad - (v / max) * (H - pad * 2);
  const d = pts.map((e, i) => `${i === 0 ? "M" : "L"}${X(i).toFixed(1)},${Y(e.latency_ms ?? 0).toFixed(1)}`).join(" ");
  return <div className="group mt-3">
    <p className="mb-1 text-[11px] text-muted">Latency trail · last {pts.length} events · peak {max} ms</p>
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height: H }} role="img" aria-label={`Latency trail, peak ${max} milliseconds`}>
      <motion.path d={d} fill="none" stroke="#7c3aed" strokeWidth="1.8" strokeLinejoin="round"
        initial={{ pathLength: reduced ? 1 : 0 }} whileInView={{ pathLength: 1 }} viewport={{ once: true }}
        transition={{ duration: dur(0.9), ease: "easeOut" }} />
      {pts.map((e, i) => <circle key={e.id} cx={X(i)} cy={Y(e.latency_ms ?? 0)} r="2.2"
        fill={e.error ? "#e11d48" : "#7c3aed"} />)}
    </svg>
  </div>;
}

function Environments() {
  const qc = useQueryClient();
  const role = useAuth((s) => s.role);
  const params = useSearchParams();
  const [openId, setOpenId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [sort, setSort] = useState<"name" | "burn" | "heartbeat">("name");
  const { reduced, spring } = useMotion();
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", client_name: "", kind: "production", connector_type: "https-webhook", connector_endpoint: "", connector_secret: "", sla_target_pct: "99.9", current_version: "" });
  useEffect(() => { setOpenId(params.get("open")); }, [params]);
  const q = useQuery({ queryKey: ["environments"], queryFn: () => api<Environment[]>("/environments") });
  const create = useMutation({
    mutationFn: () => post<Environment>("/environments", {
      name: form.name, client_name: form.client_name, kind: form.kind, connector_type: form.connector_type,
      connector_endpoint: form.connector_endpoint, connector_secret: form.connector_secret || undefined,
      sla_target_pct: Number(form.sla_target_pct), current_version: form.current_version }),
    onSuccess: (env) => { setShowForm(false); setError(null); qc.invalidateQueries({ queryKey: ["environments"] }); qc.invalidateQueries({ queryKey: ["overview"] }); setOpenId(env.id); },
    onError: (e) => setError(errMsg(e)),
  });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return <div className="space-y-5">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h2 className="text-lg font-semibold text-ink">Environments</h2>
        <p className="mt-0.5 text-sm text-muted">Client staging and production systems under FieldPulse operation.</p></div>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented id="env-sort" label="Sort environments" value={sort} onChange={setSort}
          options={[{ value: "name", label: "Name" }, { value: "burn", label: "SLA burn" }, { value: "heartbeat", label: "Heartbeat" }]} />
        {canWrite(role) && <Btn onClick={() => setShowForm((s) => !s)}>{showForm ? "Close form" : "Connect environment"}</Btn>}
      </div>
    </div>
    {showForm && <Card><CardHead title="Connect an environment" sub="Plan limits apply — creation over quota returns a plan-limit error." />
      <form className="grid gap-3 p-5 sm:grid-cols-2" onSubmit={(e: FormEvent) => { e.preventDefault(); create.mutate(); }}>
        <Field label="Environment name"><input className={inputCls} required value={form.name} onChange={set("name")} placeholder="acme-prod-eu" /></Field>
        <Field label="Client name"><input className={inputCls} required value={form.client_name} onChange={set("client_name")} placeholder="Acme Corp" /></Field>
        <Field label="Kind"><select className={inputCls} value={form.kind} onChange={set("kind")}>
          <option value="production">Production</option><option value="staging">Staging</option></select></Field>
        <Field label="Connector type"><select className={inputCls} value={form.connector_type} onChange={set("connector_type")}>
          <option value="https-webhook">HTTPS webhook</option><option value="agent">FieldPulse agent</option>
          <option value="kubernetes">Kubernetes</option><option value="ssh">SSH</option></select></Field>
        <Field label="Connector endpoint"><input className={inputCls} type="url" required value={form.connector_endpoint} onChange={set("connector_endpoint")} placeholder="https://client.example.com/fieldpulse" /></Field>
        <Field label="Connector secret (optional)" hint="Stored server-side and only ever shown masked.">
          <input className={inputCls} type="password" value={form.connector_secret} onChange={set("connector_secret")} autoComplete="off" /></Field>
        <Field label="SLA target (%)"><input className={inputCls} type="number" step="0.01" min="90" max="100" required value={form.sla_target_pct} onChange={set("sla_target_pct")} /></Field>
        <Field label="Current version"><input className={inputCls} required value={form.current_version} onChange={set("current_version")} placeholder="v1.3.2" /></Field>
        {error && <p role="alert" className="rounded-lg bg-rose/5 px-3 py-2 text-[13px] text-rose sm:col-span-2">{error}</p>}
        <div className="sm:col-span-2"><Btn type="submit" disabled={create.isPending}>{create.isPending ? "Connecting…" : "Connect environment"}</Btn></div>
      </form></Card>}
    <Card>
      {q.isPending ? <Skeleton rows={5} /> : q.isError ? <div className="p-5"><ErrorBox error={q.error} retry={() => q.refetch()} /></div>
        : !q.data.length ? <div className="p-5"><Empty title="No environments connected yet"
            sub="Connect the first client environment to start tracking heartbeats, versions and SLA burn."
            action={canWrite(role) ? <Btn onClick={() => setShowForm(true)}>Connect environment</Btn> : undefined} /></div>
        : <div className="overflow-x-auto"><table className={tableCls}>
            <thead><tr className="border-b border-line">
              {["Environment", "Client", "Kind", "Status", "Version", "Uptime", "Burn", "Heartbeat", ""].map((h) => <th key={h} className={thCls}>{h}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-line">{[...q.data].sort((a, b) =>
              sort === "burn" ? b.burn_rate - a.burn_rate
              : sort === "heartbeat" ? new Date(b.last_heartbeat_at ?? 0).getTime() - new Date(a.last_heartbeat_at ?? 0).getTime()
              : a.name.localeCompare(b.name)).map((e) => (
              <motion.tr key={e.id} layout={!reduced} transition={spring} className="hover:bg-canvas">
                <td className={tdCls}><span className="flex items-center gap-2"><HeartbeatRing status={e.status} />
                  {openId === e.id
                    ? <span className="font-medium text-ink">{e.name}</span>
                    : <motion.button layoutId={`env-name-${e.id}`} transition={reduced ? { duration: 0 } : spring}
                        className="font-medium text-ink hover:text-cobalt" onClick={() => setOpenId(e.id)}>{e.name}</motion.button>}
                  </span>
                  <span className="block pl-7 text-xs text-muted">{e.connector_type}</span></td>
                <td className={tdCls}>{e.client_name}</td>
                <td className={tdCls}><Badge value={e.kind} /></td>
                <td className={tdCls}><Badge value={e.status} /></td>
                <td className={`${tdCls} mono text-xs`}>{e.current_version}{e.desired_version && e.desired_version !== e.current_version ? ` → ${e.desired_version}` : ""}</td>
                <td className={`${tdCls} mono text-xs`}>{pct(e.uptime_pct)}</td>
                <td className={`${tdCls} mono text-xs ${e.burn_rate > 2 ? "font-semibold text-rose" : e.burn_rate > 1 ? "text-amber" : ""}`}>{e.burn_rate.toFixed(2)}×</td>
                <td className={`${tdCls} text-xs text-muted`}>{ago(e.last_heartbeat_at)}</td>
                <td className={tdCls}><Btn variant="ghost" onClick={() => setOpenId(e.id)}>Open</Btn></td>
              </motion.tr>))}</tbody></table></div>}
    </Card>
    {openId && <Detail key={openId} id={openId} onClose={() => setOpenId(null)} />}
  </div>;
}
export default function EnvironmentsPage() { return <Suspense fallback={<Card><Skeleton rows={5} /></Card>}><Environments /></Suspense>; }
