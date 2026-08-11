import { type FormEvent, type PointerEvent as ReactPointerEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Bell,
  ChevronDown,
  CircleAlert,
  Crosshair,
  Download,
  Gauge,
  Layers3,
  LayoutDashboard,
  Maximize2,
  Menu,
  Minimize2,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Target,
  TrendingUp,
  Wifi,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  getGetFinanceHistoryQueryKey,
  getGetFinanceQuoteQueryKey,
  getHealthCheckQueryKey,
  useGetFinanceHistory,
  useGetFinanceQuote,
  useHealthCheck,
} from '@workspace/api-client-react';
import type {
  FinanceCandle,
  GetFinanceHistoryInterval,
  GetFinanceHistoryRange,
} from '@workspace/api-client-react';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import NotFound from '@/pages/not-found';
import {
  Route,
  Switch,
  Router as WouterRouter,
} from 'wouter';

const queryClient = new QueryClient();

type Level = { label: string; price: number; tone: 'teal' | 'amber' | 'coral' };

const INSTRUMENTS = ['RELIANCE.NS', '^NSEI', 'NIFTYBANK.NS', 'AAPL', 'SPY'];
const RANGES: { label: string; value: GetFinanceHistoryRange }[] = [
  { label: '1D', value: '1d' }, { label: '5D', value: '5d' }, { label: '1M', value: '1mo' },
  { label: '3M', value: '3mo' }, { label: '6M', value: '6mo' }, { label: '1Y', value: '1y' },
  { label: '2Y', value: '2y' }, { label: '5Y', value: '5y' }, { label: 'MAX', value: 'max' },
];
const INTERVALS: { label: string; value: GetFinanceHistoryInterval }[] = [
  { label: '5m', value: '5m' }, { label: '15m', value: '15m' }, { label: '1h', value: '1h' },
  { label: '1D', value: '1d' }, { label: '1W', value: '1wk' }, { label: '1M', value: '1mo' },
];
const QUOTE_REFRESH_MS = 15_000;
const HISTORY_REFRESH_MS = 30_000;

function formatPrice(value: number | null | undefined, currency = '₹') {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  return `${currency === 'INR' ? '₹' : currency === 'USD' ? '$' : currency}${value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

function formatCompact(value: number | null | undefined) {
  if (value === null || value === undefined) return '—';
  if (value > 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (value > 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value > 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return value.toLocaleString('en-IN');
}

function ChartSkeleton() {
  return <div className="h-[420px] w-full animate-pulse rounded-lg bg-[hsl(var(--muted)/.55)]" data-testid="loading-chart" />;
}

function ChartEmpty({ message }: { message: string }) {
  return (
    <div className="flex h-[420px] flex-col items-center justify-center rounded-lg border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--muted)/.25)] text-center" data-testid="empty-chart">
      <BarChart3 className="mb-3 h-8 w-8 text-[hsl(var(--muted-foreground))]" />
      <p className="font-display text-sm font-semibold text-foreground">No candle context yet</p>
      <p className="mt-1 max-w-xs text-xs text-muted-foreground">{message}</p>
    </div>
  );
}

function PriceChart({
  candles,
  levels,
  currency,
  wide,
  onToggleWide,
}: {
  candles: FinanceCandle[];
  levels: Level[];
  currency: string;
  wide: boolean;
  onToggleWide: () => void;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  const [zoom, setZoom] = useState(1);
  const [start, setStart] = useState(0);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const dragOrigin = useRef<{ x: number; start: number } | null>(null);
  const pinchDistance = useRef<number | null>(null);
  const chart = useMemo(() => {
    const width = wide ? 1400 : 980;
    const height = wide ? 540 : 454;
    const plot = { left: 14, right: 92, top: 22, bottom: 86 };
    const valid = candles.filter((c) => c.open !== null && c.high !== null && c.low !== null && c.close !== null);
    if (!valid.length) return null;
    const visibleCount = Math.max(20, Math.min(valid.length, Math.round(valid.length / zoom)));
    const safeStart = Math.min(Math.max(0, start), Math.max(0, valid.length - visibleCount));
    const visible = valid.slice(safeStart, safeStart + visibleCount);
    const highs = valid.map((c) => c.high as number);
    const lows = valid.map((c) => c.low as number);
    const max = Math.max(...highs);
    const min = Math.min(...lows);
    const pad = Math.max((max - min) * 0.08, max * 0.002);
    const hi = max + pad;
    const lo = min - pad;
    const x = (i: number) => plot.left + (i / Math.max(visible.length - 1, 1)) * (width - plot.left - plot.right);
    const y = (price: number) => plot.top + ((hi - price) / (hi - lo)) * (height - plot.top - plot.bottom);
    const volumeMax = Math.max(...visible.map((c) => c.volume ?? 0), 1);
    return { valid, visible, visibleCount, safeStart, width, height, plot, hi, lo, x, y, volumeMax };
  }, [candles, start, wide, zoom]);

  if (!chart) return <ChartEmpty message="The selected instrument returned no usable OHLC candles." />;
  const step = (chart.width - chart.plot.left - chart.plot.right) / Math.max(chart.visible.length - 1, 1);
  const candleWidth = Math.max(3, Math.min(12, step * 0.56));
  const times = chart.visible.filter((_, i) => i % Math.max(1, Math.floor(chart.visible.length / (wide ? 9 : 6))) === 0);
  const volumeTop = chart.height - 70;
  const volumeBottom = chart.height - 43;
  const resetZoom = () => {
    setZoom(1);
    setStart(0);
  };
  const adjustZoom = (direction: 'in' | 'out') => {
    const next = direction === 'in' ? Math.min(8, zoom * 1.35) : Math.max(1, zoom / 1.35);
    const nextCount = Math.max(20, Math.min(chart.valid.length, Math.round(chart.valid.length / next)));
    const anchor = chart.safeStart + chart.visibleCount / 2;
    setStart(Math.max(0, Math.min(chart.valid.length - nextCount, Math.round(anchor - nextCount / 2))));
    setZoom(next);
  };
  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 1) dragOrigin.current = { x: event.clientX, start: chart.safeStart };
    if (pointers.current.size === 2) {
      const values = [...pointers.current.values()];
      pinchDistance.current = Math.hypot(values[0].x - values[1].x, values[0].y - values[1].y);
      dragOrigin.current = null;
    }
  };
  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 2 && pinchDistance.current) {
      const values = [...pointers.current.values()];
      const distance = Math.hypot(values[0].x - values[1].x, values[0].y - values[1].y);
      if (Math.abs(distance - pinchDistance.current) > 8) {
        adjustZoom(distance > pinchDistance.current ? 'in' : 'out');
        pinchDistance.current = distance;
      }
      return;
    }
    if (!dragOrigin.current) return;
    const delta = dragOrigin.current.x - event.clientX;
    const candlesPerPixel = chart.visibleCount / Math.max(chart.width - chart.plot.left - chart.plot.right, 1);
    setStart(Math.max(0, Math.min(chart.valid.length - chart.visibleCount, Math.round(dragOrigin.current.start + delta * candlesPerPixel))));
  };
  const clearPointer = (event: ReactPointerEvent<SVGSVGElement>) => {
    pointers.current.delete(event.pointerId);
    if (pointers.current.size < 2) pinchDistance.current = null;
    if (pointers.current.size === 0) dragOrigin.current = null;
  };
  const hoveredCandle = hovered === null ? null : chart.visible[hovered];

  return (
    <div className="relative" data-testid="chart-price">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-wider text-muted-foreground">
          <span className="rounded bg-[hsl(var(--foreground)/.06)] px-2 py-1 text-foreground">{Math.round(zoom * 100)}% view</span>
          <span>Drag to pan · wheel / pinch to zoom</span>
        </div>
        <div className="flex items-center gap-1 rounded-md border border-border bg-card/80 p-0.5 shadow-sm">
          <button type="button" onClick={() => adjustZoom('out')} className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Zoom out" data-testid="button-chart-zoom-out"><ZoomOut className="h-3.5 w-3.5" /></button>
          <button type="button" onClick={resetZoom} className="flex h-7 items-center gap-1 rounded px-2 font-mono text-[9px] font-semibold uppercase text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Reset chart view" data-testid="button-chart-reset"><RotateCcw className="h-3 w-3" /> Reset</button>
          <button type="button" onClick={() => adjustZoom('in')} className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Zoom in" data-testid="button-chart-zoom-in"><ZoomIn className="h-3.5 w-3.5" /></button>
          <button type="button" onClick={onToggleWide} className="ml-1 flex h-7 items-center gap-1 rounded border-l border-border px-2 font-mono text-[9px] font-semibold uppercase text-[hsl(var(--primary))] hover:bg-[hsl(var(--primary)/.08)]" aria-label={wide ? 'Use desk chart layout' : 'Use wide chart layout'} data-testid="button-chart-wide">{wide ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />} {wide ? 'Desk' : 'Wide'}</button>
        </div>
      </div>
      <div className="chart-scroll overflow-x-auto">
        <svg viewBox={`0 0 ${chart.width} ${chart.height}`} className="h-auto min-w-[760px] w-full touch-none select-none" role="img" aria-label={`Interactive candlestick chart for ${chart.valid.length} candles`} onWheel={(event) => { event.preventDefault(); adjustZoom(event.deltaY < 0 ? 'in' : 'out'); }} onDoubleClick={resetZoom} onPointerDown={handlePointerDown} onPointerMove={handlePointerMove} onPointerUp={clearPointer} onPointerCancel={clearPointer} onPointerLeave={() => setHovered(null)}>
          <defs>
            <linearGradient id="chartWash" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="hsl(188 79% 34% / .09)" />
              <stop offset="1" stopColor="hsl(188 79% 34% / 0)" />
            </linearGradient>
          </defs>
          {[0, 1, 2, 3, 4].map((tick) => {
            const price = chart.lo + ((chart.hi - chart.lo) * tick) / 4;
            const y = chart.y(price);
            return <g key={tick}><line x1={chart.plot.left} x2={chart.width - chart.plot.right + 5} y1={y} y2={y} stroke="hsl(216 20% 84% / .8)" strokeDasharray="2 5" /><text x={chart.width - chart.plot.right + 13} y={y + 4} className="fill-[hsl(var(--muted-foreground))] font-mono text-[11px]">{formatPrice(price, currency)}</text></g>;
          })}
          <path d={`M ${chart.plot.left} ${chart.height - chart.plot.bottom} ${chart.visible.map((c, i) => `L ${chart.x(i)} ${chart.y(c.close as number)}`).join(' ')} L ${chart.x(chart.visible.length - 1)} ${chart.height - chart.plot.bottom} Z`} fill="url(#chartWash)" stroke="none" opacity=".8" />
          <line x1={chart.plot.left} x2={chart.width - chart.plot.right + 5} y1={volumeTop - 7} y2={volumeTop - 7} stroke="hsl(216 20% 84% / .7)" />
          <text x={chart.plot.left} y={volumeTop + 8} className="fill-[hsl(var(--muted-foreground))] font-mono text-[9px]">VOLUME</text>
          {levels.map((level) => {
            const y = chart.y(level.price);
            if (y < chart.plot.top || y > chart.height - chart.plot.bottom) return null;
            return <g key={level.label}><line x1={chart.plot.left} x2={chart.width - chart.plot.right + 6} y1={y} y2={y} stroke={level.tone === 'coral' ? 'hsl(4 68% 53% / .85)' : level.tone === 'amber' ? 'hsl(34 89% 56% / .95)' : 'hsl(188 79% 34% / .82)'} strokeDasharray={level.label === 'ENTRY' ? '7 4' : '3 4'} /><rect x={chart.width - chart.plot.right + 7} y={y - 11} width="62" height="20" rx="3" fill={level.tone === 'coral' ? 'hsl(4 68% 53%)' : level.tone === 'amber' ? 'hsl(34 89% 56%)' : 'hsl(188 79% 34%)'} /><text x={chart.width - chart.plot.right + 12} y={y + 3} className="fill-[hsl(var(--primary-foreground))] font-mono text-[9px] font-semibold">{level.label}</text></g>;
          })}
          {chart.visible.map((c, i) => {
            const rising = (c.close as number) >= (c.open as number);
            const x = chart.x(i);
            const openY = chart.y(c.open as number);
            const closeY = chart.y(c.close as number);
            const highY = chart.y(c.high as number);
            const lowY = chart.y(c.low as number);
            const volumeHeight = c.volume ? ((c.volume / chart.volumeMax) * (volumeBottom - volumeTop)) : 0;
            return <g key={`${c.timestamp}-${i}`} onMouseEnter={() => setHovered(i)} className="cursor-crosshair">
              <line x1={x} x2={x} y1={highY} y2={lowY} stroke={rising ? 'hsl(188 79% 34%)' : 'hsl(4 68% 53%)'} strokeWidth="1.3" />
              <rect x={x - candleWidth / 2} y={Math.min(openY, closeY)} width={candleWidth} height={Math.max(1.8, Math.abs(closeY - openY))} fill={rising ? 'hsl(188 79% 34%)' : 'hsl(4 68% 53%)'} opacity={hovered === i ? 1 : .86} />
              {volumeHeight > 0 && <rect x={x - candleWidth / 2} y={volumeBottom - volumeHeight} width={candleWidth} height={volumeHeight} fill={rising ? 'hsl(188 79% 34% / .45)' : 'hsl(4 68% 53% / .45)'} />}
              {hovered === i && <g><line x1={x} x2={x} y1={chart.plot.top} y2={volumeBottom} stroke="hsl(221 33% 16% / .3)" strokeDasharray="2 3" /><line x1={chart.plot.left} x2={chart.width - chart.plot.right + 5} y1={closeY} y2={closeY} stroke="hsl(221 33% 16% / .25)" strokeDasharray="2 3" /><rect x={chart.width - chart.plot.right + 7} y={closeY - 11} width="80" height="20" rx="3" fill="hsl(220 36% 17%)" /><text x={chart.width - chart.plot.right + 12} y={closeY + 3} className="fill-[hsl(42 37% 98%)] font-mono text-[9px]">{formatPrice(c.close, currency)}</text><rect x={Math.min(x + 8, chart.width - 208)} y="7" width="198" height="63" rx="4" fill="hsl(220 36% 17%)" /><text x={Math.min(x + 18, chart.width - 198)} y="24" className="fill-[hsl(42 37% 98%)] font-mono text-[10px]">{new Date(c.timestamp).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</text><text x={Math.min(x + 18, chart.width - 198)} y="41" className="fill-[hsl(188 79% 70%)] font-mono text-[10px]">O {formatPrice(c.open, currency)} · H {formatPrice(c.high, currency)}</text><text x={Math.min(x + 18, chart.width - 198)} y="57" className="fill-[hsl(4 78% 72%)] font-mono text-[10px]">L {formatPrice(c.low, currency)} · C {formatPrice(c.close, currency)}</text></g>}
            </g>;
          })}
          {times.map((c) => <text key={c.timestamp} x={chart.x(chart.visible.indexOf(c))} y={chart.height - 14} textAnchor="middle" className="fill-[hsl(var(--muted-foreground))] font-mono text-[10px]">{new Date(c.timestamp).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}</text>)}
        </svg>
      </div>
      {hovered !== null && chart.visible[hovered] && <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 px-1 font-mono text-[9px] uppercase tracking-wider text-muted-foreground">Focused candle <span className="text-foreground">{new Date(chart.visible[hovered].timestamp).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</span><span>Volume <strong className="text-foreground">{formatCompact(chart.visible[hovered].volume)}</strong></span></div>}
    </div>
  );
}

function Home() {
  const [draftSymbol, setDraftSymbol] = useState('RELIANCE.NS');
  const [activeSymbol, setActiveSymbol] = useState('RELIANCE.NS');
  const [range, setRange] = useState<GetFinanceHistoryRange>('3mo');
  const [interval, setInterval] = useState<GetFinanceHistoryInterval>('1d');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [showLevels, setShowLevels] = useState(true);
  const [wideChart, setWideChart] = useState(true);
  const [mobileRail, setMobileRail] = useState(false);
  const [activeRail, setActiveRail] = useState('Chart');
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  const historyParams = useMemo(() => ({ range, interval }), [range, interval]);
  const quoteQuery = useGetFinanceQuote(activeSymbol, {
    query: {
      queryKey: getGetFinanceQuoteQueryKey(activeSymbol),
      staleTime: QUOTE_REFRESH_MS,
      refetchInterval: autoRefresh ? QUOTE_REFRESH_MS : false,
      refetchIntervalInBackground: true,
      retry: 2,
      retryDelay: (attempt: number) => Math.min(1_000 * 2 ** attempt, 4_000),
    },
  });
  const historyQuery = useGetFinanceHistory(activeSymbol, historyParams, {
    query: {
      queryKey: getGetFinanceHistoryQueryKey(activeSymbol, historyParams),
      staleTime: HISTORY_REFRESH_MS,
      refetchInterval: autoRefresh ? HISTORY_REFRESH_MS : false,
      refetchIntervalInBackground: true,
      retry: 2,
      retryDelay: (attempt: number) => Math.min(1_000 * 2 ** attempt, 4_000),
    },
  });
  const healthQuery = useHealthCheck({
    query: {
      queryKey: getHealthCheckQueryKey(),
      staleTime: HISTORY_REFRESH_MS,
      refetchInterval: autoRefresh ? HISTORY_REFRESH_MS : false,
      refetchIntervalInBackground: true,
      retry: 1,
    },
  });

  const quote = quoteQuery.data;
  const history = historyQuery.data;
  const candles = history?.candles ?? [];
  const levels = useMemo<Level[]>(() => {
    const valid = candles.filter((c: FinanceCandle) => c.high !== null && c.low !== null && c.close !== null);
    if (valid.length < 3) return [];
    const recent = valid.slice(-Math.min(valid.length, 30));
    const latest = recent[recent.length - 1].close as number;
    const resistance = Math.max(...recent.slice(0, -1).map((c: FinanceCandle) => c.high as number));
    const support = Math.min(...recent.slice(0, -1).map((c: FinanceCandle) => c.low as number));
    const risk = Math.max((resistance - support) * .08, latest * .008);
    return [
      { label: 'RESIST', price: resistance, tone: 'teal' },
      { label: 'ENTRY', price: latest, tone: 'amber' },
      { label: 'STOP', price: Math.max(support - risk, 0), tone: 'coral' },
    ];
  }, [candles]);
  const currency = quote?.currency ?? history?.currency ?? 'INR';
  const isQuoteLoading = quoteQuery.isLoading;
  const isHistoryLoading = historyQuery.isLoading;
  const lastCandle = candles[candles.length - 1];
  const changePositive = (quote?.change ?? 0) >= 0;
  const formattedTime = quote?.marketTime ? new Date(quote.marketTime).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : 'Awaiting tape';
  const quoteAgeSeconds = quoteQuery.dataUpdatedAt ? Math.max(0, Math.floor((now - quoteQuery.dataUpdatedAt) / 1_000)) : null;
  const quoteIsStale = quoteAgeSeconds !== null && quoteAgeSeconds > QUOTE_REFRESH_MS / 1_000 * 2;
  const historyHasData = history !== undefined && candles.length > 0;
  const dataStatus = quoteQuery.isError || historyQuery.isError ? 'Degraded' : quoteIsStale ? 'Stale' : quoteQuery.isFetching || historyQuery.isFetching ? 'Updating' : 'Fresh';

  const submitSymbol = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const normalized = draftSymbol.trim().toUpperCase();
    if (normalized) setActiveSymbol(normalized);
  };
  const chooseInstrument = (symbol: string) => {
    setDraftSymbol(symbol);
    setActiveSymbol(symbol);
  };
  const refreshAll = () => {
    void quoteQuery.refetch();
    void historyQuery.refetch();
    void healthQuery.refetch();
  };
  const exportSnapshot = () => {
    const snapshot = [`Price Action Terminal — ${activeSymbol}`, `Captured ${new Date().toISOString()}`, `Last ${formatPrice(quote?.price, currency)}`, `Change ${quote?.changePercent?.toFixed(2) ?? '—'}%`, `Range ${range} / ${interval}`, ...levels.map((level) => `${level.label}: ${formatPrice(level.price, currency)}`)].join('\n');
    const blob = new Blob([snapshot], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${activeSymbol.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-snapshot.txt`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="noise terminal-shell min-h-[100dvh] text-foreground">
      <div className="flex min-h-[100dvh]">
        <aside className={`${mobileRail ? 'translate-x-0' : '-translate-x-full md:translate-x-0'} fixed inset-y-0 left-0 z-40 flex w-[76px] flex-col items-center border-r border-[hsl(var(--sidebar-border))] bg-[hsl(var(--sidebar))] py-4 text-[hsl(var(--sidebar-foreground))] transition-transform md:static`} data-testid="sidebar-terminal">
          <div className="mb-8 flex h-10 w-10 items-center justify-center rounded-xl border border-[hsl(var(--sidebar-primary)/.55)] bg-[hsl(var(--sidebar-primary)/.14)] text-[hsl(var(--sidebar-primary))]" data-testid="brand-mark">
            <Crosshair className="h-5 w-5" />
          </div>
          <nav className="flex flex-1 flex-col items-center gap-2" aria-label="Terminal sections">
            {[
              { label: 'Chart', icon: LayoutDashboard },
              { label: 'Setups', icon: Target },
              { label: 'Watchlist', icon: Star },
              { label: 'Alerts', icon: Bell },
            ].map(({ label, icon: Icon }) => (
              <button type="button" key={label} onClick={() => { setActiveRail(label); setMobileRail(false); }} className={`group relative flex h-11 w-11 items-center justify-center rounded-lg transition-colors ${activeRail === label ? 'bg-[hsl(var(--sidebar-accent))] text-[hsl(var(--sidebar-primary))]' : 'text-[hsl(var(--sidebar-foreground))] hover:bg-[hsl(var(--sidebar-accent))] hover:text-[hsl(var(--sidebar-accent-foreground))]'}`} aria-label={label} data-testid={`button-nav-${label.toLowerCase()}`}>
                <Icon className="h-[18px] w-[18px]" />
                <span className="pointer-events-none absolute left-14 z-20 hidden whitespace-nowrap rounded bg-[hsl(var(--sidebar))] px-2 py-1 text-[11px] text-[hsl(var(--sidebar-accent-foreground))] shadow-lg group-hover:block">{label}</span>
              </button>
            ))}
          </nav>
          <button type="button" onClick={() => setActiveRail('Settings')} className={`flex h-11 w-11 items-center justify-center rounded-lg transition-colors ${activeRail === 'Settings' ? 'bg-[hsl(var(--sidebar-accent))] text-[hsl(var(--sidebar-primary))]' : 'hover:bg-[hsl(var(--sidebar-accent))]'}`} aria-label="Settings" data-testid="button-nav-settings"><Settings2 className="h-[18px] w-[18px]" /></button>
          <div className="mt-4 h-2 w-2 rounded-full bg-[hsl(var(--sidebar-primary))] shadow-[0_0_0_4px_hsl(var(--sidebar-primary)/.13)]" title="Connected" data-testid="status-sidebar-connected" />
        </aside>

        <main className="min-w-0 flex-1">
          <header className="sticky top-0 z-30 border-b border-[hsl(var(--border)/.8)] bg-[hsl(var(--background)/.92)] backdrop-blur-md">
            <div className="flex min-h-[68px] items-center gap-3 px-4 py-3 md:px-7">
              <button type="button" onClick={() => setMobileRail(!mobileRail)} className="flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-card md:hidden" aria-label="Toggle navigation" data-testid="button-toggle-navigation">{mobileRail ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}</button>
              <div className="hidden items-center gap-2 md:flex">
                <span className="font-display text-sm font-bold tracking-tight text-foreground">NORTHSTAR</span>
                <span className="font-mono text-[10px] uppercase tracking-[.2em] text-muted-foreground">price action desk</span>
              </div>
              <form onSubmit={submitSymbol} className="ml-auto flex h-10 w-full max-w-[370px] items-center rounded-lg border border-border bg-card shadow-sm focus-within:border-[hsl(var(--primary)/.8)] focus-within:ring-2 focus-within:ring-[hsl(var(--ring)/.12)]">
                <Search className="ml-3 h-4 w-4 shrink-0 text-muted-foreground" />
                <input value={draftSymbol} onChange={(event) => setDraftSymbol(event.target.value)} className="h-full min-w-0 flex-1 bg-transparent px-2 font-mono text-xs font-medium uppercase tracking-wide outline-none placeholder:text-muted-foreground" placeholder="Search symbol" aria-label="Instrument symbol" data-testid="input-symbol" />
                <button type="submit" className="mr-1 flex h-8 items-center gap-1 rounded-md bg-[hsl(var(--primary))] px-2.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-[hsl(var(--primary-foreground))] transition-opacity hover:opacity-85" data-testid="button-search-symbol">Load <ChevronDown className="h-3 w-3 -rotate-90" /></button>
              </form>
              <button type="button" onClick={() => setAutoRefresh(!autoRefresh)} className={`hidden h-9 items-center gap-2 rounded-lg border px-3 font-mono text-[10px] font-semibold uppercase tracking-wider transition-colors sm:flex ${autoRefresh ? 'border-[hsl(var(--primary)/.35)] bg-[hsl(var(--primary)/.08)] text-[hsl(var(--primary))]' : 'border-border text-muted-foreground hover:bg-muted'}`} data-testid="button-toggle-auto-refresh"><Wifi className="h-3.5 w-3.5" /> {autoRefresh ? 'Live' : 'Paused'}</button>
              <button type="button" onClick={refreshAll} className="flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground transition-colors hover:border-[hsl(var(--primary)/.4)] hover:text-[hsl(var(--primary))]" aria-label="Refresh market data" data-testid="button-refresh-data"><RefreshCw className="h-4 w-4" /></button>
            </div>
          </header>

          <div className="mx-auto max-w-[1600px] px-4 pb-8 pt-5 md:px-7">
            <section className="animate-rise mb-5 flex flex-col justify-between gap-4 lg:flex-row lg:items-end" data-testid="section-instrument-summary">
              <div>
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <span className="rounded bg-[hsl(var(--primary))] px-2 py-1 font-mono text-[10px] font-semibold uppercase tracking-widest text-[hsl(var(--primary-foreground))]" data-testid="text-exchange">{quote?.exchange ?? history?.exchange ?? 'MARKET'}</span>
                  <span className="font-mono text-[10px] uppercase tracking-[.18em] text-muted-foreground">{quote?.quoteType ?? 'EQUITY'} · {currency}</span>
                   {healthQuery.data?.status && <span className="ml-1 inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-[hsl(var(--chart-5))]" data-testid="status-api-health"><span className="h-1.5 w-1.5 rounded-full bg-[hsl(var(--chart-5))]" /> Data link {healthQuery.data.status}</span>}
                   <span className={`ml-1 inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider ${dataStatus === 'Degraded' || dataStatus === 'Stale' ? 'text-[hsl(var(--destructive))]' : dataStatus === 'Updating' ? 'text-[hsl(var(--accent-foreground))]' : 'text-[hsl(var(--chart-5))]'}`} data-testid="status-market-data"><span className={`h-1.5 w-1.5 rounded-full ${dataStatus === 'Degraded' || dataStatus === 'Stale' ? 'bg-[hsl(var(--destructive))]' : dataStatus === 'Updating' ? 'animate-pulse bg-[hsl(var(--accent))]' : 'bg-[hsl(var(--chart-5))]'}`} /> {dataStatus}</span>
                </div>
                <div className="flex items-baseline gap-3">
                  <h1 className="font-display text-3xl font-bold tracking-[-.04em] md:text-4xl" data-testid="text-active-symbol">{activeSymbol}</h1>
                  <button type="button" onClick={() => chooseInstrument(activeSymbol)} className="text-muted-foreground transition-colors hover:text-[hsl(var(--accent))]" aria-label={`Favorite ${activeSymbol}`} data-testid="button-favorite-symbol"><Star className="h-4 w-4" /></button>
                </div>
                <div className="mt-1 flex items-center gap-3">
                  {isQuoteLoading ? <div className="h-8 w-32 animate-pulse rounded bg-muted" data-testid="loading-quote-price" /> : <span className="font-mono text-2xl font-semibold tracking-tight" data-testid="text-current-price">{formatPrice(quote?.price, currency)}</span>}
                  {!isQuoteLoading && <span className={`inline-flex items-center gap-1 font-mono text-sm font-medium ${changePositive ? 'text-[hsl(var(--primary))]' : 'text-[hsl(var(--destructive))]'}`} data-testid="text-quote-change">{changePositive ? <ArrowUpRight className="h-4 w-4" /> : <ArrowDownRight className="h-4 w-4" />}{quote?.change !== null && quote?.change !== undefined ? `${quote.change >= 0 ? '+' : ''}${quote.change.toFixed(2)} (${quote.changePercent?.toFixed(2) ?? '—'}%)` : '—'}</span>}
                   <span className="font-mono text-[10px] text-muted-foreground" data-testid="text-quote-freshness">as of {formattedTime}{quoteAgeSeconds !== null ? ` · updated ${quoteAgeSeconds}s ago` : ''}</span>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {INSTRUMENTS.map((symbol) => <button type="button" key={symbol} onClick={() => chooseInstrument(symbol)} className={`rounded-md border px-2.5 py-2 font-mono text-[10px] font-medium transition-colors ${symbol === activeSymbol ? 'border-[hsl(var(--primary)/.5)] bg-[hsl(var(--primary)/.1)] text-[hsl(var(--primary))]' : 'border-border bg-card text-muted-foreground hover:border-[hsl(var(--primary)/.35)] hover:text-foreground'}`} data-testid={`button-instrument-${symbol.replace(/[^a-z0-9]/gi, '-').toLowerCase()}`}>{symbol}</button>)}
              </div>
            </section>

            <section className="animate-rise delay-1 mb-5 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-4 lg:grid-cols-8" data-testid="section-quote-metrics">
              {[
                ['Open', formatPrice(quote?.open, currency)],
                ['Prev close', formatPrice(quote?.previousClose, currency)],
                ['Day high', formatPrice(quote?.dayHigh, currency)],
                ['Day low', formatPrice(quote?.dayLow, currency)],
                ['Volume', formatCompact(quote?.volume)],
                ['Range', quote?.dayHigh && quote?.dayLow ? formatPrice(quote.dayHigh - quote.dayLow, currency) : '—'],
                ['Chart', history ? `${history.interval} / ${history.range}` : '—'],
                ['Session', quote?.marketTime ? 'Open data' : 'Standby'],
              ].map(([label, value]) => <div key={label} className="bg-card px-3.5 py-3" data-testid={`metric-${label.toLowerCase().replace(/\s+/g, '-')}`}><p className="font-mono text-[9px] uppercase tracking-[.14em] text-muted-foreground">{label}</p><p className="mt-1 truncate font-mono text-xs font-semibold text-foreground">{value}</p></div>)}
            </section>

            <section className="animate-rise delay-2 mb-5 flex flex-col gap-3 rounded-lg border border-border bg-card px-3 py-3 shadow-[0_8px_30px_hsl(221_33%_16%/.04)] sm:flex-row sm:items-center sm:justify-between" data-testid="section-chart-controls">
              <div className="flex items-center gap-2">
                <span className="mr-1 font-mono text-[10px] font-semibold uppercase tracking-[.18em] text-muted-foreground">Range</span>
                <div className="flex flex-wrap gap-1">{RANGES.map((item) => <button type="button" key={item.value} onClick={() => setRange(item.value)} className={`rounded px-2.5 py-1.5 font-mono text-[10px] font-semibold transition-colors ${range === item.value ? 'bg-[hsl(var(--foreground))] text-[hsl(var(--background))]' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`} data-testid={`button-range-${item.value}`}>{item.label}</button>)}</div>
              </div>
              <div className="flex items-center gap-2">
                <span className="mr-1 font-mono text-[10px] font-semibold uppercase tracking-[.18em] text-muted-foreground">Candle</span>
                <div className="flex gap-1">{INTERVALS.map((item) => <button type="button" key={item.value} onClick={() => setInterval(item.value)} className={`rounded px-2.5 py-1.5 font-mono text-[10px] font-semibold transition-colors ${interval === item.value ? 'bg-[hsl(var(--primary)/.12)] text-[hsl(var(--primary))]' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`} data-testid={`button-interval-${item.value}`}>{item.label}</button>)}</div>
                <span className="mx-1 h-5 w-px bg-border" />
                <button type="button" onClick={() => setShowLevels(!showLevels)} className={`flex items-center gap-1.5 rounded px-2 py-1.5 font-mono text-[10px] font-semibold transition-colors ${showLevels ? 'bg-[hsl(var(--accent)/.16)] text-[hsl(34 69% 34%)]' : 'text-muted-foreground hover:bg-muted'}`} data-testid="button-toggle-levels"><Layers3 className="h-3.5 w-3.5" /> Levels</button>
              </div>
            </section>

             <div className={`grid gap-5 ${wideChart ? 'xl:grid-cols-1' : 'xl:grid-cols-[minmax(0,1fr)_320px]'}`}>
              <section className="animate-rise delay-2 min-w-0 rounded-lg border border-border bg-card shadow-[0_8px_30px_hsl(221_33%_16%/.04)]" data-testid="card-price-chart">
                <div className="flex items-center justify-between border-b border-border px-4 py-3">
                  <div className="flex items-center gap-2"><BarChart3 className="h-4 w-4 text-[hsl(var(--primary))]" /><h2 className="font-display text-sm font-semibold">Price structure</h2><span className="font-mono text-[10px] text-muted-foreground">{candles.length ? `${candles.length} candles` : 'OHLC'}</span></div>
                  <div className="flex items-center gap-3 font-mono text-[9px] uppercase tracking-wider text-muted-foreground"><span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-[hsl(var(--primary))]" /> Up</span><span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-[hsl(var(--destructive))]" /> Down</span></div>
                </div>
                  <div className="terminal-grid p-3 md:p-5">{isHistoryLoading ? <ChartSkeleton /> : historyQuery.isError && !historyHasData ? <div className="flex h-[420px] flex-col items-center justify-center text-center" data-testid="error-history"><CircleAlert className="mb-3 h-8 w-8 text-[hsl(var(--destructive))]" /><p className="font-display text-sm font-semibold">History unavailable</p><p className="mt-1 max-w-xs text-xs text-muted-foreground">The data provider did not return candles for {activeSymbol}.</p><button type="button" onClick={() => void historyQuery.refetch()} className="mt-4 rounded-md border border-border bg-card px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-wider hover:bg-muted" data-testid="button-retry-history">Retry history</button></div> : candles.length === 0 ? <ChartEmpty message="Choose another range or instrument to build the price map." /> : <PriceChart candles={candles} levels={showLevels ? levels : []} currency={currency} wide={wideChart} onToggleWide={() => setWideChart((current) => !current)} />}</div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3">
                   <div className="flex items-center gap-2 font-mono text-[10px] text-muted-foreground"><Activity className="h-3.5 w-3.5 text-[hsl(var(--chart-5))]" /><span data-testid="text-last-candle">{lastCandle?.timestamp ? `Last candle ${new Date(lastCandle.timestamp).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}` : 'Waiting for candle close'}{historyQuery.isFetching ? ' · syncing' : ''}</span></div>
                   <div className="flex items-center gap-3 font-mono text-[10px] text-muted-foreground"><span>Auto levels {showLevels ? 'on' : 'off'}</span><span className="h-1 w-1 rounded-full bg-[hsl(var(--accent))]" /><span>{autoRefresh ? `Quote ${QUOTE_REFRESH_MS / 1_000}s · chart ${HISTORY_REFRESH_MS / 1_000}s` : 'Manual refresh'}</span></div>
                </div>
              </section>

               <aside className={`animate-rise delay-3 space-y-5 ${wideChart ? 'xl:grid xl:grid-cols-2 xl:gap-5 xl:space-y-0' : ''}`}>
                <section className="rounded-lg border border-[hsl(var(--primary)/.32)] bg-[hsl(var(--sidebar))] p-4 text-[hsl(var(--sidebar-accent-foreground))] shadow-[0_12px_35px_hsl(220_36%_17%/.14)]" data-testid="card-trade-plan">
                  <div className="mb-5 flex items-start justify-between"><div><div className="mb-2 flex items-center gap-2"><Target className="h-4 w-4 text-[hsl(var(--accent))]" /><span className="font-mono text-[10px] font-semibold uppercase tracking-[.18em] text-[hsl(var(--sidebar-primary))]">Trade map</span></div><h2 className="font-display text-xl font-bold tracking-tight">Long on reclaim</h2></div><span className="rounded border border-[hsl(var(--sidebar-primary)/.4)] px-2 py-1 font-mono text-[9px] uppercase tracking-widest text-[hsl(var(--sidebar-primary))]" data-testid="status-setup">Watching</span></div>
                  <div className="space-y-3">{levels.length ? levels.map((level) => <div className="flex items-center justify-between border-b border-[hsl(var(--sidebar-border))] pb-3 last:border-0 last:pb-0" key={level.label} data-testid={`level-${level.label.toLowerCase()}`}><div><p className="font-mono text-[9px] uppercase tracking-[.16em] text-[hsl(var(--sidebar-foreground))]">{level.label}</p><p className={`mt-1 font-mono text-base font-semibold ${level.tone === 'coral' ? 'text-[hsl(4 78% 67%)]' : level.tone === 'amber' ? 'text-[hsl(var(--accent))]' : 'text-[hsl(var(--sidebar-primary))]'}`}>{formatPrice(level.price, currency)}</p></div><span className="font-mono text-[9px] text-[hsl(var(--sidebar-foreground))]">{level.label === 'STOP' ? 'invalidates' : level.label === 'ENTRY' ? 'trigger' : 'objective'}</span></div>) : <div className="rounded border border-dashed border-[hsl(var(--sidebar-border))] p-3 text-xs text-[hsl(var(--sidebar-foreground))]">Levels appear when candle history is available.</div>}</div>
                  <div className="mt-5 grid grid-cols-2 gap-2 border-t border-[hsl(var(--sidebar-border))] pt-4"><div><p className="font-mono text-[9px] uppercase tracking-widest text-[hsl(var(--sidebar-foreground))]">Risk / unit</p><p className="mt-1 font-mono text-sm font-semibold">{levels.length ? formatPrice(levels[1].price - levels[2].price, currency) : '—'}</p></div><div><p className="font-mono text-[9px] uppercase tracking-widest text-[hsl(var(--sidebar-foreground))]">R multiple</p><p className="mt-1 font-mono text-sm font-semibold text-[hsl(var(--accent))]">{levels.length ? `${((levels[0].price - levels[1].price) / Math.max(levels[1].price - levels[2].price, .01)).toFixed(1)}R` : '—'}</p></div></div>
                </section>

                <section className="rounded-lg border border-border bg-card p-4 shadow-[0_8px_30px_hsl(221_33%_16%/.04)]" data-testid="card-levels">
                  <div className="mb-4 flex items-center justify-between"><div className="flex items-center gap-2"><Gauge className="h-4 w-4 text-[hsl(var(--accent))]" /><h2 className="font-display text-sm font-semibold">Market read</h2></div><SlidersHorizontal className="h-4 w-4 text-muted-foreground" /></div>
                  <div className="space-y-3">
                    <div className="flex items-center justify-between"><span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Bias</span><span className={`rounded px-2 py-1 font-mono text-[10px] font-semibold uppercase ${changePositive ? 'bg-[hsl(var(--primary)/.11)] text-[hsl(var(--primary))]' : 'bg-[hsl(var(--destructive)/.1)] text-[hsl(var(--destructive))]'}`} data-testid="text-market-bias">{changePositive ? 'Constructive' : 'Under pressure'}</span></div>
                    <div className="flex items-center justify-between"><span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Session range</span><span className="font-mono text-xs font-semibold" data-testid="text-session-range">{quote?.dayHigh && quote?.dayLow ? `${((quote.dayHigh - quote.dayLow) / quote.dayLow * 100).toFixed(2)}%` : '—'}</span></div>
                     <div className="flex items-center justify-between"><span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Data freshness</span><span className={`flex items-center gap-1.5 font-mono text-[10px] ${dataStatus === 'Degraded' || dataStatus === 'Stale' ? 'text-[hsl(var(--destructive))]' : 'text-[hsl(var(--chart-5))]'}`} data-testid="status-data-freshness"><span className={`h-1.5 w-1.5 rounded-full ${dataStatus === 'Updating' ? 'animate-pulse bg-[hsl(var(--accent))]' : dataStatus === 'Degraded' || dataStatus === 'Stale' ? 'bg-[hsl(var(--destructive))]' : 'bg-[hsl(var(--chart-5))]'}`} /> {dataStatus}{autoRefresh ? ` · ${QUOTE_REFRESH_MS / 1_000}s quote cycle` : ' · manual'}</span></div>
                  </div>
                </section>
              </aside>
            </div>

            <section className="animate-rise delay-3 mt-5 grid gap-5 lg:grid-cols-[1.25fr_.75fr]" data-testid="section-session-notes">
              <div className="rounded-lg border border-border bg-card p-4 shadow-[0_8px_30px_hsl(221_33%_16%/.04)]">
                <div className="mb-4 flex items-center justify-between"><div><p className="font-mono text-[10px] uppercase tracking-[.18em] text-muted-foreground">Instrument lens</p><h2 className="mt-1 font-display text-lg font-bold tracking-tight">Levels before narratives.</h2></div><ShieldCheck className="h-5 w-5 text-[hsl(var(--primary))]" /></div>
                <div className="grid gap-3 sm:grid-cols-3"><div className="rounded-md bg-[hsl(var(--muted)/.55)] p-3"><p className="font-mono text-[9px] uppercase tracking-wider text-muted-foreground">Resistance</p><p className="mt-2 font-mono text-sm font-semibold text-[hsl(var(--primary))]" data-testid="text-resistance-summary">{levels[0] ? formatPrice(levels[0].price, currency) : '—'}</p><p className="mt-1 text-xs text-muted-foreground">Recent swing high</p></div><div className="rounded-md bg-[hsl(var(--muted)/.55)] p-3"><p className="font-mono text-[9px] uppercase tracking-wider text-muted-foreground">Reference close</p><p className="mt-2 font-mono text-sm font-semibold text-[hsl(var(--accent-foreground))]" data-testid="text-reference-close">{formatPrice(lastCandle?.close ?? quote?.price, currency)}</p><p className="mt-1 text-xs text-muted-foreground">Last confirmed print</p></div><div className="rounded-md bg-[hsl(var(--muted)/.55)] p-3"><p className="font-mono text-[9px] uppercase tracking-wider text-muted-foreground">Support</p><p className="mt-2 font-mono text-sm font-semibold text-[hsl(var(--destructive))]" data-testid="text-support-summary">{levels[2] ? formatPrice(levels[2].price, currency) : '—'}</p><p className="mt-1 text-xs text-muted-foreground">Risk boundary</p></div></div>
              </div>
              <div className="rounded-lg border border-border bg-card p-4 shadow-[0_8px_30px_hsl(221_33%_16%/.04)]"><div className="mb-4 flex items-center justify-between"><div><p className="font-mono text-[10px] uppercase tracking-[.18em] text-muted-foreground">Desk tools</p><h2 className="mt-1 font-display text-lg font-bold tracking-tight">Keep the signal.</h2></div><button type="button" onClick={exportSnapshot} className="flex h-8 items-center gap-1.5 rounded-md border border-border px-2.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" data-testid="button-export-snapshot"><Download className="h-3.5 w-3.5" /> Export</button></div><div className="flex items-center justify-between rounded-md border border-dashed border-border px-3 py-3"><div className="flex items-center gap-2"><TrendingUp className="h-4 w-4 text-[hsl(var(--primary))]" /><span className="font-mono text-[11px] text-muted-foreground">No execution connected</span></div><span className="font-mono text-[9px] uppercase tracking-wider text-muted-foreground">Analysis only</span></div><p className="mt-3 text-xs leading-relaxed text-muted-foreground">Read the auction. Mark the invalidation. Let the next candle earn the trade.</p></div>
            </section>
          </div>
        </main>
      </div>
    </div>
  );
}

function Router() {
  return (
    // Keep a shared shell (sidebar, navbar) outside the boundary so it
    // survives a page crash.
    <RoutedErrorBoundary>
      <Switch>
        <Route path="/" component={Home} />
        <Route component={NotFound} />
      </Switch>
    </RoutedErrorBoundary>
  );
}

function RoutedErrorBoundary({ children }: { children: ReactNode }) {
  return <ErrorBoundary>{children}</ErrorBoundary>;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
          <Router />
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
