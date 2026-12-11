# The Hostlens hub with the page it serves, published as spidey52/hostlens-hub on Docker Hub. Built from the
# repository root: npm run image (this machine) or npm run image:push (amd64 + arm64, to Docker Hub), from hub/.
FROM node:22-alpine AS ui
WORKDIR /ui
COPY ui/package.json ui/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY ui/ ./
RUN npx tsc --noEmit && npx vite build
# CSS light-dark() is rewritten by the build into a fallback that needs a color-scheme rule this page lacks: the colour
# then comes out transparent (table headers lost their tint in 0.1.0). Use the colour variables in styles.css instead.
RUN if grep -q -- '--lightningcss-light' dist/assets/*.css; then echo 'ui: light-dark() in the CSS, see the note above'; exit 1; fi

FROM node:22-alpine AS build
WORKDIR /app
COPY hub/package.json hub/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY hub/tsconfig.json ./
COPY hub/src ./src
RUN npx tsc -p .

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production HUB_UI_DIR=/app/ui
COPY hub/package.json hub/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY hub/drizzle ./drizzle
COPY --from=ui /ui/dist ./ui
# `docker exec -it hostlens-hub hostlens-hub user add <name>`
RUN printf '#!/bin/sh\nexec node /app/dist/main.js "$@"\n' > /usr/local/bin/hostlens-hub && chmod +x /usr/local/bin/hostlens-hub
USER node
EXPOSE 9600
ENTRYPOINT ["node", "/app/dist/main.js"]
CMD ["start"]
