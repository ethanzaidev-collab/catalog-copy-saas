# One image for the web app, the worker and the migrations; the command decides which of them runs.
# Build:  docker build -t catalog-copy-saas:local .

FROM node:24-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 BUILD_STANDALONE=1
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npx next build && npx tsx scripts/build-server.ts

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
# The standalone output holds the server and only those packages it was seen to use.
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/dist ./dist
# The one folder that can be written to; only the payment stand-in uses it, for its volume.
RUN mkdir /data && chown node /data
# Nothing else in here belongs to this user, so a hole in the app cannot change the app.
USER node
EXPOSE 3000
CMD ["node", "server.js"]
