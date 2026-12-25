"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ApiError, api, errMsg, post, put } from "@/lib/api";
import { canApprove, useAuth } from "@/lib/auth-store";
import { fmtDay, inr, inrPaise, num } from "@/lib/format";
import type { Billing } from "@/lib/types";
import { motion } from "framer-motion";
import { Badge, Btn, Card, CardHead, ConfirmModal, Counter, Empty, ErrorBox, Meter, Skeleton, cx, tableCls, tdCls, thCls } from "@/components/ui";
import { staggerChild, staggerParent, useMotion } from "@/components/motion";

interface RazorpayOrder { order_id: string; amount_paise: number; currency: string; key_id: string; plan: string; name: string; description: string }
declare global { interface Window { Razorpay?: new (opts: Record<string, unknown>) => { open: () => void } } }

function loadCheckout(): Promise<boolean> {
  return new Promise((resolve) => {
    if (window.Razorpay) return resolve(true);
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    const timer = setTimeout(() => { s.remove(); resolve(false); }, 15_000);
    s.onload = () => { clearTimeout(timer); resolve(true); };
    s.onerror = () => { clearTimeout(timer); s.remove(); resolve(false); };
    document.body.appendChild(s);
  });
}

export default function BillingPage() {
  const { reduced, spring } = useMotion();
  const qc = useQueryClient();
  const role = useAuth((s) => s.role);
  const [pending, setPending] = useState<{ plan: string; label: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [profile, setProfile] = useState({ gstin: "", billing_state_code: "", phone: "" });
  const q = useQuery({ queryKey: ["billing"], queryFn: () => api<Billing>("/billing") });
  useEffect(() => {
    if (q.data?.profile) setProfile({
      gstin: q.data.profile.gstin ?? "", billing_state_code: q.data.profile.billing_state_code ?? "",
      phone: q.data.profile.phone ?? "" });
  }, [q.data?.profile?.gstin, q.data?.profile?.billing_state_code, q.data?.profile?.phone]); // eslint-disable-line

  const pay = useMutation({
    mutationFn: async (plan: string) => {
      const order = await post<RazorpayOrder>("/billing/razorpay/order", { plan, confirm: true });
      if (!(await loadCheckout()) || !window.Razorpay) throw new Error("Razorpay checkout could not load. Check your connection and retry.");
      return new Promise<void>((resolve, reject) => {
        const rzp = new window.Razorpay!({
          key: order.key_id, amount: order.amount_paise, currency: "INR",
          name: order.name, description: order.description, order_id: order.order_id,
          theme: { color: "#2563eb" },
          handler: async (resp: Record<string, string>) => {
            try {
              await post("/billing/razorpay/verify", { plan, razorpay_order_id: resp.razorpay_order_id,
                razorpay_payment_id: resp.razorpay_payment_id, razorpay_signature: resp.razorpay_signature });
              resolve();
            } catch (e) { reject(e); }
          },
          modal: { ondismiss: () => reject(new Error("Payment cancelled. No charge was made.")) },
        });
        rzp.open();
      });
    },
    onSuccess: () => { setPending(null); setNotice("Payment verified. Plan activated and GST invoice issued below."); qc.invalidateQueries({ queryKey: ["billing"] }); },
    onError: (e) => {
      setError(e instanceof ApiError && e.code === "billing_not_configured"
        ? "Razorpay is not configured on this deployment yet. No charge was made. An operator needs to set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET on the API service."
        : errMsg(e));
      setPending(null); qc.invalidateQueries({ queryKey: ["billing"] });
    },
  });
  const saveProfile = useMutation({
    mutationFn: () => put("/billing/profile", {
      gstin: profile.gstin || null, billing_state_code: profile.billing_state_code || null, phone: profile.phone || null }),
    onSuccess: () => { setNotice("GST billing profile saved. Invoices will carry your GSTIN."); qc.invalidateQueries({ queryKey: ["billing"] }); },
    onError: (e) => setError(errMsg(e)),
  });

  if (q.isPending) return <Card><Skeleton rows={6} /></Card>;
  if (q.isError) return <ErrorBox error={q.error} retry={() => q.refetch()} />;
  const b = q.data;
  const currentKey = typeof b.plan === "string" ? b.plan : b.plan.key;
  const u = b.usage;
  const overage = typeof u.overage === "object" && u.overage ? Object.entries(u.overage).filter(([, v]) => Number(v) > 0) : [];
  const inputCls = "w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink outline-none focus:border-cobalt";
  return <div className="space-y-5">
    <div><h2 className="text-lg font-semibold text-ink">Billing</h2>
      <p className="mt-0.5 text-sm text-muted">Prices in ₹, excl. GST. Pay by UPI, cards or netbanking via Razorpay. Times in IST.</p></div>
    {error && <p role="alert" className="rounded-xl border border-amber/30 bg-amber/5 px-4 py-3 text-sm text-ink">{error}</p>}
    {notice && <p className="rounded-xl border border-emerald/30 bg-emerald/5 px-4 py-3 text-sm text-ink">{notice}</p>}
    {!b.razorpay_configured && <p className="rounded-xl border border-amber/30 bg-amber/5 px-4 py-3 text-sm text-ink">
      Razorpay is not configured on this deployment. Plan and usage below are real workspace figures, but UPI checkout will return unavailable until an operator sets the Razorpay keys.</p>}
    <Card><CardHead title="Current subscription"
      sub={`Status ${b.subscription.status}${b.subscription.current_period_end ? ` · current period ends ${fmtDay(b.subscription.current_period_end)}` : ""}`} />
      <div className="grid gap-5 p-5 md:grid-cols-3">
        <Meter label="Seats" used={u.seats} quota={u.seat_quota} />
        <Meter label="Environments" used={u.environments} quota={u.environment_quota} />
        <Meter label="Telemetry events" used={u.telemetry_events} quota={u.telemetry_quota} />
      </div>
      {overage.length > 0 && <div className="border-t border-line px-5 py-3 text-sm text-rose">
        Overage this period: {overage.map(([k, v]) => `${k.replaceAll("_", " ")} +${num(Number(v))}`).join(" · ")}
      </div>}
    </Card>
    <motion.div className="grid gap-4 md:grid-cols-3" variants={staggerParent} initial="hidden" animate="show">
      {b.plans.map((p) => {
        const current = p.key === currentKey;
        const total = Math.round(p.price_paise * (1 + (p.gst_rate_pct ?? b.gst_rate_pct ?? 18) / 100));
        return <motion.div key={p.key} variants={staggerChild} layout={!reduced}
          whileHover={reduced ? undefined : { y: -3 }} transition={spring}>
        <Card className={cx("h-full p-5", current && "border-cobalt ring-1 ring-cobalt/30")}>
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-ink">{p.name}</h3>
            {current && <motion.span layoutId="current-plan-pill" transition={reduced ? { duration: 0 } : spring}
              className="rounded-full bg-cobalt/10 px-2 py-0.5 text-[11px] font-medium text-cobalt">Current plan</motion.span>}
          </div>
          <p className="mt-3 text-3xl font-semibold text-ink"><Counter value={p.price_inr_month} prefix="₹" /><span className="text-sm font-normal text-muted"> / month excl. GST</span></p>
          <p className="mt-1 text-xs text-muted">{inrPaise(total)} incl. {p.gst_rate_pct ?? b.gst_rate_pct ?? 18}% GST</p>
          <ul className="mt-3 space-y-1.5 text-[13px] text-muted">
            <li>{num(p.seats)} seats</li>
            <li>{num(p.environments)} environments</li>
            <li>{num(p.telemetry_events)} telemetry events</li>
          </ul>
          {canApprove(role) && !current && <Btn className="mt-4 w-full"
            onClick={() => { setError(null); setNotice(null); setPending({ plan: p.key, label: `Pay for ${p.name} with UPI` }); }}>
            Pay with UPI / Razorpay</Btn>}
          {!canApprove(role) && <p className="mt-4 text-xs text-muted">An owner or FDE manages plan changes.</p>}
        </Card></motion.div>;
      })}
    </motion.div>
    <Card><CardHead title="GST billing profile" sub="GSTIN appears on tax invoices. State decides CGST+SGST vs IGST." />
      <div className="grid gap-4 p-5 md:grid-cols-3">
        <label className="text-xs font-medium text-muted">GSTIN (optional)
          <input className={`${inputCls} mt-1 mono uppercase`} placeholder="29ABCDE1234F1Z5" maxLength={15} disabled={!canApprove(role)}
            pattern="[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]" title="15-character GSTIN, e.g. 29ABCDE1234F1Z5"
            value={profile.gstin} onChange={(e) => setProfile({ ...profile, gstin: e.target.value.toUpperCase() })} /></label>
        <label className="text-xs font-medium text-muted">Billing state code
          <input className={`${inputCls} mt-1 mono uppercase`} placeholder="KA" maxLength={2} disabled={!canApprove(role)} pattern="[A-Z]{2}" title="Two-letter state code, e.g. KA"
            value={profile.billing_state_code} onChange={(e) => setProfile({ ...profile, billing_state_code: e.target.value.toUpperCase() })} /></label>
        <label className="text-xs font-medium text-muted">Phone (+91)
          <input className={`${inputCls} mt-1 mono`} placeholder="+919876543210" maxLength={13} disabled={!canApprove(role)} type="tel" pattern="\+91[0-9]{10}" title="+91 followed by 10 digits"
            value={profile.phone} onChange={(e) => setProfile({ ...profile, phone: e.target.value })} /></label>
      </div>
      {canApprove(role) && <div className="border-t border-line px-5 py-4">
        <Btn variant="ghost" disabled={saveProfile.isPending} onClick={() => saveProfile.mutate()}>Save GST profile</Btn></div>}
    </Card>
    <Card><CardHead title="GST invoices" sub="Sandbox invoices are labeled and never charged." />
      {!b.invoices.length ? <div className="p-5"><Empty title="No invoices yet" sub="Invoices appear here after the first UPI payment or billing period." /></div>
        : <div className="overflow-x-auto"><table className={tableCls}>
          <thead><tr className="border-b border-line">{["Invoice", "Total", "GST breakdown", "Status", "Period", ""].map((h) => <th key={h} className={thCls}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">{b.invoices.map((inv, idx) => (
            <motion.tr key={inv.id} className="hover:bg-canvas"
              initial={{ opacity: 0, y: reduced ? 0 : 5 }} animate={{ opacity: 1, y: 0 }}
              transition={{ delay: reduced ? 0 : Math.min(idx, 8) * 0.04, duration: reduced ? 0 : 0.25 }}>
              <td className={`${tdCls} mono text-xs`}>{inv.number}{inv.sandbox && <span className="ml-2"><Badge value="sandbox" label="Sandbox" /></span>}
                {inv.gstin && <div className="mt-0.5 text-[11px] text-muted">GSTIN {inv.gstin}</div>}</td>
              <td className={`${tdCls} mono text-xs`}>{inrPaise(inv.amount_paise)}</td>
              <td className={`${tdCls} mono text-xs text-muted`}>
                {inrPaise(inv.subtotal_paise)} + {inv.igst_paise > 0
                  ? `IGST ${inrPaise(inv.igst_paise)}`
                  : `CGST ${inrPaise(inv.cgst_paise)} + SGST ${inrPaise(inv.sgst_paise)}`}</td>
              <td className={tdCls}><Badge value={inv.status} /></td>
              <td className={`${tdCls} text-xs text-muted`}>{fmtDay(inv.period_start)} – {fmtDay(inv.period_end)}</td>
              <td className={tdCls}>{inv.hosted_url && (
                <a href={inv.hosted_url} target="_blank" rel="noreferrer" className="text-xs font-medium text-cobalt hover:underline">View invoice</a>)}</td>
            </motion.tr>))}</tbody></table></div>}
    </Card>
    {pending && <ConfirmModal open title={pending.label} busy={pay.isPending}
      body={`Razorpay checkout opens next — pay by UPI, card, netbanking or wallet. Amount includes ${b.gst_rate_pct ?? 18}% GST. Nothing is charged until you complete payment there.`}
      actionLabel="Open Razorpay checkout" onClose={() => setPending(null)} onConfirm={() => pay.mutate(pending.plan)} />}
  </div>;
}
