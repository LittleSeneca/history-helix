# Multi-stage: build the static site with Node, serve with nginx
# (DESIGN.md §6.2 — helix.brooks-security.com on the existing Traefik Gateway)

# ── Stage 1: Build ─────────────────────────────────────────
FROM node:26-alpine AS build

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# ── Stage 2: Serve ─────────────────────────────────────────
FROM nginx:alpine

# Enable gzip_static + long-lived asset caching
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf

# Copy static dist/ (including pre-compressed .gz assets & compact datasets)
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
