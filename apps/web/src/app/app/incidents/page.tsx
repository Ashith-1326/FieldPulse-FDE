"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { api, errMsg, patch, post } from "@/lib/api";
import { canWrite, useAuth } from "@/lib/auth-store";
import { countdown, fmtDate } from "@/lib/format";
import type { Environment, Incident, Member } from "@/lib/types";
import { Badge, Btn, Card, Empty, ErrorBox, Field, Skeleton, cx, inputCls, tableCls, tdCls, thCls } from "@/components/ui";

export default function IncidentsPage() {
  const qc = useQueryClient();
  const role = useAuth((s) => s.role);
  const [severity, setSeverity] = useState(""); const [status, setStatus] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [form, setForm] = useState({ environment_id: "", severity: "sev3", title: "", detail: "" });
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const params = new URLSearchParams();
  if (severity) params.set("severity", severity);
  if (status) params.set("status", status);
  const key = ["incidents", severity, status];
  const q = useQuery({ queryKey: key, queryFn: () => api<Incident[]>(`/incidents${params.size ? `?${params}` : ""}`) });
  const members = useQuery({ queryKey: ["members"], queryFn: () => api<Member[]>("/members") });
  const envs = useQuery({ queryKey: ["environments"], queryFn: () => api<Environment[]>("/environments") });
  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) => patch<Incident>(`/incidents/${id}`, body),
    onMutate: async ({ id, body }) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<Incident[]>(key);
      qc.setQueryData<Incident[]>(key, (old) => old?.map((i) => i.id === id ? {
        ...i, ...(body.status ? { status: body.status as Incident["status"] } : {}),
        ...(body.assignee_id !== undefined ? { assignee_id: body.assignee_id as string | null,
          assignee_email: members.data?.find((m) => m.user_id === body.assignee_id)?.email ?? null } : {}),
      } : i));
      return { prev };
    },
    onError: (e, _v, ctx) => { if (ctx?.prev) qc.setQueryData(key, ctx.prev); setError(errMsg(e)); },
    onSettled: () => { qc.invalidateQueries({ queryKey: ["incidents"] }); qc.invalidateQueries({ queryKey: ["overview"] }); },
  });
  const create = useMutation({ mutationFn: () => post<Incident>("/incidents",
      { environment_id: form.environment_id || undefined, severity: form.severity, title: form.title, detail: form.detail }),
    onSuccess: () => { setShowForm(false); setError(null); qc.invalidateQueries({ queryKey: ["incidents"] }); qc.invalidateQueries({ queryKey: ["overview"] }); },
    onError: (e) => setError(errMsg(e)) });
  const sweep = useMutation({ mutationFn: () => post<{ created: Incident[] }>("/incidents/sweep", {}),
    onSuccess: (r) => { setNotice(r.created.length ? `Drift sweep created ${r.created.length} incident${r.created.length === 1 ? "" : "s"} for stale heartbeats or burn rate above 2×.`
        : "Drift sweep complete: no stale production heartbeats and no burn rate above 2×.");
      qc.invalidateQueries({ queryKey: ["incidents"] }); qc.invalidateQueries({ queryKey: ["overview"] }); },
    onError: (e) => setError(errMsg(e)) });
  return <div className="space-y-5">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h2 className="text-lg font-semibold text-ink">Incidents</h2>
        <p className="mt-0.5 text-sm text-muted">Webhook, drift and manual incidents with SLA deadlines.</p></div>
      {canWrite(role) && <div className="flex gap-2">
        <Btn variant="ghost" disabled={sweep.isPending} onClick={() => sweep.mutate()}>{sweep.isPending ? "Sweeping…" : "Run drift sweep"}</Btn>
        <Btn onClick={() => setShowForm((s) => !s)}>{showForm ? "Close form" : "Report incident"}</Btn>
      </div>}
    </div>
    {notice && <p className="rounded-xl border border-emerald/25 bg-emerald/5 px-4 py-3 text-sm text-ink">{notice}</p>}
    {error && <p role="alert" className="rounded-xl border border-rose/25 bg-rose/5 px-4 py-3 text-sm text-rose">{error}</p>}
    {showForm && <Card><form className="grid gap-3 p-5 sm:grid-cols-2" onSubmit={(e: FormEvent) => { e.preventDefault(); create.mutate(); }}>
      <Field label="Title"><input className={inputCls} required value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} placeholder="Elevated error rate on checkout" /></Field>
      <Field label="Severity"><select className={inputCls} value={form.severity} onChange={(e) => setForm((f) => ({ ...f, severity: e.target.value }))}>
        {["sev1", "sev2", "sev3", "sev4"].map((s) => <option key={s} value={s}>{s}</option>)}</select></Field>
      <Field label="Environment (optional)"><select className={inputCls} value={form.environment_id} onChange={(e) => setForm((f) => ({ ...f, environment_id: e.target.value }))}>
        <option value="">No environment</option>{(envs.data ?? []).map((env) => <option key={env.id} value={env.id}>{env.name}</option>)}</select></Field>
      <Field label="Detail"><input className={inputCls} value={form.detail} onChange={(e) => setForm((f) => ({ ...f, detail: e.target.value }))} placeholder="What is happening and who is affected" /></Field>
      <div className="sm:col-span-2"><Btn type="submit" disabled={create.isPending}>{create.isPending ? "Reporting…" : "Report incident"}</Btn></div>
    </form></Card>}
    <div className="flex flex-wrap gap-2" role="group" aria-label="Incident filters">
      {["", "sev1", "sev2", "sev3", "sev4"].map((s) => (
        <button key={s || "all-sev"} onClick={() => setSeverity(s)} aria-pressed={severity === s}
          className={cx("rounded-full border px-3 py-1 text-xs font-medium", severity === s ? "border-cobalt bg-cobalt/10 text-cobalt" : "border-line bg-white text-muted")}>
          {s || "All severities"}</button>))}
      <span className="mx-1 hidden h-6 w-px bg-line sm:block" />
      {["", "open", "acknowledged", "resolved"].map((s) => (
        <button key={s || "all-status"} onClick={() => setStatus(s)} aria-pressed={status === s}
          className={cx("rounded-full border px-3 py-1 text-xs font-medium", status === s ? "border-cobalt bg-cobalt/10 text-cobalt" : "border-line bg-white text-muted")}>
          {s || "All statuses"}</button>))}
    </div>
    <Card>
      {q.isPending ? <Skeleton rows={5} /> : q.isError ? <div className="p-5"><ErrorBox error={q.error} retry={() => q.refetch()} /></div>
        : !q.data.length ? <div className="p-5"><Empty title="No incidents match"
            sub="Adjust the filters, report an incident manually, or run a drift sweep to check stale heartbeats and SLA burn." /></div>
        : <div className="overflow-x-auto"><table className={tableCls}>
            <thead><tr className="border-b border-line">
              {["Incident", "Severity", "Status", "Environment", "SLA deadline", "Assignee", "Actions"].map((h) => <th key={h} className={thCls}>{h}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-line">{q.data.map((i) => {
              const cd = countdown(i.sla_deadline_at, now);
              const closed = i.status === "resolved";
              return <tr key={i.id} className="hover:bg-canvas">
                <td className={tdCls}><p className="font-medium text-ink">{i.title}</p>
                  <p className="text-xs text-muted">{i.source} · {fmtDate(i.created_at)}{i.detail ? ` · ${i.detail}` : ""}</p></td>
                <td className={tdCls}><Badge value={i.severity} /></td>
                <td className={tdCls}><Badge value={i.status} /></td>
                <td className={tdCls}>{i.environment_name ?? "—"}</td>
                <td className={tdCls}>{closed ? <span className="text-xs text-muted">resolved {fmtDate(i.resolved_at)}</span>
                  : <span className={cx("mono text-xs", cd.overdue ? "font-semibold text-rose" : "text-muted")}>{cd.label}
                      <span className="block">{fmtDate(i.sla_deadline_at)}</span></span>}</td>
                <td className={tdCls}>{canWrite(role)
                  ? <select aria-label={`Assign ${i.title}`} className="rounded-lg border border-line bg-white px-2 py-1.5 text-xs"
                      value={i.assignee_id ?? ""} onChange={(e) => update.mutate({ id: i.id, body: { assignee_id: e.target.value || null } })}>
                      <option value="">Unassigned</option>
                      {(members.data ?? []).map((m) => <option key={m.user_id} value={m.user_id}>{m.email}</option>)}
                    </select>
                  : <span className="text-xs text-muted">{i.assignee_email ?? "Unassigned"}</span>}</td>
                <td className={tdCls}>{canWrite(role) && !closed && <div className="flex gap-1.5">
                  {i.status === "open" && <Btn variant="soft" onClick={() => update.mutate({ id: i.id, body: { status: "acknowledged" } })}>Acknowledge</Btn>}
                  <Btn variant="ghost" onClick={() => update.mutate({ id: i.id, body: { status: "resolved" } })}>Resolve</Btn>
                </div>}</td>
              </tr>;
            })}</tbody></table></div>}
    </Card>
  </div>;
}
