"""India INR billing: GST profile, paise invoices, Razorpay ids, payment events."""
from alembic import op
import sqlalchemy as sa
revision = "0002_india_inr_razorpay"
down_revision = "0001_initial"
branch_labels = None
depends_on = None

def upgrade() -> None:
    for col, typ in [("gstin", sa.String(15)), ("billing_state_code", sa.String(2)), ("phone", sa.String(15))]:
        op.add_column("orgs", sa.Column(col, typ, nullable=True))
    for col in ("razorpay_customer_id", "razorpay_subscription_id"):
        op.add_column("subscriptions", sa.Column(col, sa.String(200), nullable=True))
    op.add_column("subscriptions", sa.Column("provider", sa.String(32), nullable=False, server_default="razorpay"))
    for col, typ, default in [
        ("amount_paise", sa.Integer(), "0"), ("currency", sa.String(3), "'INR'"),
        ("subtotal_paise", sa.Integer(), "0"), ("gst_paise", sa.Integer(), "0"),
        ("cgst_paise", sa.Integer(), "0"), ("sgst_paise", sa.Integer(), "0"),
        ("igst_paise", sa.Integer(), "0"), ("provider", sa.String(32), "'razorpay'")]:
        op.add_column("invoices", sa.Column(col, typ, nullable=False, server_default=default))
    op.add_column("invoices", sa.Column("gstin", sa.String(15), nullable=True))
    if op.get_bind().dialect.name == "sqlite":  # SQLite cannot ADD a UNIQUE column
        op.add_column("invoices", sa.Column("provider_order_id", sa.String(200), nullable=True))
        op.add_column("invoices", sa.Column("provider_payment_id", sa.String(200), nullable=True))
        op.create_index("uq_invoices_provider_order", "invoices", ["provider_order_id"], unique=True)
        op.create_index("uq_invoices_provider_payment", "invoices", ["provider_payment_id"], unique=True)
    else:
        op.add_column("invoices", sa.Column("provider_order_id", sa.String(200), nullable=True, unique=True))
        op.add_column("invoices", sa.Column("provider_payment_id", sa.String(200), nullable=True, unique=True))
    op.create_table("payment_events",
        sa.Column("id", sa.String(200), primary_key=True),
        sa.Column("provider", sa.String(32), nullable=False),
        sa.Column("type", sa.String(200), nullable=False),
        sa.Column("payload", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False))

def downgrade() -> None:
    op.drop_table("payment_events")
    for col in ("provider_payment_id", "provider_order_id", "gstin", "provider", "igst_paise",
                "sgst_paise", "cgst_paise", "gst_paise", "subtotal_paise", "currency", "amount_paise"):
        op.drop_column("invoices", col)
    op.drop_column("subscriptions", "provider")
    for col in ("razorpay_subscription_id", "razorpay_customer_id"):
        op.drop_column("subscriptions", col)
    for col in ("phone", "billing_state_code", "gstin"):
        op.drop_column("orgs", col)
