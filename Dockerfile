# ─── base ──────────────────────────────────────────────────────────────────────
FROM node:24.15.0-slim AS base

WORKDIR /app

# yt-dlp + ffmpeg
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl ca-certificates ffmpeg python3 python3-pip \
    && pip3 install --no-cache-dir --break-system-packages --upgrade "yt-dlp[default,curl-cffi]" \
    && rm -rf /var/lib/apt/lists/* \
    && yt-dlp --version

# Network debugging tools for troubleshooting
RUN apt-get update && apt-get install -y --no-install-recommends \
    iputils-ping net-tools dnsutils curl \
    && rm -rf /var/lib/apt/lists/*

# ─── builder ───────────────────────────────────────────────────────────────────
FROM base AS builder

COPY .npmrc package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src/ ./src/
# Alle Imports in src/ müssen .js-Extensions tragen (ESM-Konvention im Projekt).
# Falls tsc hier scheitert, zuerst 'npx tsc --noEmit' lokal prüfen.
RUN npx tsc

# ─── web-builder ──────────────────────────────────────────────────────────────
FROM node:24.15.0-slim AS web-builder

WORKDIR /app

COPY mobile/package*.json ./mobile/
RUN cd mobile && npm ci

COPY mobile/ ./mobile/
COPY scripts/mobile/expo-export-web.mjs ./scripts/mobile/expo-export-web.mjs
# EXPO_PUBLIC_* werden zur Build-Zeit in das statische Web-Bundle inlined (nicht
# zur Laufzeit gelesen). Northflank-Runtime-Secrets erreichen das Bundle NICHT —
# die Werte muessen hier als Build-Args ankommen, sonst landet Supabase-Auth als
# `undefined` im Bundle ("Supabase Auth ist nicht konfiguriert").
ARG EXPO_PUBLIC_SUPABASE_URL
ARG EXPO_PUBLIC_SUPABASE_ANON_KEY
ARG EXPO_PUBLIC_LOGIN_FIRST_ACCOUNT_GATE
ARG EXPO_PUBLIC_VAPID_PUBLIC_KEY
ENV EXPO_PUBLIC_SUPABASE_URL=$EXPO_PUBLIC_SUPABASE_URL
ENV EXPO_PUBLIC_SUPABASE_ANON_KEY=$EXPO_PUBLIC_SUPABASE_ANON_KEY
ENV EXPO_PUBLIC_LOGIN_FIRST_ACCOUNT_GATE=$EXPO_PUBLIC_LOGIN_FIRST_ACCOUNT_GATE
# VAPID public key is inlined into the bundle by Expo at build time. Setting it
# only as a Northflank runtime secret is NOT enough — the mobile bundle must be
# rebuilt with this value present. Pass it as a Docker build-arg via GitHub Actions
# (see docs/pwa-runbook.md, Push-Setup section). Defaulting to empty does not break
# existing builds; push notifications are simply disabled until the key is supplied.
ENV EXPO_PUBLIC_VAPID_PUBLIC_KEY=$EXPO_PUBLIC_VAPID_PUBLIC_KEY
# Wrapper umgeht den bekannten Expo-Export-Post-Hang: timeout + Log-Marker-Check.
# Siehe docs/PROJECT_LEARNINGS.md, Eintrag "expo-export-hangs-postbuild".
RUN cd mobile && CI=1 EXPO_EXPORT_TIMEOUT_SECONDS=300 node ../scripts/mobile/expo-export-web.mjs --output-dir ../public

# PWA Service Worker: erzeuge public/sw.js. Dieser Stage ruft den Expo-Export
# direkt auf und umgeht damit `npm run build:mobile`/`postbuild:mobile` — der
# SW-Build muss hier repliziert werden, sonst fehlt /sw.js im Prod-Image und die
# SW-Registrierung laeuft auf 404 (keine Offline-/Update-/Auth-Cache-Funktion).
# build-sw.ts braucht die Root-devDeps (esbuild + workbox-* + tsx). Kein
# --ignore-scripts: esbuild richtet sein Plattform-Binary per postinstall ein.
COPY .npmrc package*.json ./
RUN npm ci
COPY scripts/pwa ./scripts/pwa
RUN npx tsx scripts/pwa/build-sw.ts

# ─── production ────────────────────────────────────────────────────────────────
FROM base AS production

ENV NODE_ENV=production

COPY .npmrc package*.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist
COPY --from=web-builder /app/public ./public
# changelog.json ist im Repo manuell gepflegt; Squash-Merges koennen die Datei
# auf main loeschen (siehe docs/PROJECT_LEARNINGS.md "squash-merge-deletes-changelog-json-breaks-docker").
# Bind-Mount + Fallback verhindern, dass der Build dann scheitert. Der
# changelog-update.yml-Workflow legt sie beim naechsten Version-Bump wieder neu an.
RUN --mount=type=bind,source=public,target=/tmp/public-host \
    if [ -f /tmp/public-host/changelog.json ]; then \
      cp /tmp/public-host/changelog.json ./public/changelog.json; \
    else \
      echo '{"version":"0.0.0","entries":[]}' > ./public/changelog.json; \
    fi

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -f http://localhost:3000/api/v1/health || exit 1

CMD ["node", "dist/index.js"]

# ─── dev ───────────────────────────────────────────────────────────────────────
FROM base AS dev

ENV NODE_ENV=development

COPY .npmrc package*.json ./
RUN npm ci

EXPOSE 3000

CMD ["npx", "tsx", "watch", "src/index.ts"]
