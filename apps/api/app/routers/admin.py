"""Billing (Razorpay primary INR/UPI, Stripe optional), members, API keys, audit."""
from __future__ import annotations
import json, re, uuid
from datetime import timedelta
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, Header, Query, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from app.config import settings
from app.db import get_session
from app.deps import Principal, get_principal, require_approve, require_owner, require_write
from app.helpers import (PLANS, StrictModel, PLAN_MAP, ROLES, ApiError, audit, audit_out,
                         gst_breakdown, idempotent_replay, idempotent_store, iso, usage_out)
from app import razorpay as rzp
from app.models import (ApiKey, AuditLog, Invoice, Membership, Org, PaymentEvent,
                        StripeEvent, Subscription, User, utcnow)
from app.security import hash_password, new_api_key, password_policy_error

router = APIRouter(tags=["admin"])

def invoice_out(i: Invoice) -> dict:
    return {"id": i.id, "number": i.number, "amount_paise": i.amount_paise,
            "currency": i.currency or "INR", "subtotal_paise": i.subtotal_paise,
            "gst_paise": i.gst_paise, "cgst_paise": i.cgst_paise, "sgst_paise": i.sgst_paise,
            "igst_paise": i.igst_paise, "gstin": i.gstin, "provider": i.provider,
            "status": i.status, "period_start": iso(i.period_start),
            "period_end": iso(i.period_end), "sandbox": i.sandbox, "hosted_url": i.hosted_url,
            "created_at": iso(i.created_at)}

async def _subscription(session, org_id) -> Subscription | None:
    return (await session.execute(select(Subscription).where(
        Subscription.org_id == org_id))).scalars().first()

@router.get("/billing")
async def billing(session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    sub = await _subscription(session, p.org.id)
    invoices = (await session.execute(select(Invoice).where(Invoice.org_id == p.org.id)
        .order_by(Invoice.created_at.desc()))).scalars().all()
    return {"plan": p.org.plan,
            "subscription": {"status": sub.status if sub else "none",
                             "current_period_end": iso(sub.current_period_end) if sub else None,
                             "stripe_customer_id": sub.stripe_customer_id if sub else None},
            "usage": await usage_out(session, p.org), "plans": PLANS,
            "invoices": [invoice_out(i) for i in invoices],
            "billing_configured": settings.billing_configured,
            "provider": "razorpay", "currency": "INR", "gst_rate_pct": 18,
            "razorpay_configured": settings.razorpay_configured,
            "razorpay_key_id": settings.razorpay_key_id if settings.razorpay_configured else None,
            "stripe_configured": bool(settings.stripe_secret_key),
            "profile": {"gstin": p.org.gstin, "billing_state_code": p.org.billing_state_code,
                        "phone": p.org.phone}}

class CheckoutIn(StrictModel):
    plan: str; confirm: bool = False
class PortalIn(StrictModel):
    confirm: bool = False

def _require_billing() -> None:
    if not settings.billing_configured:
        raise ApiError(503, "Stripe billing is not configured on this deployment", "billing_not_configured")

@router.post("/billing/checkout")
async def checkout(body: CheckoutIn, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    require_approve(p)
    if not body.confirm:
        raise ApiError(400, "confirm=true required", "confirmation_required")
    if body.plan not in PLAN_MAP:
        raise ApiError(422, "plan must be starter|growth|enterprise", "validation_error")
    _require_billing()
    price_id = settings.stripe_price(body.plan)
    if not price_id:
        raise ApiError(503, f"No Stripe price configured for {body.plan}", "billing_not_configured")
    sub = await _subscription(session, p.org.id)
    import stripe
    stripe.api_key = settings.stripe_secret_key
    def _create():
        return stripe.checkout.Session.create(
            mode="subscription", line_items=[{"price": price_id, "quantity": 1}],
            success_url=f"{settings.app_url.rstrip('/')}/billing?checkout=success",
            cancel_url=f"{settings.app_url.rstrip('/')}/billing?checkout=cancelled",
            customer=sub.stripe_customer_id if sub and sub.stripe_customer_id else None,
            client_reference_id=p.org.id,
            metadata={"org_id": p.org.id, "plan": body.plan},
            subscription_data={"metadata": {"org_id": p.org.id, "plan": body.plan}})
    try:
        checkout_session = await run_in_threadpool(_create)
    except Exception as exc:  # stripe errors surface as 502, never leak keys
        raise ApiError(502, f"Stripe checkout failed: {exc.__class__.__name__}", "stripe_error")
    audit(session, p.org.id, p.actor, "billing.checkout_started", "subscription", p.org.id, body.plan)
    await session.commit()
    return {"url": checkout_session.url}

@router.post("/billing/portal")
async def portal(body: PortalIn, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    require_approve(p)
    if not body.confirm:
        raise ApiError(400, "confirm=true required", "confirmation_required")
    _require_billing()
    sub = await _subscription(session, p.org.id)
    if sub is None or not sub.stripe_customer_id:
        raise ApiError(409, "No Stripe customer for this organization yet", "no_customer")
    import stripe
    stripe.api_key = settings.stripe_secret_key
    def _create():
        return stripe.billing_portal.Session.create(
            customer=sub.stripe_customer_id,
            return_url=f"{settings.app_url.rstrip('/')}/billing")
    try:
        portal_session = await run_in_threadpool(_create)
    except Exception as exc:
        raise ApiError(502, f"Stripe portal failed: {exc.__class__.__name__}", "stripe_error")
    audit(session, p.org.id, p.actor, "billing.portal_opened", "subscription", p.org.id, "")
    await session.commit()
    return {"url": portal_session.url}

def _ts(value) -> datetime | None:
    return datetime.fromtimestamp(value, tz=timezone.utc) if value else None

@router.post("/billing/webhook")
async def stripe_webhook(request: Request, session: AsyncSession = Depends(get_session)):
    raw = await request.body()
    if settings.stripe_webhook_secret:
        import stripe
        try:
            event = stripe.Webhook.construct_event(
                raw, request.headers.get("stripe-signature", ""), settings.stripe_webhook_secret)
            # construct_event returns a StripeObject; normalize to plain dicts
            event = event.to_dict() if hasattr(event, "to_dict") else dict(event)
        except Exception:
            raise ApiError(400, "Invalid Stripe signature", "invalid_signature")
    else:
        try:
            event = json.loads(raw or b"{}")
        except json.JSONDecodeError:
            raise ApiError(422, "Invalid JSON body", "validation_error")
    event_id = str(event.get("id", ""))
    if not event_id:
        raise ApiError(422, "event id required", "validation_error")
    if await session.get(StripeEvent, event_id) is not None:
        return {"received": True, "duplicate": True}
    session.add(StripeEvent(id=event_id, type=str(event.get("type", "")), payload=event))
    obj = (event.get("data") or {}).get("object") or {}
    metadata = obj.get("metadata") or {}
    org_id = metadata.get("org_id") or obj.get("client_reference_id")
    org = await session.get(Org, org_id) if org_id else None
    if org is None and obj.get("customer"):
        sub_row = (await session.execute(select(Subscription).where(
            Subscription.stripe_customer_id == obj["customer"]))).scalars().first()
        org = await session.get(Org, sub_row.org_id) if sub_row else None
    if org is not None:
        sub = await _subscription(session, org.id)
        if sub is None:
            sub = Subscription(org_id=org.id, plan=org.plan, status="active")
            session.add(sub); await session.flush()
        etype = event.get("type", "")
        if etype == "checkout.session.completed":
            plan = metadata.get("plan")
            if plan in PLAN_MAP:
                org.plan = plan; sub.plan = plan
            sub.status = "active"
            sub.stripe_customer_id = obj.get("customer") or sub.stripe_customer_id
            sub.stripe_subscription_id = obj.get("subscription") or sub.stripe_subscription_id
        elif etype in ("customer.subscription.updated", "customer.subscription.created"):
            sub.status = obj.get("status", sub.status)
            sub.stripe_subscription_id = obj.get("id") or sub.stripe_subscription_id
            sub.stripe_customer_id = obj.get("customer") or sub.stripe_customer_id
            sub.current_period_end = _ts(obj.get("current_period_end")) or sub.current_period_end
            plan = metadata.get("plan")
            if plan in PLAN_MAP:
                org.plan = plan; sub.plan = plan
        elif etype == "customer.subscription.deleted":
            sub.status = "canceled"
        elif etype in ("invoice.paid", "invoice.created", "invoice.finalized"):
            stripe_invoice_id = obj.get("id")
            existing = (await session.execute(select(Invoice).where(
                Invoice.stripe_invoice_id == stripe_invoice_id))).scalars().first() if stripe_invoice_id else None
            status = "paid" if etype == "invoice.paid" or obj.get("status") == "paid" else \
                "void" if obj.get("status") == "void" else "open"
            lines = ((obj.get("lines") or {}).get("data") or [{}])
            period = lines[0].get("period") or {}
            if existing is None:
                _amt = obj.get("amount_paid") or obj.get("amount_due") or 0
                session.add(Invoice(org_id=org.id, number=obj.get("number") or stripe_invoice_id or event_id,
                                    amount_paise=_amt, subtotal_paise=_amt,
                                    currency=(obj.get("currency") or "inr").upper(), provider="stripe",
                                    status=status, period_start=_ts(period.get("start")),
                                    period_end=_ts(period.get("end")), sandbox=False,
                                    hosted_url=obj.get("hosted_invoice_url"),
                                    stripe_invoice_id=stripe_invoice_id))
            else:
                existing.status = status
                existing.hosted_url = obj.get("hosted_invoice_url") or existing.hosted_url
        audit(session, org.id, "stripe-webhook", f"billing.{etype}", "subscription", org.id, event_id)
    await session.commit()
    return {"received": True, "duplicate": False}


# ---- Razorpay (primary, INR/UPI) ----
GSTIN_RE = re.compile(r"^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$")
PHONE_RE = re.compile(r"^\+91[6-9][0-9]{9}$")

class BillingProfileIn(StrictModel):
    gstin: str | None = None; billing_state_code: str | None = None; phone: str | None = None

@router.put("/billing/profile")
async def billing_profile(body: BillingProfileIn, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    require_approve(p)
    if body.gstin and not GSTIN_RE.match(body.gstin.strip().upper()):
        raise ApiError(422, "Invalid GSTIN format", "validation_error")
    if body.phone and not PHONE_RE.match(body.phone.strip()):
        raise ApiError(422, "Phone must be +91 followed by 10 digits", "validation_error")
    if body.billing_state_code and not re.match(r"^[A-Z]{2}$", body.billing_state_code.strip().upper()):
        raise ApiError(422, "billing_state_code must be a 2-letter state code (e.g. KA, MH, DL)", "validation_error")
    p.org.gstin = body.gstin.strip().upper() if body.gstin else None
    p.org.billing_state_code = body.billing_state_code.strip().upper() if body.billing_state_code else None
    p.org.phone = body.phone.strip() if body.phone else None
    audit(session, p.org.id, p.actor, "billing.profile_updated", "org", p.org.id, p.org.gstin or "")
    await session.commit()
    return {"gstin": p.org.gstin, "billing_state_code": p.org.billing_state_code, "phone": p.org.phone}

def _require_razorpay() -> None:
    if not settings.razorpay_configured:
        raise ApiError(503, "Razorpay billing is not configured on this deployment", "billing_not_configured")

async def _activate_plan(session, org: Org, plan: str, provider: str,
                         order_id: str | None, payment_id: str | None, amount_paise: int) -> Invoice:
    """Activate subscription + write GST invoice; idempotent by payment id."""
    if payment_id:
        existing = (await session.execute(select(Invoice).where(
            Invoice.provider_payment_id == payment_id))).scalars().first()
        if existing:
            return existing
    sub = await _subscription(session, org.id)
    if sub is None:
        sub = Subscription(org_id=org.id, plan=plan, status="active"); session.add(sub)
    org.plan = plan; sub.plan = plan; sub.status = "active"; sub.provider = provider
    sub.current_period_end = utcnow() + timedelta(days=30)
    base = PLAN_MAP[plan]["price_paise"]
    gst = gst_breakdown(base, org.billing_state_code, settings.seller_state_code)
    inv = Invoice(org_id=org.id, number=f"FP-{utcnow():%Y%m}-{uuid.uuid4().hex[:6].upper()}",
                  amount_paise=amount_paise or gst["total_paise"], currency="INR",
                  subtotal_paise=gst["subtotal_paise"], gst_paise=gst["gst_paise"],
                  cgst_paise=gst["cgst_paise"], sgst_paise=gst["sgst_paise"],
                  igst_paise=gst["igst_paise"], gstin=org.gstin, provider=provider,
                  provider_order_id=order_id, provider_payment_id=payment_id,
                  status="paid", period_start=utcnow(), period_end=utcnow() + timedelta(days=30),
                  sandbox=False)
    session.add(inv); await session.flush()
    return inv

@router.post("/billing/razorpay/order")
async def razorpay_order(body: CheckoutIn, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal), idempotency_key: str | None = Header(default=None)):
    require_approve(p)
    replay = await idempotent_replay(session, p.org.id, f"razorpay-order:{body.plan}", idempotency_key)
    if replay is not None:
        return replay
    if not body.confirm:
        raise ApiError(400, "confirm=true required", "confirmation_required")
    if body.plan not in PLAN_MAP:
        raise ApiError(422, "plan must be starter|growth|enterprise", "validation_error")
    _require_razorpay()
    gst = gst_breakdown(PLAN_MAP[body.plan]["price_paise"], p.org.billing_state_code, settings.seller_state_code)
    try:
        order = await rzp.create_order(gst["total_paise"], f"fp_{p.org.id[:12]}_{body.plan}",
                                       {"org_id": p.org.id, "plan": body.plan})
    except Exception as exc:
        raise ApiError(502, f"Razorpay order failed: {exc.__class__.__name__}", "razorpay_error")
    audit(session, p.org.id, p.actor, "billing.razorpay_order", "subscription", p.org.id, body.plan)
    out = {"order_id": order["id"], "amount_paise": gst["total_paise"], "currency": "INR",
           "key_id": settings.razorpay_key_id, "plan": body.plan, "gst": gst,
           "name": "FieldPulse FDE", "description": f"{PLAN_MAP[body.plan]['name']} plan (incl. 18% GST)"}
    await idempotent_store(session, p.org.id, f"razorpay-order:{body.plan}", idempotency_key, out)
    await session.commit()
    return out

class RazorpayVerifyIn(StrictModel):
    plan: str; razorpay_order_id: str; razorpay_payment_id: str; razorpay_signature: str

@router.post("/billing/razorpay/verify")
async def razorpay_verify(body: RazorpayVerifyIn, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    require_approve(p)
    if body.plan not in PLAN_MAP:
        raise ApiError(422, "plan must be starter|growth|enterprise", "validation_error")
    _require_razorpay()
    if not rzp.verify_payment_signature(body.razorpay_order_id, body.razorpay_payment_id, body.razorpay_signature):
        raise ApiError(400, "Invalid Razorpay signature", "invalid_signature")
    gst = gst_breakdown(PLAN_MAP[body.plan]["price_paise"], p.org.billing_state_code, settings.seller_state_code)
    inv = await _activate_plan(session, p.org, body.plan, "razorpay",
                               body.razorpay_order_id, body.razorpay_payment_id, gst["total_paise"])
    audit(session, p.org.id, p.actor, "billing.razorpay_paid", "subscription", p.org.id, body.plan)
    await session.commit()
    return {"status": "active", "plan": body.plan, "invoice": invoice_out(inv)}

@router.post("/billing/razorpay/webhook")
async def razorpay_webhook(request: Request, session: AsyncSession = Depends(get_session)):
    raw = await request.body()
    if settings.razorpay_webhook_secret:
        if not rzp.verify_webhook_signature(raw, request.headers.get("x-razorpay-signature", "")):
            raise ApiError(400, "Invalid Razorpay webhook signature", "invalid_signature")
    try:
        event = json.loads(raw or b"{}")
    except json.JSONDecodeError:
        raise ApiError(422, "Invalid JSON body", "validation_error")
    etype = str(event.get("event", ""))
    payload = event.get("payload") or {}
    pay = ((payload.get("payment") or {}).get("entity") or {})
    order = ((payload.get("order") or {}).get("entity") or {})
    event_key = request.headers.get("x-razorpay-event-id") or pay.get("id") or order.get("id") or ""
    if not event_key:
        raise ApiError(422, "event/payment id required", "validation_error")
    dedupe_id = f"rzp:{etype}:{event_key}"
    if await session.get(PaymentEvent, dedupe_id) is not None:
        return {"received": True, "duplicate": True}
    session.add(PaymentEvent(id=dedupe_id, provider="razorpay", type=etype, payload=event))
    notes = order.get("notes") or pay.get("notes") or {}
    org = await session.get(Org, notes.get("org_id")) if notes.get("org_id") else None
    if org is not None and etype in ("payment.captured", "order.paid"):
        plan = notes.get("plan") if notes.get("plan") in PLAN_MAP else org.plan
        await _activate_plan(session, org, plan, "razorpay",
                             pay.get("order_id") or order.get("id"), pay.get("id"),
                             int(pay.get("amount") or order.get("amount") or 0))
        audit(session, org.id, "razorpay-webhook", f"billing.{etype}", "subscription", org.id, dedupe_id)
    await session.commit()
    return {"received": True, "duplicate": False}

# ---- Members ----
class MemberIn(StrictModel):
    email: str; password: str = Field(min_length=10, max_length=256); role: str = "viewer"
class MemberPatch(StrictModel):
    role: str

@router.get("/members")
async def list_members(session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    rows = (await session.execute(select(Membership, User).join(User, User.id == Membership.user_id)
        .where(Membership.org_id == p.org.id).order_by(Membership.created_at))).all()
    return [{"user_id": u.id, "email": u.email, "role": m.role, "created_at": iso(m.created_at)}
            for m, u in rows]

@router.post("/members", status_code=201)
async def create_member(body: MemberIn, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    require_owner(p)
    if body.role not in ROLES:
        raise ApiError(422, "role must be owner|fde|client_admin|viewer", "validation_error")
    usage = await usage_out(session, p.org)
    if usage["seats"] >= usage["seat_quota"]:
        raise ApiError(402, f"Plan limit: {usage['seat_quota']} seats on {p.org.plan}", "plan_limit")
    email = body.email.strip().lower()
    user = (await session.execute(select(User).where(User.email == email))).scalars().first()
    if user is None:
        err = password_policy_error(body.password, email)
        if err:
            raise ApiError(422, err, "weak_password")
        user = User(email=email, password_hash=hash_password(body.password))
        session.add(user); await session.flush()
    existing = (await session.execute(select(Membership).where(
        Membership.org_id == p.org.id, Membership.user_id == user.id))).scalars().first()
    if existing:
        raise ApiError(409, "Already a member", "already_member")
    membership = Membership(org_id=p.org.id, user_id=user.id, role=body.role)
    session.add(membership); await session.flush()
    audit(session, p.org.id, p.actor, "member.added", "member", user.id, f"{email} as {body.role}")
    await session.commit()
    return {"user_id": user.id, "email": email, "role": body.role, "created_at": iso(membership.created_at)}

async def _membership_or_404(session, org_id, user_id) -> Membership:
    m = (await session.execute(select(Membership).where(
        Membership.org_id == org_id, Membership.user_id == user_id))).scalars().first()
    if m is None:
        raise ApiError(404, "Member not found", "not_found")
    return m

async def _owner_count(session, org_id) -> int:
    return (await session.execute(select(func.count()).where(
        Membership.org_id == org_id, Membership.role == "owner"))).scalar_one()

@router.patch("/members/{user_id}")
async def patch_member(user_id: str, body: MemberPatch,
                       session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    require_owner(p)
    if body.role not in ROLES:
        raise ApiError(422, "role must be owner|fde|client_admin|viewer", "validation_error")
    m = await _membership_or_404(session, p.org.id, user_id)
    if m.role == "owner" and body.role != "owner" and await _owner_count(session, p.org.id) <= 1:
        raise ApiError(409, "Cannot demote the last owner", "last_owner")
    m.role = body.role
    audit(session, p.org.id, p.actor, "member.role_changed", "member", user_id, body.role)
    await session.commit()
    user = await session.get(User, user_id)
    return {"user_id": user_id, "email": user.email if user else "", "role": m.role,
            "created_at": iso(m.created_at)}

@router.delete("/members/{user_id}")
async def delete_member(user_id: str, confirm: bool = Query(default=False),
                        session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    require_owner(p)
    if not confirm:
        raise ApiError(400, "confirm=true required", "confirmation_required")
    m = await _membership_or_404(session, p.org.id, user_id)
    if m.role == "owner" and await _owner_count(session, p.org.id) <= 1:
        raise ApiError(409, "Cannot remove the last owner", "last_owner")
    audit(session, p.org.id, p.actor, "member.removed", "member", user_id, m.role)
    await session.delete(m); await session.commit()
    return {"deleted": True, "user_id": user_id}

# ---- API keys ----
class ApiKeyIn(StrictModel):
    name: str = Field(min_length=1); scopes: list[str] = ["read"]; expires_in_days: int | None = Field(default=90, ge=1, le=365)

@router.get("/api-keys")
async def list_api_keys(session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    rows = (await session.execute(select(ApiKey).where(ApiKey.org_id == p.org.id)
        .order_by(ApiKey.created_at.desc()))).scalars().all()
    return [{"id": k.id, "name": k.name, "scopes": k.scopes or [], "prefix": k.prefix,
             "created_at": iso(k.created_at), "last_used_at": iso(k.last_used_at),
             "expires_at": iso(k.expires_at), "revoked": k.revoked_at is not None} for k in rows]

@router.post("/api-keys", status_code=201)
async def create_api_key(body: ApiKeyIn, session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    require_write(p)
    scopes = list(dict.fromkeys(body.scopes))
    if not scopes or not set(scopes) <= {"ingest", "read", "write"}:
        raise ApiError(422, "scopes must be a non-empty subset of ingest|read|write", "validation_error")
    plain, prefix, key_hash = new_api_key()
    key = ApiKey(org_id=p.org.id, name=body.name, scopes=scopes, prefix=prefix, key_hash=key_hash,
                 expires_at=utcnow() + timedelta(days=body.expires_in_days) if body.expires_in_days else None)
    session.add(key); await session.flush()
    audit(session, p.org.id, p.actor, "api_key.created", "api_key", key.id, f"{body.name} {scopes}")
    await session.commit()
    return {"id": key.id, "name": key.name, "scopes": scopes, "prefix": prefix,
            "key": plain, "created_at": iso(key.created_at), "expires_at": iso(key.expires_at),
            "note": "Shown once; store it in a secret manager."}

@router.delete("/api-keys/{key_id}")
async def delete_api_key(key_id: str, confirm: bool = Query(default=False),
                         session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    require_approve(p)
    if not confirm:
        raise ApiError(400, "confirm=true required", "confirmation_required")
    key = (await session.execute(select(ApiKey).where(
        ApiKey.id == key_id, ApiKey.org_id == p.org.id))).scalars().first()
    if key is None:
        raise ApiError(404, "API key not found", "not_found")
    audit(session, p.org.id, p.actor, "api_key.revoked", "api_key", key.id, key.name)
    key.revoked_at = utcnow(); await session.commit()
    return {"deleted": True, "revoked": True, "id": key_id}

@router.get("/audit")
async def list_audit(entity_type: str | None = None, limit: int = Query(default=100, le=500),
                     session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    q = select(AuditLog).where(AuditLog.org_id == p.org.id)
    if entity_type:
        q = q.where(AuditLog.entity_type == entity_type)
    rows = (await session.execute(q.order_by(AuditLog.created_at.desc()).limit(limit))).scalars().all()
    return [audit_out(a) for a in rows]


@router.get("/audit/verify")
async def verify_audit_chain(session: AsyncSession = Depends(get_session), p: Principal = Depends(get_principal)):
    from app.models import audit_entry_hash
    rows = (await session.execute(select(AuditLog).where(
        AuditLog.org_id == p.org.id, AuditLog.chain_seq.is_not(None))
        .order_by(AuditLog.chain_seq))).scalars().all()
    prev, valid, broken_at = "0" * 64, True, None
    for row in rows:
        expect = audit_entry_hash(prev, row.org_id, row.actor_email, row.action,
                                  row.entity_type, row.entity_id, row.detail, row.created_at)
        if row.prev_hash != prev or row.entry_hash != expect:
            valid, broken_at = False, row.chain_seq
            break
        prev = row.entry_hash
    return {"valid": valid, "entries": len(rows), "broken_at_seq": broken_at, "head_hash": prev}
