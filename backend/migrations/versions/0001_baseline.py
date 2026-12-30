"""Adopt the pre-Alembic schema, creating only what is missing.

Revision ID: 0001
Revises:
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None


def _timestamp(name: str) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False)


def _project_fk() -> sa.ForeignKey:
    return sa.ForeignKey("projects.id", ondelete="CASCADE")


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    existing = set(inspector.get_table_names())

    if "projects" not in existing:
        op.create_table(
            "projects",
            sa.Column("id", UUID(as_uuid=True), primary_key=True),
            sa.Column("name", sa.String(160), nullable=False),
            sa.Column("description", sa.Text(), nullable=True),
            sa.Column("tempo_bpm", sa.Integer(), nullable=False),
            sa.Column("status", sa.String(32), nullable=False),
            sa.Column("session_json", JSONB(), nullable=True),
            _timestamp("created_at"),
            _timestamp("updated_at"),
        )
    elif "session_json" not in {column["name"] for column in inspector.get_columns("projects")}:
        op.add_column("projects", sa.Column("session_json", JSONB(), nullable=True))

    if "tracks" not in existing:
        op.create_table(
            "tracks",
            sa.Column("id", UUID(as_uuid=True), primary_key=True),
            sa.Column("project_id", UUID(as_uuid=True), _project_fk(), nullable=False),
            sa.Column("name", sa.String(160), nullable=False),
            sa.Column("instrument_id", sa.String(64), nullable=False),
            _timestamp("created_at"),
        )

    if "project_takes" not in existing:
        op.create_table(
            "project_takes",
            sa.Column("project_id", UUID(as_uuid=True), _project_fk(), primary_key=True),
            sa.Column("take_id", sa.String(128), primary_key=True),
            sa.Column("track_id", sa.String(128), nullable=False),
            sa.Column("name", sa.String(255), nullable=False),
            sa.Column("mime_type", sa.String(128), nullable=False),
            sa.Column("size_bytes", sa.Integer(), nullable=False),
            sa.Column("sha256", sa.String(64), nullable=False),
            sa.Column("meta", JSONB(), nullable=False),
            sa.Column("data", sa.LargeBinary(), nullable=False),
            _timestamp("created_at"),
        )

    if "app_settings" not in existing:
        op.create_table(
            "app_settings",
            sa.Column("key", sa.String(64), primary_key=True),
            sa.Column("value", sa.Text(), nullable=False),
            _timestamp("updated_at"),
        )


def downgrade() -> None:
    raise RuntimeError("Downgrading would drop user data. Restore a backup instead.")
