# FieldPulse worker

Drift-sweep loop (stale heartbeat / error-budget burn -> deduped incidents).
Not part of the Render blueprint; run it anywhere:

- HTTP mode: `API_URL=https://<api-host> API_KEY=fp_... python worker.py`
  (key needs `write` scope; create one in the UI under API keys).
- Direct DB mode: `DATABASE_URL=... PYTHONPATH=../api python worker.py`

`SWEEP_INTERVAL_SECONDS` defaults to 300. Requires `httpx` (HTTP mode) or the
API requirements (DB mode).
