import { Router, type IRouter } from "express";
import {
  GetFinanceHistoryParams,
  GetFinanceHistoryQueryParams,
  GetFinanceHistoryResponse,
  GetFinanceQuoteParams,
  GetFinanceQuoteResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();

const YAHOO_CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart";
const QUOTE_CACHE_TTL_MS = 15_000;
const HISTORY_CACHE_TTL_MS = 30_000;
const STALE_CACHE_MAX_AGE_MS = 5 * 60_000;
const UPSTREAM_TIMEOUT_MS = 8_000;
const MAX_UPSTREAM_ATTEMPTS = 3;
const MAX_CACHE_ENTRIES = 500;

type YahooChartResult = {
  meta?: {
    currency?: unknown;
    symbol?: unknown;
    exchangeName?: unknown;
    instrumentType?: unknown;
    regularMarketPrice?: unknown;
    regularMarketDayHigh?: unknown;
    regularMarketDayLow?: unknown;
    regularMarketVolume?: unknown;
    regularMarketTime?: unknown;
    chartPreviousClose?: unknown;
  };
  timestamp?: unknown;
  indicators?: {
    quote?: Array<{
      open?: unknown[];
      high?: unknown[];
      low?: unknown[];
      close?: unknown[];
      volume?: unknown[];
    }>;
  };
};

type YahooChartPayload = {
  chart?: {
    result?: YahooChartResult[] | null;
    error?: { description?: unknown } | null;
  };
};

type CacheEntry = {
  expiresAt: number;
  staleUntil: number;
  updatedAt: number;
  payload: YahooChartResult;
};
type ChartFetchResult = {
  payload: YahooChartResult;
  stale: boolean;
  updatedAt: number;
};

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<ChartFetchResult>>();

function getSymbolParam(req: { params: Record<string, string | string[]> }): string {
  const raw = req.params.symbol;
  return (Array.isArray(raw) ? raw[0] : raw).toUpperCase();
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asTimestamp(value: unknown): string | null {
  return typeof value === "number" && Number.isFinite(value)
    ? new Date(value * 1000).toISOString()
    : null;
}

function getLatestValidIndex(timestamps: unknown[], closes: unknown[]): number {
  for (let index = timestamps.length - 1; index >= 0; index -= 1) {
    if (typeof timestamps[index] === "number" && asNumber(closes[index]) !== null) {
      return index;
    }
  }
  return -1;
}

function setMarketDataHeaders(
  res: { setHeader(name: string, value: string): void },
  result: ChartFetchResult,
) {
  res.setHeader("Cache-Control", "private, max-age=15");
  res.setHeader("X-Market-Data-Status", result.stale ? "stale" : "fresh");
  res.setHeader("X-Market-Data-Updated-At", new Date(result.updatedAt).toISOString());
}

function rememberCache(cacheKey: string, payload: YahooChartResult, ttlMs: number) {
  if (cache.size >= MAX_CACHE_ENTRIES && !cache.has(cacheKey)) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey) cache.delete(oldestKey);
  }

  const now = Date.now();
  cache.set(cacheKey, {
    expiresAt: now + ttlMs,
    staleUntil: now + STALE_CACHE_MAX_AGE_MS,
    updatedAt: now,
    payload,
  });
}

class YahooUpstreamError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "YahooUpstreamError";
  }
}

async function fetchChartFromYahoo(url: string): Promise<YahooChartResult> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= MAX_UPSTREAM_ATTEMPTS; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: "application/json",
          "User-Agent": "Mozilla/5.0 (compatible; YahooFinanceDataService/1.0)",
        },
      });

      let payload: YahooChartPayload;
      try {
        payload = (await response.json()) as YahooChartPayload;
      } catch {
        throw new YahooUpstreamError("Yahoo Finance returned an invalid response", true);
      }

      const result = payload.chart?.result?.[0];
      if (!response.ok || !result) {
        const description = asString(payload.chart?.error?.description);
        throw new YahooUpstreamError(
          description ?? `Yahoo Finance returned HTTP ${response.status}`,
          response.status === 408 || response.status === 429 || response.status >= 500,
        );
      }

      return result;
    } catch (error) {
      lastError = error;
      const normalized =
        error instanceof YahooUpstreamError
          ? error
          : new YahooUpstreamError(
              error instanceof DOMException && error.name === "AbortError"
                ? `Yahoo Finance request timed out after ${UPSTREAM_TIMEOUT_MS / 1000}s`
                : `Yahoo Finance request failed: ${error instanceof Error ? error.message : "network error"}`,
              true,
            );

      if (!normalized.retryable || attempt === MAX_UPSTREAM_ATTEMPTS) {
        throw normalized;
      }

      await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** (attempt - 1)));
    } finally {
      clearTimeout(timeout);
    }
  }

  throw lastError instanceof Error ? lastError : new Error("Yahoo Finance request failed");
}

async function fetchChart(
  symbol: string,
  range: string,
  interval: string,
  ttlMs: number,
): Promise<ChartFetchResult> {
  const cacheKey = `${symbol}:${range}:${interval}`;
  const now = Date.now();
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return { payload: cached.payload, stale: false, updatedAt: cached.updatedAt };
  }

  const url = `${YAHOO_CHART_URL}/${encodeURIComponent(symbol)}?range=${encodeURIComponent(range)}&interval=${encodeURIComponent(interval)}&events=div%2Csplits`;
  const existingRequest = inFlight.get(cacheKey);
  if (existingRequest) return existingRequest;

  const request = (async (): Promise<ChartFetchResult> => {
    try {
      const payload = await fetchChartFromYahoo(url);
      const updatedAt = Date.now();
      rememberCache(cacheKey, payload, ttlMs);
      return { payload, stale: false, updatedAt };
    } catch (error) {
      const fallback = cache.get(cacheKey);
      if (fallback && fallback.staleUntil > Date.now()) {
        return { payload: fallback.payload, stale: true, updatedAt: fallback.updatedAt };
      }
      throw error;
    } finally {
      inFlight.delete(cacheKey);
    }
  })();

  inFlight.set(cacheKey, request);
  return request;
}

function getSeries(result: YahooChartResult) {
  const timestamps = Array.isArray(result.timestamp) ? result.timestamp : [];
  const quote = result.indicators?.quote?.[0] ?? {};
  return {
    timestamps,
    opens: Array.isArray(quote.open) ? quote.open : [],
    highs: Array.isArray(quote.high) ? quote.high : [],
    lows: Array.isArray(quote.low) ? quote.low : [],
    closes: Array.isArray(quote.close) ? quote.close : [],
    volumes: Array.isArray(quote.volume) ? quote.volume : [],
  };
}

router.get("/finance/quote/:symbol", async (req, res): Promise<void> => {
  const params = GetFinanceQuoteParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid ticker symbol" });
    return;
  }

  const symbol = getSymbolParam(req);
  try {
    const fetched = await fetchChart(symbol, "5d", "1d", QUOTE_CACHE_TTL_MS);
    setMarketDataHeaders(res, fetched);
    const series = getSeries(fetched.payload);
    const meta = fetched.payload.meta ?? {};
    const index = getLatestValidIndex(series.timestamps, series.closes);
    const price = asNumber(meta.regularMarketPrice) ?? asNumber(series.closes[index]);
    const previousClose =
      asNumber(meta.chartPreviousClose) ??
      (index > 0 ? asNumber(series.closes[index - 1]) : null);
    const change = price !== null && previousClose !== null ? price - previousClose : null;
    const changePercent =
      change !== null && previousClose !== null && previousClose !== 0
        ? (change / previousClose) * 100
        : null;

    const data = GetFinanceQuoteResponse.parse({
      symbol,
      exchange: asString(meta.exchangeName),
      quoteType: asString(meta.instrumentType),
      currency: asString(meta.currency),
      price,
      change,
      changePercent,
      dayHigh: asNumber(meta.regularMarketDayHigh) ?? asNumber(series.highs[index]),
      dayLow: asNumber(meta.regularMarketDayLow) ?? asNumber(series.lows[index]),
      open: asNumber(series.opens[index]),
      previousClose,
      volume: asNumber(meta.regularMarketVolume) ?? asNumber(series.volumes[index]),
      marketTime: asTimestamp(meta.regularMarketTime) ?? asTimestamp(series.timestamps[index]),
    });
    res.json(data);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Yahoo Finance request failed";
    req.log.warn({ symbol, err: message }, "Yahoo Finance quote lookup failed");
    res.status(/not found|no data|invalid symbol/i.test(message) ? 404 : 502).json({ error: message });
  }
});

router.get("/finance/history/:symbol", async (req, res): Promise<void> => {
  const pathParams = GetFinanceHistoryParams.safeParse(req.params);
  const queryParams = GetFinanceHistoryQueryParams.safeParse(req.query);
  if (!pathParams.success || !queryParams.success) {
    res.status(400).json({ error: "Invalid symbol, range, or interval" });
    return;
  }

  const symbol = getSymbolParam(req);
  const range = queryParams.data.range;
  const interval = queryParams.data.interval;

  try {
    const fetched = await fetchChart(symbol, range, interval, HISTORY_CACHE_TTL_MS);
    setMarketDataHeaders(res, fetched);
    const series = getSeries(fetched.payload);
    const candles = series.timestamps.flatMap((timestamp, index) => {
      const parsedTimestamp = asTimestamp(timestamp);
      return parsedTimestamp
        ? [{
            timestamp: parsedTimestamp,
            open: asNumber(series.opens[index]),
            high: asNumber(series.highs[index]),
            low: asNumber(series.lows[index]),
            close: asNumber(series.closes[index]),
            volume: asNumber(series.volumes[index]),
          }]
        : [];
    });

    const data = GetFinanceHistoryResponse.parse({
      symbol,
      exchange: asString(fetched.payload.meta?.exchangeName),
      currency: asString(fetched.payload.meta?.currency),
      interval,
      range,
      candles,
    });
    res.json(data);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Yahoo Finance request failed";
    req.log.warn({ symbol, range, interval, err: message }, "Yahoo Finance history lookup failed");
    res.status(/not found|no data|invalid symbol/i.test(message) ? 404 : 502).json({ error: message });
  }
});

export default router;