# syntax=docker/dockerfile:1
# Pinned to the Node 24 line (package.json engines >=24, floating patch
# for security fixes); package-lock.json pins every package exactly.
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# npm ci only: falling back to `npm install` on lockfile drift would
# silently build an untested dependency tree. Fail the build instead.
RUN npm ci --no-audit --no-fund
FROM node:24-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Build-time only: next.config.mjs bakes the /api rewrite target from
# API_INTERNAL_URL (NEXT_PUBLIC_API_URL is the legacy fallback). Render
# passes these as build args from render.yaml envVars; compose passes
# http://api:8000. Changing either requires a rebuild, not a restart.
ARG NEXT_PUBLIC_API_URL=http://localhost:8000
ARG API_INTERNAL_URL=
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL API_INTERNAL_URL=$API_INTERNAL_URL NEXT_TELEMETRY_DISABLED=1
RUN npm run build
FROM node:24-alpine AS runner
WORKDIR /app
# PORT/HOSTNAME are defaults; the platform injects PORT at runtime and
# the standalone server.js reads both from the environment itself.
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
RUN addgroup -S nodejs && adduser -S nextjs -G nodejs
COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
USER nextjs
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# exec so node is PID 1 and receives SIGTERM directly (graceful stop);
# a bare `sh -c "... node server.js"` swallows the signal.
CMD ["sh", "-c", "exec env HOSTNAME=0.0.0.0 PORT=${PORT:-3000} node server.js"]
