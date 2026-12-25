"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { Suspense, useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import { api, downloadBundle, errMsg, post } from "@/lib/api";
import { canApprove, canWrite, useAuth } from "@/lib/auth-store";
import { fmtDate } from "@/lib/format";
import type { Bundle, Deployment, DeploymentState, Environment, Runbook } from "@/lib/types";
import { Badge, Btn, Card, CardHead, ConfirmReasonModal, Drawer, Empty, ErrorBox, Field, Skeleton, inputCls, tableCls, tdCls, thCls } from "@/components/ui";
import { Segmented, StatePipeline, VerifyChecklist, useMotion } from "@/components/motion";

const STATES: DeploymentState[] = ["DRAFT", "VERIFYING", "PROMOTED", "ROLLED_BACK", "AUDITED", "FAILED"];
const ACTIONS: Record<string, { label: string; body: string; danger?: boolean }> = {
  verify: { label: "Verify deployment", body: "Approval checkpoint: moving from draft to verifying confirms the dry-run diff was reviewed. A reason is required and recorded." },
  promote: { label: "Promote to environment", body: "Approval checkpoint: the environment current version becomes the target version. The previous promoted release is recorded for rollback." },
  rollback: { label: "Roll back deployment", body: "Approval checkpoint: the environment version is restored to the version before this deployment.", danger: true },
  audit: { label: "Mark audited", body: "Approval checkpoint: closes this deployment as reviewed. Export the signed evidence bundle before or after auditing." },
};
const NEXT: Record<DeploymentState, string[]> = {
  DRAFT: ["verify"], VERIFYING: ["promote", "rollback"], PROMOTED: ["rollback", "audit"],
  ROLLED_BACK: ["audit"], AUDITED: [], FAILED: [],
};

function Detail({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const role = useAuth((s) => s.role);
  const { reduced: reduce, dur, spring } = useMotion();
  const q = useQuery({ queryKey: ["deployment", id], queryFn: () => api<Deployment>(`/deployments/${id}`) });
  const [action, setAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [bundle, setBundle] = useState<Bundle | null>(null);
  const [bundleMsg, setBundleMsg] = useState<string | null>(null);
  const [verifyResult, setVerifyResult] = useState<{ valid: boolean; sha256_matches: boolean; signature_valid: boolean } | null>(null);
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["deployment", id] }); qc.invalidateQueries({ queryKey: ["deployments"] });
    qc.invalidateQueries({ queryKey: ["environments"] }); qc.invalidateQueries({ queryKey: ["overview"] }); qc.invalidateQueries({ queryKey: ["audit"] });
  };
  const transition = useMutation({
    mutationFn: ({ name, reason }: { name: string; reason: string }) =>
      post<Deployment>(`/deployments/${id}/${name}`, { confirm: true, reason }),
    onSuccess: () => { setAction(null); setActionError(null); invalidate(); },
    onError: (e) => setActionError(errMsg(e)),
  });
  const dryRun = useMutation({ mutationFn: () => post<Deployment>(`/deployments/${id}/dry-run`, {}),
    onSuccess: invalidate, onError: (e) => setBundleMsg(errMsg(e)) });
  const exportBundle = useMutation({ mutationFn: () => post<Bundle>(`/deployments/${id}/bundle`, {}),
    onSuccess: (b) => { setBundle(b); setBundleMsg("Evidence bundle created and Ed25519-signed. Download it or verify the signature below."); },
    onError: (e) => setBundleMsg(errMsg(e)) });
  const verifyBundle = useMutation({ mutationFn: (bid: string) => post<{ valid: boolean; sha256_matches: boolean; signature_valid: boolean }>(`/bundles/${bid}/verify`, {}),
    onSuccess: (r) => { setVerifyResult(r); setBundleMsg(r.valid ? "Bundle verified: SHA-256 matches and the Ed25519 signature is valid."
      : `Bundle verification failed: sha256_matches=${r.sha256_matches}, signature_valid=${r.signature_valid}.`); },
    onError: (e) => setBundleMsg(errMsg(e)) });
  const d = q.data;
  return <Drawer open onClose={onClose} morphId={`dep-name-${id}`} title={d ? `${d.environment_name} deployment` : "Deployment"}
    sub={d ? `${d.from_version} → ${d.to_version} · ${d.runbook_name}` : undefined}>
    {q.isPending ? <Skeleton rows={6} /> : q.isError ? <ErrorBox error={q.error} retry={() => q.refetch()} /> : d && <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2"><Badge value={d.state} />
        <span className="text-xs text-muted">Created by {d.created_by} · {fmtDate(d.created_at)}</span></div>
      {d.approved_by && <p className="rounded-lg bg-canvas px-3 py-2 text-[13px] text-muted">
        Approved by <span className="font-medium text-ink">{d.approved_by}</span>{d.approval_reason ? <> — “{d.approval_reason}”</> : null}</p>}
      <div className="rounded-xl border border-line bg-white px-3 py-2">
        <StatePipeline state={d.state} />
      </div>
      <div>
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-ink">Dry-run diff</h3>
          {d.state === "DRAFT" && canWrite(role) && <Btn variant="soft" disabled={dryRun.isPending} onClick={() => dryRun.mutate()}>
            {dryRun.isPending ? "Recomputing…" : "Recompute dry-run"}</Btn>}
        </div>
        {!d.dry_run_diff.length ? <p className="text-sm text-muted">No differences detected between the current and desired state.</p>
          : <div className="overflow-x-auto rounded-xl border border-line"><table className={tableCls}>
            <thead><tr className="border-b border-line bg-canvas">{["Field", "Current", "Desired", "Change"].map((h) => <th key={h} className={thCls}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">{d.dry_run_diff.map((row, i) => (
              <motion.tr key={i} initial={{ opacity: 0, x: reduce ? 0 : -10 }} animate={{ opacity: 1, x: 0 }}
                transition={{ delay: dur(i * 0.06), duration: dur(0.28), ease: "easeOut" }}>
                <td className={`${tdCls} font-medium`}>{row.field}</td>
                <td className={`${tdCls} mono text-xs text-muted`}>{row.current}</td>
                <td className={`${tdCls} mono text-xs font-medium text-cobalt`}>{row.desired}</td>
                <td className={tdCls}>{row.change}</td></motion.tr>))}</tbody></table></div>}
      </div>
      <div>
        <h3 className="mb-3 text-sm font-semibold text-ink">State timeline</h3>
        <ol className="relative space-y-4 border-l border-line pl-5">
          {d.transitions.map((t, i) => {
            const active = i === d.transitions.length - 1;
            return <li key={i} className="relative">
              <span className="absolute top-1 -left-[25px] flex h-2.5 w-2.5">
                {active && !reduce && <motion.span className="absolute inline-flex h-full w-full rounded-full bg-cobalt"
                  animate={{ scale: [1, 2.2], opacity: [0.5, 0] }} transition={{ duration: 1.6, repeat: Infinity, ease: "easeOut" }} />}
                <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${active ? "bg-cobalt" : "bg-slate-300"}`} />
              </span>
              <p className="text-[13px]"><span className="font-medium text-ink">{t.from_state ? `${t.from_state.toLowerCase()} → ` : ""}{t.to_state.toLowerCase()}</span>
                <span className="text-muted"> · {t.actor} · {fmtDate(t.at)}</span></p>
              {t.reason && <p className="mt-0.5 text-xs text-muted">“{t.reason}”</p>}
            </li>;
          })}
          {!d.transitions.length && <li className="text-sm text-muted">No transitions recorded yet.</li>}
        </ol>
      </div>
      {canApprove(role) && NEXT[d.state].length > 0 && <div className="flex flex-wrap gap-2 border-t border-line pt-4">
        {NEXT[d.state].map((name) => (
          <Btn key={name} variant={ACTIONS[name]?.danger ? "danger" : "primary"} onClick={() => { setActionError(null); setAction(name); }}>
            {ACTIONS[name]?.label}</Btn>))}
      </div>}
      {role === "viewer" && <p className="text-xs text-muted">Your viewer role is read-only. An owner or FDE approves deployment transitions.</p>}
      <div className="rounded-xl border border-line bg-canvas p-4">
        <h3 className="text-sm font-semibold text-ink">Evidence bundle</h3>
        <p className="mt-1 text-[13px] text-muted">Exports a JSON evidence bundle for this deployment, hashed with SHA-256 and signed with Ed25519, for client audit.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Btn variant="ghost" disabled={exportBundle.isPending} onClick={() => exportBundle.mutate()}>
            {exportBundle.isPending ? "Signing…" : "Export signed bundle"}</Btn>
          {bundle && <>
            <Btn variant="ghost" onClick={() => downloadBundle(bundle.id).catch((e) => setBundleMsg(errMsg(e)))}>Download JSON</Btn>
            <Btn variant="soft" disabled={verifyBundle.isPending} onClick={() => verifyBundle.mutate(bundle.id)}>
              {verifyBundle.isPending ? "Verifying…" : "Verify signature"}</Btn>
          </>}
        </div>
        {bundle && <dl className="mono mt-3 space-y-1 text-[11px] break-all text-muted">
          <div>bundle {bundle.id}</div><div>sha256 {bundle.sha256}</div><div>signature {bundle.signature}</div>
        </dl>}
        {verifyResult && <div className="mt-3"><VerifyChecklist items={[
          { label: "SHA-256 manifest hash matches", ok: verifyResult.sha256_matches },
          { label: "Ed25519 signature valid", ok: verifyResult.signature_valid },
          { label: "Evidence bundle sealed", ok: verifyResult.valid },
        ]} /></div>}
        {bundleMsg && <p className="mt-2 text-[13px] text-ink">{bundleMsg}</p>}
      </div>
      {action && ACTIONS[action] && <ConfirmReasonModal open title={ACTIONS[action].label} body={ACTIONS[action].body}
        actionLabel={ACTIONS[action].label} danger={ACTIONS[action].danger} busy={transition.isPending} error={actionError}
        onClose={() => setAction(null)} onConfirm={(reason) => transition.mutate({ name: action, reason })} />}
    </div>}
  </Drawer>;
}

function Deployments() {
  const qc = useQueryClient();
  const role = useAuth((s) => s.role);
  const params = useSearchParams();
  const [openId, setOpenId] = useState<string | null>(null);
  const [stateFilter, setStateFilter] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ environment_id: "", runbook_id: "", to_version: "" });
  const [runbook, setRunbook] = useState({ name: "", description: "", steps: "Pre-flight checks:check\nDeploy release:deploy\nVerify health:verify\nNotify client:notify" });
  useEffect(() => { setOpenId(params.get("open")); }, [params]);
  const q = useQuery({ queryKey: ["deployments", stateFilter], queryFn: () => api<Deployment[]>(`/deployments${stateFilter ? `?state=${stateFilter}` : ""}`) });
  const envs = useQuery({ queryKey: ["environments"], queryFn: () => api<Environment[]>("/environments") });
  const runbooks = useQuery({ queryKey: ["runbooks"], queryFn: () => api<Runbook[]>("/runbooks") });
  const createRunbook = useMutation({
    mutationFn: () => post<Runbook>("/runbooks", { name: runbook.name, description: runbook.description,
      steps: runbook.steps.split("\n").filter((l) => l.trim()).map((line, i) => {
        const cut = line.lastIndexOf(":");
        const title = (cut > 0 ? line.slice(0, cut) : line).trim();
        const kind = cut > 0 ? line.slice(cut + 1).trim() : "";
        return { order: i + 1, title: title || `Step ${i + 1}`, kind: ["check", "deploy", "verify", "notify"].includes(kind ?? "") ? kind : "check" };
      }) }),
    onSuccess: (r) => { setError(null); setForm((f) => ({ ...f, runbook_id: r.id })); qc.invalidateQueries({ queryKey: ["runbooks"] }); },
    onError: (e) => setError(errMsg(e)),
  });
  const create = useMutation({
    mutationFn: () => post<Deployment>("/deployments", form),
    onSuccess: (d) => { setShowForm(false); setError(null); qc.invalidateQueries({ queryKey: ["deployments"] }); qc.invalidateQueries({ queryKey: ["overview"] }); setOpenId(d.id); },
    onError: (e) => setError(errMsg(e)),
  });
  return <div className="space-y-5">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h2 className="text-lg font-semibold text-ink">Deployments</h2>
        <p className="mt-0.5 text-sm text-muted">Runbook releases with dry-run diffs and approval checkpoints.</p></div>
      <div className="flex items-center gap-2">
        <Segmented id="dep-state" label="Filter by state" value={stateFilter || "ALL"}
          onChange={(v) => setStateFilter(v === "ALL" ? "" : v)}
          options={[{ value: "ALL", label: "All" }, ...STATES.map((st) => ({ value: st, label: st.toLowerCase().replace("_", " ") }))]} />
        {canWrite(role) && <Btn onClick={() => setShowForm((s) => !s)}>{showForm ? "Close form" : "New deployment"}</Btn>}
      </div>
    </div>
    {showForm && <div className="grid gap-5 xl:grid-cols-2">
      <Card><CardHead title="New deployment" sub="Starts as a draft with a computed dry-run diff." />
        <form className="space-y-3 p-5" onSubmit={(e: FormEvent) => { e.preventDefault(); create.mutate(); }}>
          <Field label="Environment"><select className={inputCls} required value={form.environment_id}
            onChange={(e) => setForm((f) => ({ ...f, environment_id: e.target.value }))}>
            <option value="">Select an environment</option>
            {(envs.data ?? []).map((env) => <option key={env.id} value={env.id}>{env.name} ({env.client_name}, {env.current_version})</option>)}
          </select></Field>
          <Field label="Runbook"><select className={inputCls} required value={form.runbook_id}
            onChange={(e) => setForm((f) => ({ ...f, runbook_id: e.target.value }))}>
            <option value="">Select a runbook</option>
            {(runbooks.data ?? []).map((r) => <option key={r.id} value={r.id}>{r.name} ({r.steps.length} steps)</option>)}
          </select></Field>
          <Field label="Target version"><input className={inputCls} required value={form.to_version}
            onChange={(e) => setForm((f) => ({ ...f, to_version: e.target.value }))} placeholder="v1.4.0" /></Field>
          {(envs.isError || runbooks.isError) && <p role="alert" className="rounded-lg bg-rose/5 px-3 py-2 text-[13px] text-rose">
            Could not load {envs.isError ? "environments" : "runbooks"}: {errMsg(envs.error ?? runbooks.error)}{" "}
            <button type="button" className="font-medium underline" onClick={() => { envs.refetch(); runbooks.refetch(); }}>Retry</button></p>}
          {!envs.isPending && !envs.isError && !envs.data?.length && <p className="text-[13px] text-muted">No environments yet — connect one on the Environments page first.</p>}
          {!runbooks.isPending && !runbooks.isError && !runbooks.data?.length && <p className="text-[13px] text-muted">No runbooks yet — save one with the form beside this one.</p>}
          {error && <p role="alert" className="rounded-lg bg-rose/5 px-3 py-2 text-[13px] text-rose">{error}</p>}
          <Btn type="submit" disabled={create.isPending || envs.isPending || runbooks.isPending || envs.isError || runbooks.isError}>
            {create.isPending ? "Creating draft…" : "Create draft deployment"}</Btn>
        </form></Card>
      <Card><CardHead title="New runbook" sub="One step per line as “Title:kind” where kind is check, deploy, verify or notify." />
        <form className="space-y-3 p-5" onSubmit={(e: FormEvent) => { e.preventDefault(); createRunbook.mutate(); }}>
          <Field label="Runbook name"><input className={inputCls} required value={runbook.name}
            onChange={(e) => setRunbook((r) => ({ ...r, name: e.target.value }))} placeholder="Standard client release" /></Field>
          <Field label="Description"><input className={inputCls} value={runbook.description}
            onChange={(e) => setRunbook((r) => ({ ...r, description: e.target.value }))} placeholder="What this runbook is for" /></Field>
          <Field label="Steps"><textarea className={`${inputCls} mono text-xs`} rows={5} value={runbook.steps}
            onChange={(e) => setRunbook((r) => ({ ...r, steps: e.target.value }))} /></Field>
          <Btn type="submit" variant="soft" disabled={createRunbook.isPending}>{createRunbook.isPending ? "Saving…" : "Save runbook"}</Btn>
        </form></Card>
    </div>}
    <Card>
      {q.isPending ? <Skeleton rows={5} /> : q.isError ? <div className="p-5"><ErrorBox error={q.error} retry={() => q.refetch()} /></div>
        : !q.data.length ? <div className="p-5"><Empty title={stateFilter ? "No deployments in this state" : "No deployments yet"}
            sub="Create a draft deployment from a runbook; the dry-run diff is computed before any approval."
            action={canWrite(role) && !stateFilter ? <Btn onClick={() => setShowForm(true)}>New deployment</Btn> : undefined} /></div>
        : <div className="overflow-x-auto"><table className={tableCls}>
            <thead><tr className="border-b border-line">
              {["Environment", "Release", "Runbook", "State", "Created by", "Created", ""].map((h) => <th key={h} className={thCls}>{h}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-line">{q.data.map((d) => (
              <tr key={d.id} className="hover:bg-canvas">
                <td className={tdCls}>{openId === d.id
                  ? <span className="font-medium text-ink">{d.environment_name} deployment</span>
                  : <motion.button layoutId={`dep-name-${d.id}`} className="font-medium text-ink hover:text-cobalt"
                      onClick={() => setOpenId(d.id)}>{d.environment_name} deployment</motion.button>}</td>
                <td className={`${tdCls} mono text-xs`}>{d.from_version} → {d.to_version}</td>
                <td className={tdCls}>{d.runbook_name}</td>
                <td className={tdCls}><Badge value={d.state} /></td>
                <td className={`${tdCls} text-xs text-muted`}>{d.created_by}</td>
                <td className={`${tdCls} text-xs text-muted`}>{fmtDate(d.created_at)}</td>
                <td className={tdCls}><Btn variant="ghost" onClick={() => setOpenId(d.id)}>Open</Btn></td>
              </tr>))}</tbody></table></div>}
    </Card>
    {openId && <Detail key={openId} id={openId} onClose={() => setOpenId(null)} />}
  </div>;
}
export default function DeploymentsPage() { return <Suspense fallback={<Card><Skeleton rows={5} /></Card>}><Deployments /></Suspense>; }
