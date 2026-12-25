# FieldPulse worker

Drift-sweep loop (stale heartbeat / error-budget burn -> deduped incidents).
Not part of the Render blueprint; run it anywhere:

- HTTP mode: `API_URL=https://<api-host> API_KEY=fp_... python worker.py`
  (key needs `write` scope; create one in the UI under API keys).
- Direct DB mode: `DATABASE_URL=... PYTHONPATH=../api python worker.py`

`SWEEP_INTERVAL_SECONDS` defaults to 300. Requires `httpx` (HTTP mode) or the
API requirements (DB mode).

In docker-compose: `docker compose --profile worker up worker` (direct-DB
mode by default; set `API_URL` + `API_KEY` in `.env` for HTTP mode,
`SWEEP_INTERVAL_SECONDS` to tune). Note HTTP mode against a sleeping free
Render API can time out on the ~50s cold wake (30s client timeout); the
sweep retries next interval.
