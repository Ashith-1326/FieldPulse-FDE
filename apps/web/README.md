# FieldPulse FDE — web console

Next.js 15 console for FieldPulse FDE: client environment health, runbook deployments with approval checkpoints, incidents with SLA deadlines, billing, audit trail with signed evidence bundles, and member/API-key administration.

## Run locally

```bash
npm install
API_INTERNAL_URL=http://localhost:8000 npm run dev
```

Browser calls are same-origin (`/api/v1/...`, HttpOnly cookie session); `next.config.mjs` rewrites `/api/*` to `API_INTERNAL_URL` (default `http://localhost:8000`; `NEXT_PUBLIC_API_URL` is only the legacy fallback for that target and no browser code reads it). The rewrite target is baked in at build time. Demo workspace (Sandbox Tenant): `demo@fieldpulse.dev` / `fieldpulse-demo`.

## Docker

```bash
docker build --build-arg API_INTERNAL_URL=https://api.example.com --build-arg NEXT_PUBLIC_API_URL=https://api.example.com -t fieldpulse-web .
docker run -p 3000:3000 -e PORT=3000 fieldpulse-web
```

Standalone Next output; the container serves `node server.js` on `PORT`.
