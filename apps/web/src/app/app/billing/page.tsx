"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, api, errMsg, post } from "@/lib/api";
import { canApprove, useAuth } from "@/lib/auth-store";
import { fmtDay, usd } from "@/lib/format";
import type { Billing } from "@/lib/types";
import { Badge, Btn, Card, CardHead, ConfirmModal, Empty, ErrorBox, Meter, Skeleton, cx, tableCls, tdCls, thCls } from "@/components/ui";

export default function BillingPage() {
  const qc = useQueryClient();
  const role = useAuth((s) => s.role);
  const [pending, setPending] = useState<{ kind: "checkout"; plan: string; label: string } | { kind: "portal"; label: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const q = useQuery({ queryKey: ["billing"], queryFn: () => api<Billing>("/billing") });
  const act = useMutation({
    mutationFn: () => pending?.kind === "checkout"
      ? post<{ url: string }>("/billing/checkout", { plan: pending.plan, confirm: true })
      : post<{ url: string }>("/billing/portal", { confirm: true }),
    onSuccess: (r) => { setPending(null); window.location.href = r.url; },
    onError: (e) => {
      if (e instanceof ApiError && (e.status === 503 || e.code === "billing_not_configured"))
        setError("Billing is not configured on this deployment yet, so checkout and the customer portal are unavailable. No charge was made. An operator needs to set the Stripe keys and price ids on the API service.");
      else setError(errMsg(e));
      setPending(null);
      qc.invalidateQueries({ queryKey: ["billing"] });
    },
  });
  if (q.isPending) return <Card><Skeleton rows={6} /></Card>;
  if (q.isError) return <ErrorBox error={q.error} retry={() => q.refetch()} />;
  const b = q.data;
  const currentKey = typeof b.plan === "string" ? b.plan : b.plan.key;
  const u = b.usage;
  const overage = typeof u.overage === "object" && u.overage ? Object.entries(u.overage).filter(([, v]) => Number(v) > 0) : [];
  return <div className="space-y-5">
    <div><h2 className="text-lg font-semibold text-ink">Billing</h2>
      <p className="mt-0.5 text-sm text-muted">Plan, usage against quota, and invoices for this workspace.</p></div>
    {error && <p role="alert" className="rounded-xl border border-amber/30 bg-amber/5 px-4 py-3 text-sm text-ink">{error}</p>}
    {!b.billing_configured && <p className="rounded-xl border border-amber/30 bg-amber/5 px-4 py-3 text-sm text-ink">
      Stripe billing is not configured on this deployment. Plan and usage below are real workspace figures, but checkout and the customer portal will return unavailable until an operator configures Stripe.</p>}
    <Card><CardHead title="Current subscription"
      sub={`Status ${b.subscription.status}${b.subscription.current_period_end ? ` · current period ends ${fmtDay(b.subscription.current_period_end)}` : ""}`} />
      <div className="grid gap-5 p-5 md:grid-cols-3">
        <Meter label="Seats" used={u.seats} quota={u.seat_quota} />
        <Meter label="Environments" used={u.environments} quota={u.environment_quota} />
        <Meter label="Telemetry events" used={u.telemetry_events} quota={u.telemetry_quota} />
      </div>
      {overage.length > 0 && <div className="border-t border-line px-5 py-3 text-sm text-rose">
        Overage this period: {overage.map(([k, v]) => `${k.replaceAll("_", " ")} +${Number(v).toLocaleString()}`).join(" · ")}
      </div>}
      {canApprove(role) && <div className="border-t border-line px-5 py-4">
        <Btn variant="ghost" onClick={() => { setError(null); setPending({ kind: "portal", label: "Open billing portal" }); }}>Open billing portal</Btn>
      </div>}
    </Card>
    <div className="grid gap-4 md:grid-cols-3">
      {b.plans.map((p) => {
        const current = p.key === currentKey;
        return <Card key={p.key} className={cx("p-5", current && "border-cobalt ring-1 ring-cobalt/30")}>
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-ink">{p.name}</h3>
            {current && <span className="rounded-full bg-cobalt/10 px-2 py-0.5 text-[11px] font-medium text-cobalt">Current plan</span>}
          </div>
          <p className="mt-3 text-3xl font-semibold text-ink">{usd(p.price_usd_month)}<span className="text-sm font-normal text-muted"> / month</span></p>
          <ul className="mt-3 space-y-1.5 text-[13px] text-muted">
            <li>{p.seats.toLocaleString()} seats</li>
            <li>{p.environments.toLocaleString()} environments</li>
            <li>{p.telemetry_events.toLocaleString()} telemetry events</li>
          </ul>
          {canApprove(role) && !current && <Btn className="mt-4 w-full"
            onClick={() => { setError(null); setPending({ kind: "checkout", plan: p.key, label: `Switch to ${p.name}` }); }}>
            Switch to {p.name}</Btn>}
          {!canApprove(role) && <p className="mt-4 text-xs text-muted">An owner or FDE manages plan changes.</p>}
        </Card>;
      })}
    </div>
    <Card><CardHead title="Invoices" sub="Sandbox invoices are labeled and never charged." />
      {!b.invoices.length ? <div className="p-5"><Empty title="No invoices yet" sub="Invoices appear here after the first billing period or a plan checkout." /></div>
        : <div className="overflow-x-auto"><table className={tableCls}>
          <thead><tr className="border-b border-line">{["Invoice", "Amount", "Status", "Period", ""].map((h) => <th key={h} className={thCls}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">{b.invoices.map((inv) => (
            <tr key={inv.id} className="hover:bg-canvas">
              <td className={`${tdCls} mono text-xs`}>{inv.number}{inv.sandbox && <span className="ml-2"><Badge value="sandbox" label="Sandbox" /></span>}</td>
              <td className={`${tdCls} mono text-xs`}>{usd(inv.amount_usd)}</td>
              <td className={tdCls}><Badge value={inv.status} /></td>
              <td className={`${tdCls} text-xs text-muted`}>{fmtDay(inv.period_start)} – {fmtDay(inv.period_end)}</td>
              <td className={tdCls}>{inv.hosted_url && <a className="text-xs font-medium text-cobalt hover:underline" href={inv.hosted_url} target="_blank" rel="noreferrer">View invoice</a>}</td>
            </tr>))}</tbody></table></div>}
    </Card>
    {pending && <ConfirmModal open title={pending.label} busy={act.isPending}
      body={pending.kind === "checkout"
        ? "You will be redirected to Stripe checkout to confirm the plan change. Nothing is charged until you complete checkout there."
        : "You will be redirected to the Stripe customer portal to manage payment methods and subscription details."}
      actionLabel="Continue to Stripe" onClose={() => setPending(null)} onConfirm={() => act.mutate()} />}
  </div>;
}
