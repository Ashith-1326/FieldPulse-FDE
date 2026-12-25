"""FieldPulse drift-sweep worker (not in the Render blueprint; run anywhere).

Two modes:
- HTTP: set API_URL (e.g. https://fieldpulse-api.onrender.com) + API_KEY (fp_... write scope)
  -> POST /api/v1/incidents/sweep every SWEEP_INTERVAL_SECONDS (default 300).
- Direct DB: set DATABASE_URL and run with apps/api on PYTHONPATH
  (PYTHONPATH=apps/api python apps/worker/worker.py) -> sweeps every org in-process
  using the same sweep_org logic as the API endpoint.
"""
from __future__ import annotations
import asyncio, logging, os, sys

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("fieldpulse.worker")
INTERVAL = int(os.environ.get("SWEEP_INTERVAL_SECONDS", "300"))

async def sweep_http(api_url: str, api_key: str) -> None:
    import httpx
    async with httpx.AsyncClient(timeout=30) as client:
        resp = await client.post(f"{api_url.rstrip('/')}/api/v1/incidents/sweep",
                                 headers={"X-API-Key": api_key})
        resp.raise_for_status()
        created = resp.json().get("created", [])
        log.info("http sweep: %d incident(s) created", len(created))

async def sweep_db() -> None:
    sys.path.insert(0, os.environ.get("API_PATH", "apps/api"))
    from sqlalchemy import select
    from app.db import SessionLocal
    from app.helpers import sweep_org
    from app.models import Org
    async with SessionLocal() as session:
        org_ids = (await session.execute(select(Org.id))).scalars().all()
        total = 0
        for org_id in org_ids:
            created = await sweep_org(session, org_id, actor="worker")
            total += len(created)
        await session.commit()
        log.info("db sweep: %d org(s), %d incident(s) created", len(org_ids), total)

async def main() -> None:
    api_url, api_key = os.environ.get("API_URL", ""), os.environ.get("API_KEY", "")
    mode = "http" if api_url and api_key else "db"
    log.info("worker starting mode=%s interval=%ss", mode, INTERVAL)
    while True:
        try:
            if mode == "http":
                await sweep_http(api_url, api_key)
            else:
                await sweep_db()
        except Exception:
            log.exception("sweep failed; retrying next interval")
        await asyncio.sleep(INTERVAL)

if __name__ == "__main__":
    asyncio.run(main())
