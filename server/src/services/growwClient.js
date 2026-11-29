import { config } from '../config/env.js';
import { generateApprovalChecksum, generateTotp } from '../utils/totp.js';

export class GrowwApiError extends Error {
  constructor(message, { statusCode = 500, code = 'GROWW_API_ERROR', raw = null } = {}) {
    super(message);
    this.name = 'GrowwApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.raw = raw;
  }
}

export function parseOhlcValue(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') {
    return {
      open: Number(raw.open ?? 0),
      high: Number(raw.high ?? 0),
      low: Number(raw.low ?? 0),
      close: Number(raw.close ?? 0),
    };
  }
  if (typeof raw === 'string') {
    try {
      const jsonNormalized = raw.replace(/([{,]\s*)([a-zA-Z_][a-zA-Z0-9_]*)\s*:/g, '$1"$2":');
      const parsed = JSON.parse(jsonNormalized);
      return {
        open: Number(parsed.open ?? 0),
        high: Number(parsed.high ?? 0),
        low: Number(parsed.low ?? 0),
        close: Number(parsed.close ?? 0),
      };
    } catch {
      return null;
    }
  }
  return null;
}

export function normalizeHoldings(payload) {
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.holdings)
      ? payload.holdings
      : [];

  return list.map((item) => {
    const quantity = Number(item.quantity ?? 0);
    const averagePrice = Number(item.average_price ?? 0);
    return {
      ...item,
      quantity,
      average_price: averagePrice,
      invested_value: Number((quantity * averagePrice).toFixed(2)),
    };
  });
}

export function normalizePositions(payload, fallbackSegment = null) {
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.positions)
      ? payload.positions
      : [];

  return list.map((item) => {
    const creditQty = Number(item.credit_quantity ?? 0);
    const debitQty = Number(item.debit_quantity ?? 0);
    const netQty =
      item.net_quantity !== undefined && item.net_quantity !== null
        ? Number(item.net_quantity)
        : creditQty - debitQty;

    return {
      ...item,
      segment: item.segment || fallbackSegment || 'CASH',
      credit_quantity: creditQty,
      debit_quantity: debitQty,
      net_quantity: netQty,
      realised_pnl: Number(item.realised_pnl ?? 0),
      unrealised_pnl: Number(item.unrealised_pnl ?? 0),
    };
  });
}

export function normalizeOrders(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.orders)) return payload.orders;
  if (Array.isArray(payload?.order_list)) return payload.order_list;
  return [];
}

export function extractAccessTokenPayload(data) {
  const source = data?.payload || data?.response || data || {};
  const token = source.token || source.access_token || null;
  if (!token) return null;
  return {
    token,
    tokenRefId: source.tokenRefId || source.token_ref_id || null,
    sessionName: source.sessionName || source.session_name || null,
    expiry: source.expiry || null,
    isActive: source.isActive ?? true,
  };
}

export async function requestGroww(
  endpointPath,
  { method = 'GET', accessToken = null, query = null, body = null, timeoutMs = 10000, fetchImpl = fetch } = {}
) {
  const base = config.growwBaseUrl.replace(/\/$/, '');
  const cleanPath = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
  const url = new URL(`${base}${cleanPath}`);

  if (query && typeof query === 'object') {
    for (const [key, val] of Object.entries(query)) {
      if (val !== undefined && val !== null && val !== '') {
        url.searchParams.set(key, String(val));
      }
    }
  }

  const headers = {
    Accept: 'application/json',
    'X-API-VERSION': config.growwApiVersion,
  };

  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken.trim()}`;
  }

  if (body !== null && body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let response;
  try {
    response = await fetchImpl(url.toString(), {
      method,
      headers,
      body: body !== null && body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new GrowwApiError(`Network error reaching MONEY API: ${err.message}`, {
      statusCode: 502,
      code: 'GROWW_NETWORK_ERROR',
    });
  }

  const rawText = await response.text();
  let parsed = null;
  try {
    parsed = rawText ? JSON.parse(rawText) : null;
  } catch {
    parsed = { rawText };
  }

  if (!response.ok || parsed?.status === 'FAILURE') {
    const errMsg =
      parsed?.error?.message ||
      parsed?.error?.errorMessage ||
      parsed?.message ||
      `MONEY API responded with HTTP ${response.status}`;
    const errCode = parsed?.error?.code || parsed?.error?.errorCode || String(response.status);
    throw new GrowwApiError(errMsg, {
      statusCode: response.status || 502,
      code: errCode,
      raw: parsed,
    });
  }

  return parsed;
}

export async function exchangeAccessToken({
  mode = 'totp',
  apiKey = '',
  apiSecret = '',
  totpCode = '',
  accessToken = '',
  fetchImpl = fetch,
}) {
  const cleanMode = String(mode || 'totp').toLowerCase();
  const cleanKey = apiKey.trim();
  const cleanSecret = apiSecret.trim();
  const cleanDirect = accessToken.trim();
  const cleanOtp = String(totpCode || '').trim();

  if (cleanMode === 'access_token') {
    if (!cleanDirect) {
      throw new GrowwApiError('Please supply a MONEY daily Access Token.', {
        statusCode: 400,
        code: 'MISSING_ACCESS_TOKEN',
      });
    }
    const userRes = await requestGroww('/user/detail', { accessToken: cleanDirect, fetchImpl });
    return {
      accessToken: cleanDirect,
      tokenRefId: null,
      sessionName: 'Direct Bearer Token',
      expiry: null,
      isActive: true,
      userDetail: userRes?.payload || userRes,
    };
  }

  if (!cleanKey) {
    throw new GrowwApiError('MONEY API Key / TOTP Token is required.', {
      statusCode: 400,
      code: 'MISSING_API_KEY',
    });
  }

  if (cleanMode === 'totp') {
    let resolvedTotp = cleanOtp;
    if (!resolvedTotp) {
      if (!cleanSecret) {
        throw new GrowwApiError(
          'Provide either your Base32 TOTP Secret or a live 6-digit TOTP code.',
          { statusCode: 400, code: 'MISSING_TOTP_INPUT' }
        );
      }
      if (cleanSecret === cleanKey) {
        throw new GrowwApiError(
          'TOTP Secret cannot be identical to your TOTP Token JWT. Please paste your actual Base32 TOTP Secret or enter a 6-digit TOTP code.',
          { statusCode: 400, code: 'DUPLICATE_KEY_SECRET' }
        );
      }
      if (cleanSecret.startsWith('eyJ') && cleanSecret.split('.').length === 3) {
        throw new GrowwApiError(
          'The TOTP Secret field contains a JWT instead of a Base32 TOTP secret (e.g. UG3XTATB...).',
          { statusCode: 400, code: 'JWT_IN_TOTP_SECRET' }
        );
      }
      resolvedTotp = generateTotp(cleanSecret).code;
    }

    if (!/^\d{6}$/.test(resolvedTotp)) {
      throw new GrowwApiError('TOTP code must be a 6-digit numeric code.', {
        statusCode: 400,
        code: 'INVALID_TOTP_CODE',
      });
    }

    const res = await requestGroww('/token/api/access', {
      method: 'POST',
      accessToken: cleanKey,
      body: { key_type: 'totp', totp: resolvedTotp },
      fetchImpl,
    });

    const extracted = extractAccessTokenPayload(res);
    if (!extracted?.token) {
      throw new GrowwApiError('MONEY token endpoint did not return an access token.', {
        statusCode: 502,
        code: 'TOKEN_MISSING_IN_RESPONSE',
        raw: res,
      });
    }
    return extracted;
  }

  if (cleanMode === 'approval') {
    if (!cleanSecret) {
      throw new GrowwApiError('API Secret is required for Approval checksum authentication.', {
        statusCode: 400,
        code: 'MISSING_API_SECRET',
      });
    }
    if (cleanSecret === cleanKey) {
      throw new GrowwApiError(
        'API Secret cannot be identical to your API Key JWT. Please paste your actual MONEY API Secret.',
        { statusCode: 400, code: 'DUPLICATE_KEY_SECRET' }
      );
    }
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const checksum = generateApprovalChecksum(cleanSecret, timestamp);
    const res = await requestGroww('/token/api/access', {
      method: 'POST',
      accessToken: cleanKey,
      body: { key_type: 'approval', checksum, timestamp },
      fetchImpl,
    });

    const extracted = extractAccessTokenPayload(res);
    if (!extracted?.token) {
      throw new GrowwApiError('MONEY token endpoint did not return an access token.', {
        statusCode: 502,
        code: 'TOKEN_MISSING_IN_RESPONSE',
        raw: res,
      });
    }
    return extracted;
  }

  throw new GrowwApiError(`Unsupported auth mode: ${mode}`, {
    statusCode: 400,
    code: 'UNSUPPORTED_AUTH_MODE',
  });
}

export async function fetchUserDetail(accessToken, fetchImpl = fetch) {
  return requestGroww('/user/detail', { accessToken, fetchImpl });
}

export async function fetchMargins(accessToken, fetchImpl = fetch) {
  return requestGroww('/margins/detail/user', { accessToken, fetchImpl });
}

export async function fetchHoldings(accessToken, fetchImpl = fetch) {
  return requestGroww('/holdings/user', { accessToken, fetchImpl });
}

export async function fetchPositions(accessToken, segment = 'CASH', fetchImpl = fetch) {
  return requestGroww('/positions/user', { accessToken, query: { segment }, fetchImpl });
}

export async function fetchOrders(
  accessToken,
  { segment = '', page = 0, pageSize = 100 } = {},
  fetchImpl = fetch
) {
  return requestGroww('/order/list', {
    accessToken,
    query: { segment, page, page_size: pageSize },
    fetchImpl,
  });
}

export async function fetchOrderDetail(accessToken, growwOrderId, segment = 'CASH', fetchImpl = fetch) {
  return requestGroww(`/order/detail/${encodeURIComponent(growwOrderId)}`, {
    accessToken,
    query: { segment },
    fetchImpl,
  });
}

export async function fetchOrderTrades(accessToken, growwOrderId, segment = 'CASH', fetchImpl = fetch) {
  return requestGroww(`/order/trades/${encodeURIComponent(growwOrderId)}`, {
    accessToken,
    query: { segment },
    fetchImpl,
  });
}

export async function fetchQuote(
  accessToken,
  { exchange = 'NSE', segment = 'CASH', tradingSymbol },
  fetchImpl = fetch
) {
  const res = await requestGroww('/live-data/quote', {
    accessToken,
    query: { exchange, segment, trading_symbol: tradingSymbol },
    fetchImpl,
  });
  if (res?.payload) {
    res.payload.ohlc_parsed = parseOhlcValue(res.payload.ohlc);
  }
  return res;
}

export async function fetchLtp(
  accessToken,
  { segment = 'CASH', exchangeSymbols },
  fetchImpl = fetch
) {
  const symbolsParam = Array.isArray(exchangeSymbols)
    ? exchangeSymbols.join(',')
    : String(exchangeSymbols || '');
  return requestGroww('/live-data/ltp', {
    accessToken,
    query: { segment, exchange_symbols: symbolsParam },
    fetchImpl,
  });
}

export async function fetchOhlc(
  accessToken,
  { segment = 'CASH', exchangeSymbols },
  fetchImpl = fetch
) {
  const symbolsParam = Array.isArray(exchangeSymbols)
    ? exchangeSymbols.join(',')
    : String(exchangeSymbols || '');
  return requestGroww('/live-data/ohlc', {
    accessToken,
    query: { segment, exchange_symbols: symbolsParam },
    fetchImpl,
  });
}

export async function fetchGrowwOptionChain(
  accessToken,
  { exchange = 'NSE', underlying = 'NIFTY', expiryDate } = {},
  fetchImpl = fetch
) {
  return requestGroww(
    `/option-chain/exchange/${encodeURIComponent(exchange)}/underlying/${encodeURIComponent(underlying)}`,
    {
      accessToken,
      query: expiryDate ? { expiry_date: expiryDate } : {},
      fetchImpl,
    }
  );
}

export function mapCandleInterval(minutes) {
  const m = Number(minutes);
  if (m === 1) return '1minute';
  if (m === 5) return '5minute';
  if (m === 10) return '10minute';
  if (m === 15) return '15minute';
  if (m === 60) return '1hour';
  if (m === 240) return '4hour';
  if (m >= 1440) return '1day';
  return `${m}minute`;
}

export function normalizeCandleRow(row) {
  if (!Array.isArray(row) || row.length < 5) return null;
  let ts = row[0];
  if (typeof ts === 'string') {
    const parsedMs = Date.parse(ts.includes('T') ? ts : ts.replace(' ', 'T'));
    ts = Number.isNaN(parsedMs) ? 0 : Math.floor(parsedMs / 1000);
  } else {
    ts = Number(ts);
    if (ts > 1e12) ts = Math.floor(ts / 1000);
  }
  return [
    ts,
    Number(row[1]),
    Number(row[2]),
    Number(row[3]),
    Number(row[4]),
    Number(row[5] ?? 0),
  ];
}

export async function fetchHistoricalCandles(
  accessToken,
  {
    exchange = 'NSE',
    segment = 'CASH',
    tradingSymbol,
    startTime,
    endTime,
    intervalInMinutes = 15,
  },
  fetchImpl = fetch
) {
  const growwSymbol = tradingSymbol.includes('-')
    ? tradingSymbol
    : `${exchange}-${tradingSymbol}`;
  const candleInterval = mapCandleInterval(intervalInMinutes);

  let res;
  try {
    res = await requestGroww('/historical/candles', {
      accessToken,
      query: {
        exchange,
        segment,
        groww_symbol: growwSymbol,
        start_time: startTime,
        end_time: endTime,
        candle_interval: candleInterval,
      },
      fetchImpl,
    });
  } catch (err) {
    if (err.statusCode === 404 || err.statusCode === 400) {
      res = await requestGroww('/historical/candle/range', {
        accessToken,
        query: {
          exchange,
          segment,
          trading_symbol: tradingSymbol,
          start_time: startTime,
          end_time: endTime,
          interval_in_minutes: intervalInMinutes,
        },
        fetchImpl,
      });
    } else {
      throw err;
    }
  }

  if (Array.isArray(res?.payload?.candles)) {
    res.payload.candles = res.payload.candles.map(normalizeCandleRow).filter(Boolean);
  }
  return res;
}

function settleResult(settled) {
  if (settled.status === 'fulfilled') {
    return { ok: true, data: settled.value, error: null };
  }
  return {
    ok: false,
    data: null,
    error: {
      message: settled.reason?.message || 'Request failed',
      code: settled.reason?.code || 'ERR',
      statusCode: settled.reason?.statusCode || 500,
    },
  };
}

export async function fetchDashboardSnapshot(accessToken, fetchImpl = fetch) {
  const [userS, marginsS, holdingsS, cashPosS, fnoPosS, ordersS] = await Promise.allSettled([
    fetchUserDetail(accessToken, fetchImpl),
    fetchMargins(accessToken, fetchImpl),
    fetchHoldings(accessToken, fetchImpl),
    fetchPositions(accessToken, 'CASH', fetchImpl),
    fetchPositions(accessToken, 'FNO', fetchImpl),
    fetchOrders(accessToken, { page: 0, pageSize: 100 }, fetchImpl),
  ]);

  const userRes = settleResult(userS);
  const marginsRes = settleResult(marginsS);
  const holdingsRes = settleResult(holdingsS);
  const cashPosRes = settleResult(cashPosS);
  const fnoPosRes = settleResult(fnoPosS);
  const ordersRes = settleResult(ordersS);

  let holdings = holdingsRes.ok ? normalizeHoldings(holdingsRes.data?.payload) : [];
  const cashPositions = cashPosRes.ok ? normalizePositions(cashPosRes.data?.payload, 'CASH') : [];
  const fnoPositions = fnoPosRes.ok ? normalizePositions(fnoPosRes.data?.payload, 'FNO') : [];
  const positions = [...cashPositions, ...fnoPositions];
  const orders = ordersRes.ok ? normalizeOrders(ordersRes.data?.payload) : [];

  // Enrich holdings with live LTP when holdings exist
  let liveLtpMap = {};
  let ltpRes = { ok: false, data: null, error: null };
  if (holdings.length > 0) {
    const symbols = holdings
      .slice(0, 50)
      .map((h) => `NSE_${String(h.trading_symbol || '').replace(/-EQ$/, '')}`)
      .filter(Boolean);
    if (symbols.length > 0) {
      try {
        const ltpRaw = await fetchLtp(accessToken, { segment: 'CASH', exchangeSymbols: symbols }, fetchImpl);
        ltpRes = { ok: true, data: ltpRaw, error: null };
        liveLtpMap = ltpRaw?.payload || {};
        holdings = holdings.map((h) => {
          const cleanSym = String(h.trading_symbol || '').replace(/-EQ$/, '');
          const ltp = Number(liveLtpMap[`NSE_${cleanSym}`] ?? liveLtpMap[`NSE_${h.trading_symbol}`] ?? 0);
          if (!ltp) return h;
          const currentValue = Number((h.quantity * ltp).toFixed(2));
          const unrealisedPnl = Number((currentValue - h.invested_value).toFixed(2));
          const pnlPct = h.invested_value > 0 ? Number(((unrealisedPnl / h.invested_value) * 100).toFixed(2)) : 0;
          return {
            ...h,
            ltp,
            current_value: currentValue,
            unrealised_pnl: unrealisedPnl,
            pnl_percentage: pnlPct,
          };
        });
      } catch (err) {
        ltpRes = {
          ok: false,
          data: null,
          error: { message: err.message, code: err.code || 'LTP_ERR' },
        };
      }
    }
  }

  return {
    isSamplePreview: false,
    fetchedAt: new Date().toISOString(),
    user: userRes.ok ? userRes.data?.payload || null : null,
    margins: marginsRes.ok ? marginsRes.data?.payload || null : null,
    holdings,
    positions,
    orders,
    liveLtpMap,
    endpointStatus: {
      user: { ok: userRes.ok, error: userRes.error },
      margins: { ok: marginsRes.ok, error: marginsRes.error },
      holdings: { ok: holdingsRes.ok, error: holdingsRes.error },
      positionsCash: { ok: cashPosRes.ok, error: cashPosRes.error },
      positionsFno: { ok: fnoPosRes.ok, error: fnoPosRes.error },
      orders: { ok: ordersRes.ok, error: ordersRes.error },
      holdingsLtp: { ok: ltpRes.ok, error: ltpRes.error },
    },
    rawResponses: {
      user: userRes.data,
      margins: marginsRes.data,
      holdings: holdingsRes.data,
      positionsCash: cashPosRes.data,
      positionsFno: fnoPosRes.data,
      orders: ordersRes.data,
      holdingsLtp: ltpRes.data,
    },
  };
}
