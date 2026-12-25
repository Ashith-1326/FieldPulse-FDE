"""Security hardening: sessions, MFA, login backoff, idempotency, audit chain,
API-key expiry/revocation, Postgres RLS (defense in depth).

RLS caveat: policies restrict rows only when app.org_id is bound for the
transaction (set by the API after auth). When unset (auth lookup, webhooks,
seed, migrations) policies are permissive so those flows keep working; the
application's mandatory org_id predicates remain the primary isolation layer.
FORCE RLS applies even to the table owner; on Neon the app role owns tables,
so FORCE is required for policies to bite at all. A future split into a
non-owner app role + BYPASSRLS migration role would let us drop the
permissive-when-unset clause.
"""
from alembic import op
import sqlalchemy as sa
revision = "0003_security_hardening"
down_revision = "0002_india_inr_razorpay"
branch_labels = None
depends_on = None

TENANT_TABLES = ["environments", "telemetry_events", "runbooks", "deployments",
                 "incidents", "api_keys", "audit_logs", "subscriptions",
                 "invoices", "bundles", "memberships", "user_sessions",
                 "idempotency_records"]

def upgrade() -> None:
    op.add_column("users", sa.Column("totp_secret_enc", sa.String(500), nullable=True))
    op.add_column("users", sa.Column("totp_enabled", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("users", sa.Column("recovery_code_hashes", sa.JSON(), nullable=False, server_default="[]"))
    if op.get_bind().dialect.name == "postgresql":
        op.alter_column("environments", "connector_secret", type_=sa.String(1000))
    op.add_column("api_keys", sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("api_keys", sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("audit_logs", sa.Column("prev_hash", sa.String(64), nullable=False, server_default=""))
    op.add_column("audit_logs", sa.Column("entry_hash", sa.String(64), nullable=False, server_default=""))
    op.add_column("audit_logs", sa.Column("chain_seq", sa.BigInteger(), nullable=True))
    op.create_table("user_sessions",
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column("user_id", sa.String(32), sa.ForeignKey("users.id"), nullable=False, index=True),
        sa.Column("org_id", sa.String(32), sa.ForeignKey("orgs.id"), nullable=False, index=True),
        sa.Column("family_id", sa.String(32), nullable=False, index=True),
        sa.Column("refresh_hash", sa.String(64), nullable=False, unique=True, index=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("replaced_by", sa.String(32), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True))
    op.create_table("login_attempts",
        sa.Column("key_hash", sa.String(64), primary_key=True),
        sa.Column("failures", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False))
    op.create_table("idempotency_records",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("org_id", sa.String(32), sa.ForeignKey("orgs.id"), nullable=False, index=True),
        sa.Column("route", sa.String(200), nullable=False),
        sa.Column("status_code", sa.Integer(), nullable=False, server_default="200"),
        sa.Column("response", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False))
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        for table in TENANT_TABLES:
            op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
            op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
            op.execute(f"""
                CREATE POLICY tenant_isolation ON {table}
                USING (COALESCE(current_setting('app.org_id', true), '') = ''
                       OR org_id = current_setting('app.org_id', true))
                WITH CHECK (COALESCE(current_setting('app.org_id', true), '') = ''
                       OR org_id = current_setting('app.org_id', true))""")

def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        for table in TENANT_TABLES:
            op.execute(f"DROP POLICY IF EXISTS tenant_isolation ON {table}")
            op.execute(f"ALTER TABLE {table} DISABLE ROW LEVEL SECURITY")
    op.drop_table("idempotency_records")
    op.drop_table("login_attempts")
    op.drop_table("user_sessions")
    for col in ("chain_seq", "entry_hash", "prev_hash"):
        op.drop_column("audit_logs", col)
    for col in ("revoked_at", "expires_at"):
        op.drop_column("api_keys", col)
    for col in ("recovery_code_hashes", "totp_enabled", "totp_secret_enc"):
        op.drop_column("users", col)
