from logging.config import fileConfig

from alembic import context
from sqlalchemy import create_engine, pool, text

from app import models  # noqa: F401
from app.config import get_settings
from app.db import Base

config = context.config
if config.config_file_name is not None:
    fileConfig(config.config_file_name, disable_existing_loggers=False)


def run(connection) -> None:
    # Only one process may migrate at a time.
    connection.execute(text("SELECT pg_advisory_xact_lock(hashtextextended('hum2music:migrations', 0))"))
    context.configure(connection=connection, target_metadata=Base.metadata, compare_type=True)
    with context.begin_transaction():
        context.run_migrations()


if context.is_offline_mode():
    raise RuntimeError("Migrations inspect the existing schema and need a live database connection.")

shared = config.attributes.get("connection")
if shared is not None:
    run(shared)
else:
    engine = create_engine(get_settings().database_url, poolclass=pool.NullPool)
    with engine.begin() as connection:
        run(connection)
    engine.dispose()
