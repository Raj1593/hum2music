"""Add project ownership and persistent Save As idempotency keys.

Revision ID: 0002
Revises: 0001
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("projects", sa.Column("owner_id", sa.String(128), server_default="local", nullable=False))
    op.create_index("ix_projects_owner_id", "projects", ["owner_id"])
    op.create_table(
        "idempotency_keys",
        sa.Column("owner_id", sa.String(128), primary_key=True),
        sa.Column("key", UUID(as_uuid=True), primary_key=True),
        sa.Column("project_id", UUID(as_uuid=True), sa.ForeignKey("projects.id", ondelete="SET NULL"), nullable=True),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )


def downgrade() -> None:
    raise RuntimeError("Downgrading would drop ownership and idempotency data. Restore a backup instead.")
