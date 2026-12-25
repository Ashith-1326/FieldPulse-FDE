"""Audit fixes: unique API-key prefix, unique audit chain seq per org."""
from alembic import op
import sqlalchemy as sa
revision = "0004_audit_fixes"
down_revision = "0003_security_hardening"
branch_labels = None
depends_on = None

def upgrade() -> None:
    op.create_index("uq_api_keys_prefix", "api_keys", ["prefix"], unique=True)
    op.create_index("uq_audit_org_seq", "audit_logs", ["org_id", "chain_seq"], unique=True)

def downgrade() -> None:
    op.drop_index("uq_audit_org_seq", table_name="audit_logs")
    op.drop_index("uq_api_keys_prefix", table_name="api_keys")
