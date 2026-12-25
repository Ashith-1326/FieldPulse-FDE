"use client";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api, downloadBundle, errMsg, post } from "@/lib/api";
import { fmtDate } from "@/lib/format";
import type { AuditLog, Bundle } from "@/lib/types";
import { motion } from "framer-motion";
import { Btn, Card, CardHead, Empty, ErrorBox, Field, Skeleton, cx, inputCls, tableCls, tdCls, thCls } from "@/components/ui";
import { Segmented, VerifyChecklist, useMotion } from "@/components/motion";

const ENTITIES = ["", "environment", "deployment", "incident", "member", "api_key", "billing", "bundle"];
const detailText = (d: AuditLog["detail"]) => d == null ? "—" : typeof d === "string" ? d : JSON.stringify(d);

export default function AuditPage() {
  const [entity, setEntity] = useState("");
  const [limit, setLimit] = useState(100);
  const [bundleId, setBundleId] = useState("");
  const [bundle, setBundle] = useState<Bundle | null>(null);
  const [bundleMsg, setBundleMsg] = useState<string | null>(null);
  const [verifyResult, setVerifyResult] = useState<{ valid: boolean; sha256_matches: boolean; signature_valid: boolean } | null>(null);
  const { reduced, dur } = useMotion();
  const params = new URLSearchParams({ limit: String(limit) });
  if (entity) params.set("entity_type", entity);
  const q = useQuery({ queryKey: ["audit", entity, limit], queryFn: () => api<AuditLog[]>(`/audit?${params}`) });
  const lookup = useMutation({ mutationFn: (id: string) => api<Bundle>(`/bundles/${encodeURIComponent(id)}`),
    onSuccess: (b) => { setBundle(b); setBundleMsg(null); }, onError: (e) => { setBundle(null); setBundleMsg(errMsg(e)); } });
  const verify = useMutation({ mutationFn: (id: string) => post<{ valid: boolean; sha256_matches: boolean; signature_valid: boolean }>(`/bundles/${encodeURIComponent(id)}/verify`, {}),
    onSuccess: (r) => { setVerifyResult(r); setBundleMsg(r.valid ? "Bundle verified: SHA-256 matches the manifest and the Ed25519 signature is valid."
      : `Bundle verification failed: sha256_matches=${r.sha256_matches}, signature_valid=${r.signature_valid}.`); },
    onError: (e) => setBundleMsg(errMsg(e)) });
  return <div className="space-y-5">
    <div><h2 className="text-lg font-semibold text-ink">Audit trail</h2>
      <p className="mt-0.5 text-sm text-muted">Every approval, transition and administrative change, attributed to an actor.</p></div>
    <div className="flex flex-wrap items-center gap-2" aria-label="Audit filters">
      <Segmented id="audit-entity" label="Filter by entity" value={entity || "all"}
        onChange={(v) => setEntity(v === "all" ? "" : v)}
        options={ENTITIES.map((e) => ({ value: e || "all", label: e ? e.replace("_", " ") : "All entities" }))} />
      <label className="ml-auto text-xs text-muted">Rows
        <select className={`${inputCls} ml-2 w-auto py-1`} value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
          {[50, 100, 250, 500].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
    </div>
    <Card>
      {q.isPending ? <Skeleton rows={6} /> : q.isError ? <div className="p-5"><ErrorBox error={q.error} retry={() => q.refetch()} /></div>
        : !q.data.length ? <div className="p-5"><Empty title="No audit entries match"
            sub="Actions such as deployment approvals, incident updates and member changes are recorded here as they happen." /></div>
        : <div className="overflow-x-auto"><table className={tableCls}>
            <thead><tr className="border-b border-line">{["When", "Actor", "Action", "Entity", "Detail"].map((h) => <th key={h} className={thCls}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">{q.data.map((a, idx) => (
              <motion.tr key={a.id} className="hover:bg-canvas"
                initial={{ opacity: 0, x: reduced ? 0 : -6 }} animate={{ opacity: 1, x: 0 }}
                transition={{ delay: dur(Math.min(idx, 12) * 0.03), duration: dur(0.25) }}>
                <td className={`${tdCls} whitespace-nowrap text-xs text-muted`}>{fmtDate(a.created_at)}</td>
                <td className={tdCls}>{a.actor_email}</td>
                <td className={`${tdCls} mono text-xs font-medium text-cobalt`}>{a.action}</td>
                <td className={tdCls}><span className="capitalize">{a.entity_type.replace("_", " ")}</span>
                  <span className="mono block max-w-[160px] truncate text-[11px] text-muted">{a.entity_id}</span></td>
                <td className={`${tdCls} max-w-sm text-xs break-words text-muted`}>{detailText(a.detail)}</td>
              </motion.tr>))}</tbody></table></div>}
    </Card>
    <Card><CardHead title="Evidence bundles"
      sub="Deployment bundles are JSON evidence manifests hashed with SHA-256 and signed with Ed25519. Paste a bundle id to inspect, download or verify one." />
      <form className="flex flex-wrap items-end gap-3 p-5" onSubmit={(e: FormEvent) => { e.preventDefault(); if (bundleId.trim()) lookup.mutate(bundleId.trim()); }}>
        <div className="min-w-0 flex-1 basis-64"><Field label="Bundle id">
          <input className={`${inputCls} mono text-xs`} value={bundleId} onChange={(e) => setBundleId(e.target.value)} placeholder="Bundle id from a deployment export" /></Field></div>
        <Btn type="submit" disabled={!bundleId.trim() || lookup.isPending}>{lookup.isPending ? "Looking up…" : "Look up bundle"}</Btn>
        {bundle && <>
          <Btn variant="ghost" onClick={() => downloadBundle(bundle.id).catch((e) => setBundleMsg(errMsg(e)))}>Download JSON</Btn>
          <Btn variant="soft" disabled={verify.isPending} onClick={() => verify.mutate(bundle.id)}>
            {verify.isPending ? "Verifying…" : "Verify signature"}</Btn>
        </>}
      </form>
      {bundle && <dl className="mono space-y-1 border-t border-line px-5 py-4 text-[11px] break-all text-muted">
        <div>bundle {bundle.id}</div><div>deployment {bundle.deployment_id}</div>
        <div>created {fmtDate(bundle.created_at)}</div><div>sha256 {bundle.sha256}</div>
        <div>signature {bundle.signature}</div><div>public key {bundle.public_key}</div>
      </dl>}
      {verifyResult && <div className="border-t border-line px-5 py-4"><VerifyChecklist items={[
        { label: "SHA-256 manifest hash matches", ok: verifyResult.sha256_matches },
        { label: "Ed25519 signature valid", ok: verifyResult.signature_valid },
        { label: "Evidence bundle sealed", ok: verifyResult.valid },
      ]} /></div>}
      {bundleMsg && <p className="border-t border-line px-5 py-3 text-[13px] text-ink">{bundleMsg}</p>}
    </Card>
  </div>;
}
