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
const HISTORY_CACHE_TTL_MS = 60_000;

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

type CacheEntry = { expiresAt: number; payload: YahooChartResult };
const cache = new Map<string, CacheEntry>();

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

async function fetchChart(
  symbol: string,
  range: string,
  interval: string,
  ttlMs: number,
): Promise<YahooChartResult> {
  const cacheKey = `${symbol}:${range}:${interval}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.payload;
  }

  const url = `${YAHOO_CHART_URL}/${encodeURIComponent(symbol)}?range=${encodeURIComponent(range)}&interval=${encodeURIComponent(interval)}&events=div%2Csplits`;
  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0 (compatible; YahooFinanceDataService/1.0)",
      },
    });
  } catch (error) {
    throw new Error(`Yahoo Finance request failed: ${error instanceof Error ? error.message : "network error"}`);
  }

  let payload: YahooChartPayload;
  try {
    payload = (await response.json()) as YahooChartPayload;
  } catch {
    throw new Error("Yahoo Finance returned an invalid response");
  }

  const result = payload.chart?.result?.[0];
  if (!response.ok || !result) {
    const description = asString(payload.chart?.error?.description);
    throw new Error(description ?? `Yahoo Finance returned HTTP ${response.status}`);
  }

  cache.set(cacheKey, { expiresAt: Date.now() + ttlMs, payload: result });
  return result;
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
    const result = await fetchChart(symbol, "5d", "1d", QUOTE_CACHE_TTL_MS);
    const series = getSeries(result);
    const meta = result.meta ?? {};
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
    const result = await fetchChart(symbol, range, interval, HISTORY_CACHE_TTL_MS);
    const series = getSeries(result);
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
      exchange: asString(result.meta?.exchangeName),
      currency: asString(result.meta?.currency),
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