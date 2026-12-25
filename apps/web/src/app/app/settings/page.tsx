"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api, del, errMsg, patch, post } from "@/lib/api";
import { canApprove, useAuth } from "@/lib/auth-store";
import { ago, fmtDate } from "@/lib/format";
import type { ApiKey, Member, Role } from "@/lib/types";
import { motion } from "framer-motion";
import { Badge, Btn, Card, CardHead, ConfirmModal, Empty, ErrorBox, Field, Skeleton, inputCls, tableCls, tdCls, thCls } from "@/components/ui";
import { useMotion } from "@/components/motion";

const ROLES: Role[] = ["owner", "fde", "client_admin", "viewer"];
const SCOPES = ["ingest", "read", "write"];

export default function SettingsPage() {
  const { reduced, dur } = useMotion();
  const qc = useQueryClient();
  const { role, org, user } = useAuth();
  const isOwner = role === "owner";
  const [error, setError] = useState<string | null>(null);
  const [memberForm, setMemberForm] = useState({ email: "", password: "", role: "viewer" as Role });
  const [keyForm, setKeyForm] = useState({ name: "", scopes: ["ingest"] as string[] });
  const [newKey, setNewKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [removeMember, setRemoveMember] = useState<Member | null>(null);
  const [revokeKey, setRevokeKey] = useState<ApiKey | null>(null);
  const members = useQuery({ queryKey: ["members"], queryFn: () => api<Member[]>("/members") });
  const keys = useQuery({ queryKey: ["api-keys"], queryFn: () => api<ApiKey[]>("/api-keys") });
  const fail = (e: unknown) => setError(errMsg(e));
  const addMember = useMutation({ mutationFn: () => post<Member>("/members", memberForm),
    onSuccess: () => { setError(null); setMemberForm({ email: "", password: "", role: "viewer" }); qc.invalidateQueries({ queryKey: ["members"] }); qc.invalidateQueries({ queryKey: ["overview"] }); },
    onError: fail });
  const changeRole = useMutation({ mutationFn: ({ id, r }: { id: string; r: Role }) => patch(`/members/${id}`, { role: r }),
    onSuccess: () => { setError(null); qc.invalidateQueries({ queryKey: ["members"] }); }, onError: fail });
  const deleteMember = useMutation({ mutationFn: (id: string) => del(`/members/${id}?confirm=true`),
    onSuccess: () => { setRemoveMember(null); qc.invalidateQueries({ queryKey: ["members"] }); qc.invalidateQueries({ queryKey: ["overview"] }); }, onError: fail });
  const createKey = useMutation({ mutationFn: () => post<{ id: string; name: string; scopes: string[]; key: string }>("/api-keys", keyForm),
    onSuccess: (r) => { setError(null); setNewKey(r.key); setCopied(false); setKeyForm({ name: "", scopes: ["ingest"] }); qc.invalidateQueries({ queryKey: ["api-keys"] }); },
    onError: fail });
  const deleteKey = useMutation({ mutationFn: (id: string) => del(`/api-keys/${id}?confirm=true`),
    onSuccess: () => { setRevokeKey(null); qc.invalidateQueries({ queryKey: ["api-keys"] }); }, onError: fail });
  const me = useQuery({ queryKey: ["me"], queryFn: () => api<{ mfa_enabled?: boolean }>("/auth/me") });
  const [mfaSecret, setMfaSecret] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [disableForm, setDisableForm] = useState({ password: "", code: "" });
  const enrollMfa = useMutation({ mutationFn: () => post<{ secret: string }>("/auth/mfa/totp/enroll"),
    onSuccess: (r) => { setError(null); setMfaSecret(r.secret); }, onError: fail });
  const verifyMfa = useMutation({ mutationFn: () => post<{ recovery_codes: string[] }>("/auth/mfa/totp/verify", { code: mfaCode }),
    onSuccess: (r) => { setError(null); setRecoveryCodes(r.recovery_codes); setMfaSecret(null); setMfaCode(""); qc.invalidateQueries({ queryKey: ["me"] }); }, onError: fail });
  const disableMfa = useMutation({ mutationFn: () => post("/auth/mfa/totp/disable", disableForm),
    onSuccess: () => { setError(null); setDisableForm({ password: "", code: "" }); qc.invalidateQueries({ queryKey: ["me"] }); }, onError: fail });
  const logoutAll = useMutation({ mutationFn: () => post("/auth/logout-all"),
    onSuccess: () => { window.location.href = "/login"; }, onError: fail });
  return <div className="space-y-5">
    <div><h2 className="text-lg font-semibold text-ink">Settings</h2>
      <p className="mt-0.5 flex flex-wrap items-center gap-2 text-sm text-muted">
        {org?.name} · signed in as {user?.email} · role {role?.replace("_", " ")}
        {org?.sandbox && <Badge value="sandbox" label="Sandbox Tenant" />}</p></div>
    {error && <p role="alert" className="rounded-xl border border-rose/25 bg-rose/5 px-4 py-3 text-sm text-rose">{error}</p>}
    <Card><CardHead title="Members and roles"
      sub="Owners manage members. FDEs and client admins can write; viewers are read-only. Seat limits are plan-gated." />
      {members.isPending ? <Skeleton rows={3} /> : members.isError ? <div className="p-5"><ErrorBox error={members.error} retry={() => members.refetch()} /></div>
        : !members.data.length ? <div className="p-5"><Empty title="No members found" sub="Workspace members and their roles will appear here." /></div>
        : <div className="overflow-x-auto"><table className={tableCls}>
            <thead><tr className="border-b border-line">{["Member", "Role", "Joined", ""].map((h) => <th key={h} className={thCls}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">{members.data.map((m, idx) => (
              <motion.tr key={m.user_id} className="hover:bg-canvas"
                initial={{ opacity: 0, y: reduced ? 0 : 5 }} animate={{ opacity: 1, y: 0 }}
                transition={{ delay: dur(Math.min(idx, 8) * 0.04), duration: dur(0.25) }}>
                <td className={`${tdCls} font-medium text-ink`}>{m.email}{m.email === user?.email && <span className="ml-2 text-xs text-muted">(you)</span>}</td>
                <td className={tdCls}>{isOwner
                  ? <select aria-label={`Role for ${m.email}`} className="rounded-lg border border-line bg-white px-2 py-1.5 text-xs capitalize"
                      value={m.role} onChange={(e) => changeRole.mutate({ id: m.user_id, r: e.target.value as Role })}>
                      {ROLES.map((r) => <option key={r} value={r}>{r.replace("_", " ")}</option>)}</select>
                  : <span className="capitalize">{m.role.replace("_", " ")}</span>}</td>
                <td className={`${tdCls} text-xs text-muted`}>{fmtDate(m.created_at)}</td>
                <td className={tdCls}>{isOwner && m.email !== user?.email &&
                  <Btn variant="ghost" onClick={() => setRemoveMember(m)}>Remove</Btn>}</td>
              </motion.tr>))}</tbody></table></div>}
      {isOwner && <form className="grid gap-3 border-t border-line p-5 sm:grid-cols-2 lg:grid-cols-4"
        onSubmit={(e: FormEvent) => { e.preventDefault(); addMember.mutate(); }}>
        <Field label="New member email"><input className={inputCls} type="email" required value={memberForm.email}
          onChange={(e) => setMemberForm((f) => ({ ...f, email: e.target.value }))} /></Field>
        <Field label="Temporary password"><input className={inputCls} type="password" required minLength={10} value={memberForm.password}
          onChange={(e) => setMemberForm((f) => ({ ...f, password: e.target.value }))} autoComplete="new-password" /></Field>
        <Field label="Role"><select className={inputCls} value={memberForm.role}
          onChange={(e) => setMemberForm((f) => ({ ...f, role: e.target.value as Role }))}>
          {ROLES.map((r) => <option key={r} value={r}>{r.replace("_", " ")}</option>)}</select></Field>
        <div className="flex items-end"><Btn type="submit" disabled={addMember.isPending}>{addMember.isPending ? "Adding…" : "Add member"}</Btn></div>
      </form>}
    </Card>
    <Card><CardHead title="API keys"
      sub="Keys authenticate telemetry ingest and API access via the X-API-Key header. The secret is shown once at creation and never again." />
      {newKey && <div className="border-b border-line bg-amber/5 px-5 py-4">
        <p className="text-sm font-semibold text-ink">Copy this key now — it will not be shown again</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <code className="mono rounded-lg border border-line bg-white px-3 py-2 text-xs break-all">{newKey}</code>
          <Btn variant="soft" onClick={async () => {
            try { await navigator.clipboard.writeText(newKey); setCopied(true); }
            catch { setError("Copy failed — select the key text and copy it manually before dismissing."); }
          }}>
            {copied ? "Copied" : "Copy key"}</Btn>
          <Btn variant="ghost" onClick={() => setNewKey(null)}>Dismiss</Btn>
        </div>
      </div>}
      {keys.isPending ? <Skeleton rows={3} /> : keys.isError ? <div className="p-5"><ErrorBox error={keys.error} retry={() => keys.refetch()} /></div>
        : !keys.data.length ? <div className="p-5"><Empty title="No API keys yet"
            sub="Create an ingest-scoped key so client environments can report heartbeats and telemetry." /></div>
        : <div className="overflow-x-auto"><table className={tableCls}>
            <thead><tr className="border-b border-line">{["Name", "Prefix", "Scopes", "Created", "Last used", ""].map((h) => <th key={h} className={thCls}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">{keys.data.map((k, idx) => (
              <motion.tr key={k.id} className="hover:bg-canvas"
                initial={{ opacity: 0, y: reduced ? 0 : 5 }} animate={{ opacity: 1, y: 0 }}
                transition={{ delay: dur(Math.min(idx, 8) * 0.04), duration: dur(0.25) }}>
                <td className={`${tdCls} font-medium text-ink`}>{k.name}</td>
                <td className={`${tdCls} mono text-xs`}>{k.prefix}…</td>
                <td className={tdCls}><span className="flex flex-wrap gap-1">{k.scopes.map((s) =>
                  <span key={s} className="rounded-full bg-violet/10 px-2 py-0.5 text-[11px] font-medium text-violet">{s}</span>)}</span></td>
                <td className={`${tdCls} text-xs text-muted`}>{fmtDate(k.created_at)}</td>
                <td className={`${tdCls} text-xs text-muted`}>{k.last_used_at ? ago(k.last_used_at) : "never"}</td>
                <td className={tdCls}>{canApprove(role) && <Btn variant="ghost" onClick={() => setRevokeKey(k)}>Revoke</Btn>}</td>
              </motion.tr>))}</tbody></table></div>}
      {canApprove(role) && <form className="grid gap-3 border-t border-line p-5 sm:grid-cols-[1fr_auto_auto]"
        onSubmit={(e: FormEvent) => { e.preventDefault(); createKey.mutate(); }}>
        <Field label="Key name"><input className={inputCls} required value={keyForm.name}
          onChange={(e) => setKeyForm((f) => ({ ...f, name: e.target.value }))} placeholder="acme-prod ingest" /></Field>
        <fieldset><legend className="mb-1 text-xs font-medium text-ink">Scopes</legend>
          <div className="flex gap-3 pt-1.5">{SCOPES.map((s) => (
            <label key={s} className="flex items-center gap-1.5 text-[13px] capitalize">
              <input type="checkbox" className="h-4 w-4 accent-[#2563eb]" checked={keyForm.scopes.includes(s)}
                onChange={(e) => setKeyForm((f) => ({ ...f, scopes: e.target.checked ? [...f.scopes, s] : f.scopes.filter((x) => x !== s) }))} />{s}
            </label>))}</div></fieldset>
        <div className="flex items-end"><Btn type="submit" disabled={createKey.isPending || !keyForm.scopes.length}>
          {createKey.isPending ? "Creating…" : "Create API key"}</Btn></div>
      </form>}
      {!canApprove(role) && <p className="border-t border-line px-5 py-3 text-xs text-muted">An owner or FDE creates and revokes API keys.</p>}
    </Card>
    <Card><CardHead title="Account security"
      sub="Sessions use HttpOnly cookies with rotating, revocable refresh tokens. Add an authenticator app for MFA." />
      <div className="space-y-4 p-5">
        <p className="text-sm text-muted">MFA status: <span className="font-medium text-ink">
          {me.isPending ? "checking…" : me.isError ? "could not load" : me.data?.mfa_enabled ? "enabled" : "not enabled"}</span>
          {me.isError && <> — {errMsg(me.error)}{" "}
            <button type="button" className="font-medium text-cobalt underline" onClick={() => me.refetch()}>Retry</button></>}</p>
        {recoveryCodes && <div className="rounded-xl border border-amber/30 bg-amber/5 px-4 py-3">
          <p className="text-sm font-semibold text-ink">Recovery codes — shown once, store offline</p>
          <p className="mono mt-2 grid grid-cols-2 gap-1 text-xs sm:grid-cols-4">{recoveryCodes.map((c) => <span key={c}>{c}</span>)}</p>
          <Btn variant="ghost" onClick={() => setRecoveryCodes(null)}>Dismiss</Btn></div>}
        {me.isSuccess && !me.data?.mfa_enabled && !mfaSecret &&
          <Btn onClick={() => enrollMfa.mutate()} disabled={enrollMfa.isPending}>
            {enrollMfa.isPending ? "Starting…" : "Set up authenticator MFA"}</Btn>}
        {mfaSecret && <form className="space-y-3" onSubmit={(e: FormEvent) => { e.preventDefault(); verifyMfa.mutate(); }}>
          <p className="text-sm text-muted">Add this secret to your authenticator app (shown once), then confirm a code:</p>
          <code className="mono block rounded-lg border border-line bg-canvas px-3 py-2 text-xs break-all">{mfaSecret}</code>
          <div className="flex flex-wrap items-end gap-3">
            <Field label="6-digit code"><input className={inputCls} required inputMode="numeric" autoComplete="one-time-code"
              value={mfaCode} onChange={(e) => setMfaCode(e.target.value)} placeholder="123456" /></Field>
            <Btn type="submit" disabled={verifyMfa.isPending}>{verifyMfa.isPending ? "Verifying…" : "Enable MFA"}</Btn>
          </div></form>}
        {me.data?.mfa_enabled && <form className="flex flex-wrap items-end gap-3"
          onSubmit={(e: FormEvent) => { e.preventDefault(); disableMfa.mutate(); }}>
          <Field label="Password"><input className={inputCls} type="password" required autoComplete="current-password"
            value={disableForm.password} onChange={(e) => setDisableForm((f) => ({ ...f, password: e.target.value }))} /></Field>
          <Field label="Authenticator code"><input className={inputCls} required inputMode="numeric" autoComplete="one-time-code"
            value={disableForm.code} onChange={(e) => setDisableForm((f) => ({ ...f, code: e.target.value }))} /></Field>
          <Btn type="submit" variant="soft" disabled={disableMfa.isPending}>Disable MFA</Btn>
        </form>}
        <div className="border-t border-line pt-4">
          <Btn variant="soft" onClick={() => logoutAll.mutate()} disabled={logoutAll.isPending}>
            Sign out everywhere</Btn>
          <p className="mt-1.5 text-xs text-muted">Revokes every session for your account on all devices.</p>
        </div>
      </div>
    </Card>
    {removeMember && <ConfirmModal open title="Remove this member?" danger busy={deleteMember.isPending}
      body={`${removeMember.email} will lose access to this workspace immediately.`} actionLabel="Remove member"
      onClose={() => setRemoveMember(null)} onConfirm={() => deleteMember.mutate(removeMember.user_id)} />}
    {revokeKey && <ConfirmModal open title="Revoke this API key?" danger busy={deleteKey.isPending}
      body={`“${revokeKey.name}” (${revokeKey.prefix}…) will stop working immediately. Environments using it will fail ingest until reconfigured.`}
      actionLabel="Revoke key" onClose={() => setRevokeKey(null)} onConfirm={() => deleteKey.mutate(revokeKey.id)} />}
  </div>;
}
