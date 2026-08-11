# Yahoo Finance Scraper

An API service that fetches current quotes and historical OHLCV candles from Yahoo Finance.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server
- `PORT=18169 BASE_PATH=/ pnpm --filter @workspace/price-action-terminal run dev` — run the price action terminal
- Replit workflows: **API Server** and **Price Action Terminal**
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec

The terminal refreshes quote data every 15 seconds and candle history every 30 seconds when
Live mode is enabled. It shows the client update age and degraded/stale states rather than
claiming millisecond-level real-time data. The API uses an 8-second upstream timeout,
bounded retries, in-flight request de-duplication, a bounded in-memory cache, and up to
five minutes of stale data when Yahoo Finance is temporarily unavailable.

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)

## Where things live

- `lib/api-spec/openapi.yaml` — source of truth for the quote and history API contracts
- `artifacts/api-server/src/routes/finance.ts` — Yahoo Finance fetching, normalization, caching, and error handling
- `lib/api-client-react/src/generated/` — generated React Query client types and hooks
- `lib/api-zod/src/generated/` — generated server-side validation schemas

## Architecture decisions

- Uses Yahoo Finance's public chart endpoint to return normalized JSON without requiring an API key.
- Keeps short in-memory caches to reduce upstream requests while keeping quote and history data reasonably fresh.
- Validates ticker symbols and history query values through the OpenAPI-generated Zod schemas.

## Product

- `GET /api/finance/quote/:symbol` returns the latest price snapshot and day metrics.
- `GET /api/finance/history/:symbol?range=1mo&interval=1d` returns normalized OHLCV candles.

## User preferences

_Populate as you build — explicit user instructions worth remembering across sessions._

## Gotchas

- Yahoo Finance is an upstream public data source; upstream availability and throttling can affect requests.
- Re-run API codegen after changing `lib/api-spec/openapi.yaml`.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
