from __future__ import annotations
from collections.abc import AsyncIterator
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from app.config import settings
_connect_args = settings.db_connect_args
engine = create_async_engine(settings.database_url, connect_args=_connect_args,
                             pool_pre_ping=not settings.database_url.startswith("sqlite"),
                             pool_recycle=1800, future=True)
if settings.database_url.startswith("sqlite"):
    @event.listens_for(engine.sync_engine, "connect")
    def _sqlite_pragmas(dbapi_conn, _record):
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA foreign_keys=ON")   # match Postgres FK enforcement
        cur.execute("PRAGMA busy_timeout=5000")  # wait, don't 500 on writer contention
        cur.execute("PRAGMA journal_mode=WAL")
        cur.close()
SessionLocal = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
async def get_session() -> AsyncIterator[AsyncSession]:
    async with SessionLocal() as session:
        try:
            yield session
        except Exception:
            await session.rollback()
            raise
