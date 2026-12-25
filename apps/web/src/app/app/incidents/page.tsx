"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, errMsg, patch, post } from "@/lib/api";
import { canWrite, useAuth } from "@/lib/auth-store";
import { countdown, fmtDate } from "@/lib/format";
import type { Environment, Incident, Member, Role } from "@/lib/types";
import { AnimatePresence, motion } from "framer-motion";
import { Badge, Btn, Card, Empty, ErrorBox, Field, Skeleton, cx, inputCls, tableCls, tdCls, thCls } from "@/components/ui";
import { Segmented, SlaRing, useMotion, useSpotlight } from "@/components/motion";
import type { Incident as IncidentT } from "@/lib/types";

function IncidentRow({ i, now, role, members, exiting, onUpdate, onResolve }: {
  i: IncidentT; now: number; role: Role | null; members: { user_id: string; email: string }[] | undefined;
  exiting: boolean;
  onUpdate: (id: string, body: Record<string, unknown>) => void;
  onResolve: (id: string) => void;
}) {
  const { ref, onMouseMove } = useSpotlight<HTMLTableRowElement>();
  const { reduced } = useMotion();
  const cd = countdown(i.sla_deadline_at, now);
  const closed = i.status === "resolved";
  return (
    <motion.tr ref={ref} onMouseMove={onMouseMove} layout={!reduced}
      className="fp-spotlight hover:bg-canvas"
      initial={{ opacity: 0, y: reduced ? 0 : 6 }} animate={{ opacity: 1, y: 0, x: exiting && !reduced ? 48 : 0 }}
      exit={{ opacity: 0, x: reduced ? 0 : 64 }} transition={{ duration: reduced ? 0 : 0.28, ease: "easeOut" }}>
      <td className={tdCls}><p className="font-medium text-ink">{i.title}</p>
        <p className="text-xs text-muted">{i.source} · {fmtDate(i.created_at)}{i.detail ? ` · ${i.detail}` : ""}</p></td>
      <td className={tdCls}><Badge value={i.severity} /></td>
      <td className={tdCls}><Badge value={i.status} /></td>
      <td className={tdCls}>{i.environment_name ?? "—"}</td>
      <td className={tdCls}>{closed ? <span className="text-xs text-muted">resolved {fmtDate(i.resolved_at)}</span>
        : <span className="flex items-center gap-2"><SlaRing createdAt={i.created_at} deadlineAt={i.sla_deadline_at} now={now} />
            <span className={cx("mono text-xs", cd.overdue ? "font-semibold text-rose" : "text-muted")}>{cd.label}
              <span className="block">{fmtDate(i.sla_deadline_at)}</span></span></span>}</td>
      <td className={tdCls}>{canWrite(role)
        ? <select aria-label={`Assign ${i.title}`} className="rounded-lg border border-line bg-white px-2 py-1.5 text-xs"
            value={i.assignee_id ?? ""} onChange={(e) => onUpdate(i.id, { assignee_id: e.target.value || null })}>
            <option value="">Unassigned</option>
            {(members ?? []).map((m) => <option key={m.user_id} value={m.user_id}>{m.email}</option>)}
          </select>
        : <span className="text-xs text-muted">{i.assignee_email ?? "Unassigned"}</span>}</td>
      <td className={tdCls}>{canWrite(role) && !closed && <div className="flex gap-1.5">
        {i.status === "open" && <Btn variant="soft" onClick={() => onUpdate(i.id, { status: "acknowledged" })}>Acknowledge</Btn>}
        <Btn variant="ghost" disabled={exiting} onClick={() => onResolve(i.id)}>Resolve</Btn>
      </div>}</td>
    </motion.tr>
  );
}

export default function IncidentsPage() {
  const qc = useQueryClient();
  const role = useAuth((s) => s.role);
  const [severity, setSeverity] = useState(""); const [status, setStatus] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [now, setNow] = useState(0); // set on mount: SSR/hydration agree
  const [exiting, setExiting] = useState<string | null>(null);
  const resolveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (resolveTimer.current) clearTimeout(resolveTimer.current); }, []);
  const { reduced } = useMotion();
  const [form, setForm] = useState({ environment_id: "", severity: "sev3", title: "", detail: "" });
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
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
    {(members.isError || envs.isError) && <p role="alert" className="rounded-xl border border-rose/25 bg-rose/5 px-4 py-3 text-sm text-rose">
      Could not load {members.isError ? "members for assignment" : "environments"}: {errMsg(members.error ?? envs.error)}{" "}
      <button type="button" className="font-medium underline" onClick={() => { members.refetch(); envs.refetch(); }}>Retry</button></p>}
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
    <div className="flex flex-wrap items-center gap-2" aria-label="Incident filters">
      <Segmented id="inc-severity" label="Filter by severity" value={severity || "all"}
        onChange={(v) => setSeverity(v === "all" ? "" : v)}
        options={[{ value: "all", label: "All severities" }, ...["sev1", "sev2", "sev3", "sev4"].map((s) => ({ value: s, label: s }))]} />
      <Segmented id="inc-status" label="Filter by status" value={status || "all"}
        onChange={(v) => setStatus(v === "all" ? "" : v)}
        options={[{ value: "all", label: "All statuses" }, ...["open", "acknowledged", "resolved"].map((s) => ({ value: s, label: s }))]} />
    </div>
    <Card>
      {q.isPending ? <Skeleton rows={5} /> : q.isError ? <div className="p-5"><ErrorBox error={q.error} retry={() => q.refetch()} /></div>
        : !q.data.length ? <div className="p-5"><Empty title="No incidents match"
            sub="Adjust the filters, report an incident manually, or run a drift sweep to check stale heartbeats and SLA burn." /></div>
        : <div className="overflow-x-auto"><table className={tableCls}>
            <thead><tr className="border-b border-line">
              {["Incident", "Severity", "Status", "Environment", "SLA deadline", "Assignee", "Actions"].map((h) => <th key={h} className={thCls}>{h}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-line"><AnimatePresence initial={false}>
              {q.data.map((i) => (
                <IncidentRow key={i.id} i={i} now={now} role={role} members={members.data}
                  exiting={exiting === i.id}
                  onUpdate={(id, body) => update.mutate({ id, body })}
                  onResolve={(id) => {
                    if (exiting) return;
                    if (reduced) { update.mutate({ id, body: { status: "resolved" } }); return; }
                    setExiting(id);
                    resolveTimer.current = setTimeout(() => { update.mutate({ id, body: { status: "resolved" } }); setExiting(null); }, 240);
                  }} />
              ))}
            </AnimatePresence></tbody></table></div>}
    </Card>
  </div>;
}
