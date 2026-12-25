# Pinned to the 3.12 minor line (floating patch for security fixes);
# requirements.txt pins every package exactly. No digest pin: it would
# silently freeze base-image CVE fixes on a free-tier demo.
FROM python:3.12-slim
# PORT here is only the local default; Render/compose inject PORT at
# runtime and the CMD binds ${PORT}, never a hardcoded port.
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PIP_NO_CACHE_DIR=1 PORT=8000
WORKDIR /srv/api
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY pyproject.toml alembic.ini ./
COPY alembic ./alembic
COPY app ./app
RUN useradd --create-home --uid 10001 fieldpulse && chown -R fieldpulse:fieldpulse /srv/api
USER fieldpulse
EXPOSE 8000
# No curl/wget in slim; probe with the stdlib. /readyz (db+redis) is the
# right gate for compose depends_on; Render uses render.yaml's
# healthCheckPath instead and ignores this.
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=3 \
  CMD python -c "import os,urllib.request; urllib.request.urlopen(f\"http://127.0.0.1:{os.environ.get('PORT','8000')}/readyz\", timeout=4)"
# Migrations + seed are idempotent (alembic head is a no-op when current;
# seed refreshes heartbeats only), so running them on every boot is the
# free-tier substitute for a paid pre-deploy command. Single instance
# only: two replicas booting together would race migrations/seed.
# Fail-fast is deliberate: if the DB is unreachable the container exits
# and the platform restarts it, rather than serving 500s.
CMD ["sh", "-c", "alembic upgrade head && python -m app.seed && exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
