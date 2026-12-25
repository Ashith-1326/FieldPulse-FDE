export type Role = "owner" | "fde" | "client_admin" | "viewer";
export interface User { id: string; email: string; [k: string]: unknown }
export interface Org { id: string; name: string; slug?: string; sandbox?: boolean; plan?: string; [k: string]: unknown }
export interface AuthResponse { user: User; org: Org; role: Role; mfa_enabled?: boolean; mfa_required?: boolean; mfa_token?: string }
export interface Me { user: User; org: Org; role: Role; mfa_enabled?: boolean }
export type EnvStatus = "healthy" | "degraded" | "down" | "unknown";
export interface Environment {
  id: string; name: string; client_name: string; kind: "staging" | "production";
  connector_type: string; connector_endpoint: string; connector_secret_masked: string | null;
  current_version: string; desired_version: string | null; status: EnvStatus;
  last_heartbeat_at: string | null; sla_target_pct: number; uptime_pct: number; burn_rate: number; created_at: string;
}
export interface TelemetryPoint { ts: string; events: number; errors: number; avg_latency_ms: number }
export interface TelemetryEvent { id: string; environment_id: string; kind: string; latency_ms: number | null; error: boolean; message: string | null; received_at: string; event_id: string }
export interface EnvironmentDetail extends Environment { telemetry_series: TelemetryPoint[]; recent_events: TelemetryEvent[] }
export interface RunbookStep { order: number; title: string; kind: "check" | "deploy" | "verify" | "notify"; command?: string }
export interface Runbook { id: string; name: string; description: string; steps: RunbookStep[]; created_at: string }
export type DeploymentState = "DRAFT" | "VERIFYING" | "PROMOTED" | "ROLLED_BACK" | "AUDITED" | "FAILED";
export interface Deployment {
  id: string; environment_id: string; environment_name: string; runbook_id: string; runbook_name: string;
  from_version: string; to_version: string; state: DeploymentState; created_by: string;
  approved_by: string | null; approval_reason: string | null;
  dry_run_diff: { field: string; current: string; desired: string; change: string }[];
  transitions: { from_state: string | null; to_state: string; actor: string; reason: string | null; at: string }[];
  created_at: string; updated_at: string;
}
export interface Incident {
  id: string; environment_id: string | null; environment_name: string | null;
  severity: "sev1" | "sev2" | "sev3" | "sev4"; source: string; title: string; detail: string | null;
  status: "open" | "acknowledged" | "resolved"; assignee_id: string | null; assignee_email: string | null;
  sla_deadline_at: string | null; created_at: string; acknowledged_at: string | null; resolved_at: string | null;
}
export interface Usage { seats: number; seat_quota: number; environments: number; environment_quota: number; telemetry_events: number; telemetry_quota: number; plan: string; overage?: Record<string, number> | number }
export interface Overview {
  environments: { total: number; healthy: number; degraded: number; down: number };
  deployments: { total: number; promoted: number; rolled_back: number; in_flight: number };
  incidents: { open: number; sev1: number; sev2: number };
  sla: { avg_uptime_pct: number; worst_burn_rate: number };
  usage: Usage; recent_deployments: Deployment[]; recent_incidents: Incident[];
  telemetry_series: TelemetryPoint[]; sandbox: boolean;
}
export interface Plan { key: "starter" | "growth" | "enterprise"; name: string; price_inr_month: number; price_paise: number; currency: "INR"; gst_rate_pct: number; seats: number; environments: number; telemetry_events: number }
export interface Invoice { id: string; number: string; amount_paise: number; currency: string; subtotal_paise: number; gst_paise: number; cgst_paise: number; sgst_paise: number; igst_paise: number; gstin?: string | null; provider?: string; status: "paid" | "open" | "void"; period_start: string; period_end: string; sandbox: boolean; hosted_url?: string }
export interface Billing { plan: Plan | string; subscription: { status: string; current_period_end: string | null; stripe_customer_id?: string }; usage: Usage & Record<string, unknown>; plans: Plan[]; invoices: Invoice[]; billing_configured: boolean; provider?: string; currency?: string; gst_rate_pct?: number; razorpay_configured?: boolean; razorpay_key_id?: string | null; stripe_configured?: boolean; profile?: { gstin: string | null; billing_state_code: string | null; phone: string | null } }
export interface Member { user_id: string; email: string; role: Role; created_at: string }
export interface ApiKey { id: string; name: string; scopes: string[]; prefix: string; created_at: string; last_used_at: string | null; expires_at?: string | null; revoked?: boolean }
export interface AuditLog { id: string; actor_email: string; action: string; entity_type: string; entity_id: string; detail: string | Record<string, unknown> | null; created_at: string }
export interface Bundle { id: string; deployment_id: string; sha256: string; signature: string; public_key: string; created_at: string; manifest: Record<string, unknown> }
