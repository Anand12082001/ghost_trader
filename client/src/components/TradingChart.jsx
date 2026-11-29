import { useEffect, useRef, useState } from 'react';
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LastPriceAnimationMode,
  createChart,
} from 'lightweight-charts';
import { Maximize2 } from 'lucide-react';
import { formatDateTime, formatINR, formatNumber } from '../utils/formatters.js';

function formatIstAxisTick(timeValue, isDaily) {
  const sec = typeof timeValue === 'number' ? timeValue : 0;
  if (!sec) return '';
  const date = new Date(sec * 1000);
  if (isDaily) {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
    }).format(date);
  }
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

function formatIstFull(timeValue) {
  const sec = typeof timeValue === 'number' ? timeValue : 0;
  if (!sec) return '';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(sec * 1000));
}

export default function TradingChart({
  candles = [],
  chartType = 'candles',
  datasetKey = '',
  intervalInMinutes = 15,
}) {
  const containerRef = useRef(null);
  const chartRef = useRef(null);
  const mainSeriesRef = useRef(null);
  const volSeriesRef = useRef(null);
  const loadedKeyRef = useRef('');
  const lastBarTimeRef = useRef(0);
  const candlesRef = useRef(candles);
  candlesRef.current = candles;

  const [hoveredBar, setHoveredBar] = useState(null);

  const isDaily = Number(intervalInMinutes) >= 1440;

  // Create chart instance whenever chartType or container mounts
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = createChart(el, {
      width: el.clientWidth || 720,
      height: 330,
      layout: {
        background: { type: ColorType.Solid, color: '#050a1c' },
        textColor: '#94a3b8',
        fontFamily: '"Plus Jakarta Sans", Inter, ui-sans-serif, system-ui, sans-serif',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: 'rgba(59, 130, 246, 0.1)' },
        horzLines: { color: 'rgba(59, 130, 246, 0.1)' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: '#64748b', width: 1, style: 2 },
        horzLine: { color: '#64748b', width: 1, style: 2 },
      },
      rightPriceScale: {
        borderColor: '#1e293b',
        scaleMargins: { top: 0.08, bottom: 0.22 },
      },
      timeScale: {
        borderColor: '#1e293b',
        timeVisible: !isDaily,
        secondsVisible: false,
        rightOffset: 6,
        tickMarkFormatter: (t) => formatIstAxisTick(t, isDaily),
      },
      localization: {
        timeFormatter: (t) => formatIstFull(t),
        priceFormatter: (p) => `₹${Number(p).toFixed(2)}`,
      },
    });

    const mainSeries =
      chartType === 'line'
        ? chart.addSeries(AreaSeries, {
            lineColor: '#10b981',
            topColor: 'rgba(16, 185, 129, 0.28)',
            bottomColor: 'rgba(16, 185, 129, 0.02)',
            lineWidth: 2,
            lastPriceAnimation: LastPriceAnimationMode.OnDataUpdate,
          })
        : chart.addSeries(CandlestickSeries, {
            upColor: '#10b981',
            downColor: '#f43f5e',
            borderVisible: false,
            wickUpColor: '#10b981',
            wickDownColor: '#f43f5e',
          });

    const volSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    volSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
    });

    chart.subscribeCrosshairMove((param) => {
      if (!param || !param.time) {
        setHoveredBar(null);
        return;
      }
      const bar = candlesRef.current.find((c) => Number(c[0]) === Number(param.time));
      if (bar) {
        setHoveredBar(bar);
      }
    });

    chartRef.current = chart;
    mainSeriesRef.current = mainSeries;
    volSeriesRef.current = volSeries;
    loadedKeyRef.current = '';
    lastBarTimeRef.current = 0;

    const ro = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect?.width;
      if (width && chartRef.current) {
        chartRef.current.applyOptions({
          width: Math.floor(width),
          height: width < 520 ? 250 : 330,
        });
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      mainSeriesRef.current = null;
      volSeriesRef.current = null;
      loadedKeyRef.current = '';
      lastBarTimeRef.current = 0;
    };
  }, [chartType, isDaily]);

  // Populate full dataset on symbol/timeframe change, or smoothly update rightmost candle on live tick
  useEffect(() => {
    const mainSeries = mainSeriesRef.current;
    const volSeries = volSeriesRef.current;
    const chart = chartRef.current;
    if (!mainSeries || !volSeries || !chart || !candles || candles.length === 0) return;

    const fullKey = `${datasetKey}:${chartType}`;
    const lastRow = candles[candles.length - 1];
    const lastTime = Number(lastRow[0]);

    // Full initial load when symbol/timeframe/chartType changed or data shrunk
    if (loadedKeyRef.current !== fullKey || lastTime < lastBarTimeRef.current) {
      const priceData = candles.map((c) =>
        chartType === 'line'
          ? { time: Number(c[0]), value: Number(c[4]) }
          : {
              time: Number(c[0]),
              open: Number(c[1]),
              high: Number(c[2]),
              low: Number(c[3]),
              close: Number(c[4]),
            }
      );

      const volData = candles.map((c) => ({
        time: Number(c[0]),
        value: Number(c[5] ?? 0),
        color: Number(c[4]) >= Number(c[1]) ? 'rgba(16, 185, 129, 0.35)' : 'rgba(244, 63, 94, 0.35)',
      }));

      mainSeries.setData(priceData);
      volSeries.setData(volData);
      chart.timeScale().fitContent();
      loadedKeyRef.current = fullKey;
      lastBarTimeRef.current = lastTime;
      return;
    }

    // Incremental real-time update without resetting zoom/scroll
    const safeTime = Math.max(lastBarTimeRef.current, lastTime);
    const prevRow = candles.length > 1 ? candles[candles.length - 2] : null;
    if (prevRow && Number(prevRow[0]) >= lastBarTimeRef.current) {
      // Update previous bar if a new bar rolled over cleanly
      mainSeries.update(
        chartType === 'line'
          ? { time: Number(prevRow[0]), value: Number(prevRow[4]) }
          : {
              time: Number(prevRow[0]),
              open: Number(prevRow[1]),
              high: Number(prevRow[2]),
              low: Number(prevRow[3]),
              close: Number(prevRow[4]),
            }
      );
    }

    mainSeries.update(
      chartType === 'line'
        ? { time: safeTime, value: Number(lastRow[4]) }
        : {
            time: safeTime,
            open: Number(lastRow[1]),
            high: Number(lastRow[2]),
            low: Number(lastRow[3]),
            close: Number(lastRow[4]),
          }
    );

    volSeries.update({
      time: safeTime,
      value: Number(lastRow[5] ?? 0),
      color:
        Number(lastRow[4]) >= Number(lastRow[1])
          ? 'rgba(16, 185, 129, 0.35)'
          : 'rgba(244, 63, 94, 0.35)',
    });

    lastBarTimeRef.current = safeTime;
  }, [candles, datasetKey, chartType]);

  const activeBar = hoveredBar || (candles.length ? candles[candles.length - 1] : null);
  const aOpen = activeBar ? Number(activeBar[1]) : null;
  const aHigh = activeBar ? Number(activeBar[2]) : null;
  const aLow = activeBar ? Number(activeBar[3]) : null;
  const aClose = activeBar ? Number(activeBar[4]) : null;
  const aVol = activeBar ? Number(activeBar[5] ?? 0) : null;

  return (
    <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/90 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-900/90 px-3 py-1.5 text-[11px] tabular-nums">
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-medium text-slate-300">
            {activeBar ? formatDateTime(activeBar[0]) : '—'}
          </span>
          {activeBar && (
            <>
              <span>
                <span className="text-slate-500">O </span>
                <span className="text-slate-200">{formatINR(aOpen)}</span>
              </span>
              <span>
                <span className="text-slate-500">H </span>
                <span className="text-emerald-300">{formatINR(aHigh)}</span>
              </span>
              <span>
                <span className="text-slate-500">L </span>
                <span className="text-rose-300">{formatINR(aLow)}</span>
              </span>
              <span>
                <span className="text-slate-500">C </span>
                <span
                  className={
                    aClose >= aOpen ? 'font-semibold text-emerald-400' : 'font-semibold text-rose-400'
                  }
                >
                  {formatINR(aClose)}
                </span>
              </span>
              <span>
                <span className="text-slate-500">Vol </span>
                <span className="text-slate-300">{formatNumber(aVol)}</span>
              </span>
            </>
          )}
        </div>

        <button
          type="button"
          onClick={() => chartRef.current?.timeScale().fitContent()}
          className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-300 hover:bg-slate-700"
          title="Reset chart zoom & fit all bars"
        >
          <Maximize2 className="h-3 w-3" />
          Fit Chart
        </button>
      </div>

      {(!candles || candles.length === 0) ? (
        <div className="flex h-[250px] items-center justify-center text-xs text-slate-500 sm:h-[330px]">
          No chart bars available for this symbol and timeframe.
        </div>
      ) : (
        <div ref={containerRef} className="h-[250px] w-full sm:h-[330px]" />
      )}
    </div>
  );
}

