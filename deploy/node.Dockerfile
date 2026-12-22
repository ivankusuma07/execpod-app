# Builds one Node service from the monorepo: --build-arg APP=api|facilitator
FROM node:22-alpine AS build
ARG APP
RUN corepack enable
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json turbo.json tsconfig.base.json ./
COPY packages ./packages
COPY apps/${APP} ./apps/${APP}
RUN pnpm install --frozen-lockfile --filter "@execpod/${APP}..."
RUN pnpm turbo run build --filter "@execpod/${APP}..."
RUN pnpm --filter "@execpod/${APP}" deploy --prod --legacy /out

FROM node:22-alpine
ARG APP
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out ./
# API migrations live next to dist (drizzle/); harmless for the facilitator.
USER node
CMD ["node", "dist/index.js"]
