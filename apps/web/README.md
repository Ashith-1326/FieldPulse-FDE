# FieldPulse FDE — web console

Next.js 15 console for FieldPulse FDE: client environment health, runbook deployments with approval checkpoints, incidents with SLA deadlines, billing, audit trail with signed evidence bundles, and member/API-key administration.

## Run locally

```bash
npm install
NEXT_PUBLIC_API_URL=http://localhost:8000 npm run dev
```

The API base defaults to `http://localhost:8000`; all calls go to `${NEXT_PUBLIC_API_URL}/api/v1` per `packages/contracts/CONTRACTS.md`. Demo workspace (Sandbox Tenant): `demo@fieldpulse.dev` / `fieldpulse-demo`.

## Docker

```bash
docker build --build-arg NEXT_PUBLIC_API_URL=https://api.example.com -t fieldpulse-web .
docker run -p 3000:3000 -e PORT=3000 fieldpulse-web
```

Standalone Next output; the container serves `node server.js` on `PORT`.
