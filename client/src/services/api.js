const CLIENT_TOKEN_STORAGE_KEY = 'gt_client_token';

export const API_BASE_URL = String(import.meta.env.VITE_API_BASE_URL || '')
  .trim()
  .replace(/\/+$/, '');

export function resolveApiUrl(url) {
  if (!url || /^https?:\/\//i.test(url)) return url;
  if (!API_BASE_URL) return url;
  return `${API_BASE_URL}${url.startsWith('/') ? url : `/${url}`}`;
}

export function getClientToken() {
  try {
    return localStorage.getItem(CLIENT_TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function setClientToken(token) {
  try {
    if (token) {
      localStorage.setItem(CLIENT_TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(CLIENT_TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

const inFlightGetRequests = new Map();

async function apiFetch(url, options = {}) {
  const token = getClientToken();
  const targetUrl = resolveApiUrl(url);
  const fetchOptions = {
    credentials: 'include',
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  };

  let res;
  const methodUpper = String(fetchOptions.method || 'GET').toUpperCase();
  const isIdempotentRead = methodUpper === 'GET' || methodUpper === 'HEAD';
  const allowGatewayRetry =
    options.retryOnGatewayError === true ||
    (isIdempotentRead && options.retryOnGatewayError !== false);
  // Keep retry attempts tight (max 2) so transient slowdowns never trigger 4x Vercel invocation storms
  const maxAttempts = allowGatewayRetry ? 2 : 1;
  const dedupeKey = isIdempotentRead && options.dedupe !== false ? `${token}:${targetUrl}` : '';
  if (dedupeKey && inFlightGetRequests.has(dedupeKey)) {
    return inFlightGetRequests.get(dedupeKey);
  }

  const runRequest = async () => {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      res = await fetch(targetUrl, fetchOptions);
      if (res.status === 503) {
        const peek = await res.clone().json().catch(() => null);
        if (peek?.code === 'MASTER_KILL_SWITCH_ACTIVE') {
          break;
        }
      }
      if (
        (res.status === 502 || res.status === 503 || res.status === 504) &&
        allowGatewayRetry &&
        attempt < maxAttempts
      ) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
        continue;
      }
      break;
    } catch (networkErr) {
      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 800));
        continue;
      }
      const hostHint =
        API_BASE_URL || (typeof window !== 'undefined' ? window.location.origin : 'backend');
      const isLocalOrigin =
        typeof window !== 'undefined' &&
        /^(localhost|127\.0\.0\.1)$/i.test(window.location.hostname) &&
        !API_BASE_URL;
      const err = new Error(
        isLocalOrigin
          ? `Unable to reach local Ghost Trader dev server (${hostHint}). Start both API & client with "npm run dev" and retry.`
          : `Unable to reach Ghost Trader server (${hostHint}). The backend may be restarting or waking up — please retry in a few seconds.`
      );
      err.cause = networkErr;
      err.code = 'NETWORK_UNREACHABLE';
      throw err;
    }
  }

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && data?.code === 'CLIENT_AUTH_REQUIRED') {
      setClientToken('');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('gt:client-auth-required', { detail: data }));
      }
    }
    if (res.status === 503 && data?.code === 'MASTER_KILL_SWITCH_ACTIVE') {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('gt:kill-switch-update', { detail: data.killSwitch || null })
        );
      }
    }
    const friendlyGatewayMsg =
      !data?.message && (res.status === 502 || res.status === 503 || res.status === 504)
        ? `Ghost Trader backend is restarting or temporarily unavailable (HTTP ${res.status}). Please retry in a few seconds.`
        : '';
    const err = new Error(data?.message || friendlyGatewayMsg || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = data?.code;
    err.killSwitch = data?.killSwitch || null;
    err.data = data;
    throw err;
  }
  return data;
  };

  if (!dedupeKey) {
    return runRequest();
  }
  const reqPromise = runRequest().finally(() => {
    inFlightGetRequests.delete(dedupeKey);
  });
  inFlightGetRequests.set(dedupeKey, reqPromise);
  return reqPromise;
}

async function downloadXlsxFile(pathWithQuery, fallbackFileName) {
  const token = getClientToken();
  const targetUrl = resolveApiUrl(pathWithQuery);
  const res = await fetch(targetUrl, {
    cache: 'no-store',
    credentials: 'include',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.message || `Unable to download Excel (HTTP ${res.status})`);
  }
  const blob = await res.blob();
  const disp = String(res.headers.get('content-disposition') || '');
  const match = disp.match(/filename="?([^"]+)"?/i);
  const fileName = match?.[1] || fallbackFileName;
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(blobUrl);
  }
  return { ok: true, fileName, byteSize: blob.size };
}

export const api = {
  getClientAuthStatus: () => apiFetch(`/api/client-auth/me?_=${Date.now()}`),
  sendSignupOtp: (payload) =>
    apiFetch('/api/client-auth/signup/send-otp', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  verifySignupOtp: (payload) =>
    apiFetch('/api/client-auth/signup/verify', {
      method: 'POST',
      retryOnGatewayError: true,
      body: JSON.stringify(payload),
    }),
  loginClient: (payload) =>
    apiFetch('/api/client-auth/login', {
      method: 'POST',
      retryOnGatewayError: true,
      body: JSON.stringify(payload),
    }),
  sendForgotOtp: (payload) =>
    apiFetch('/api/client-auth/forgot/send-otp', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  resetForgotPassword: (payload) =>
    apiFetch('/api/client-auth/forgot/reset', {
      method: 'POST',
      retryOnGatewayError: true,
      body: JSON.stringify(payload),
    }),
  logoutClient: () =>
    apiFetch('/api/client-auth/logout', {
      method: 'POST',
      retryOnGatewayError: true,
    }),
  getAdminClients: () => apiFetch(`/api/admin/clients?_=${Date.now()}`),
  getAdminMailConfig: () => apiFetch(`/api/admin/mail-config?_=${Date.now()}`),
  saveAdminMailConfig: (payload) =>
    apiFetch('/api/admin/mail-config', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  sendAdminTestMail: (toEmail) =>
    apiFetch('/api/admin/mail-test', {
      method: 'POST',
      body: JSON.stringify({ toEmail }),
    }),
  clearAdminMailConfig: () =>
    apiFetch('/api/admin/mail-config', {
      method: 'DELETE',
    }),
  getAccountOpeningConfig: () => apiFetch(`/api/account-opening/config?_=${Date.now()}`),
  submitAccountCallback: (payload) =>
    apiFetch('/api/account-opening/callback', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getAdminAccountCallbacks: () => apiFetch(`/api/admin/account-callbacks?_=${Date.now()}`),
  updateAdminAccountCallback: (id, payload) =>
    apiFetch(`/api/admin/account-callbacks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  saveAdminAccountOpeningConfig: (payload) =>
    apiFetch('/api/admin/account-callbacks/config', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getUserNotifications: () => apiFetch(`/api/notifications?_=${Date.now()}`),
  getAdminNotifications: () => apiFetch(`/api/admin/notifications?_=${Date.now()}`),
  sendAdminNotification: (payload) =>
    apiFetch('/api/admin/notifications', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteAdminNotification: (id) =>
    apiFetch(`/api/admin/notifications/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  getAuthStatus: () => apiFetch('/api/auth/status'),
  connectGroww: (payload) =>
    apiFetch('/api/auth/connect', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  disconnectGroww: () =>
    apiFetch('/api/auth/disconnect', {
      method: 'POST',
    }),
  inspectJwt: (token, secret = '') =>
    apiFetch('/api/auth/inspect-jwt', {
      method: 'POST',
      body: JSON.stringify({ token, secret }),
    }),
  getDashboard: () => apiFetch('/api/groww/dashboard'),
  getPreviewDashboard: () => apiFetch('/api/groww/preview'),
  getMarket: ({
    exchange = 'NSE',
    segment = 'CASH',
    tradingSymbol = 'RELIANCE',
    intervalInMinutes = 15,
  }) =>
    apiFetch(
      `/api/groww/market?exchange=${encodeURIComponent(exchange)}&segment=${encodeURIComponent(segment)}&tradingSymbol=${encodeURIComponent(tradingSymbol)}&intervalInMinutes=${encodeURIComponent(intervalInMinutes)}&_=${Date.now()}`
    ),
  getTick: ({ exchange = 'NSE', segment = 'CASH', tradingSymbol = 'RELIANCE' }) =>
    apiFetch(
      `/api/groww/tick?exchange=${encodeURIComponent(exchange)}&segment=${encodeURIComponent(segment)}&tradingSymbol=${encodeURIComponent(tradingSymbol)}&_=${Date.now()}`
    ),
  getWatchlist: (symbols = 'RELIANCE,TCS,HDFCBANK,INFY,NIFTY', force = false) =>
    apiFetch(
      `/api/groww/watchlist?symbols=${encodeURIComponent(symbols)}${force ? `&force=true&_=${Date.now()}` : ''}`
    ),
  searchMarketSymbols: (q = '') =>
    apiFetch(`/api/groww/symbols?q=${encodeURIComponent(q)}`),
  getSavedUserWatchlist: () => apiFetch(`/api/groww/user-watchlist?_=${Date.now()}`),
  saveUserWatchlist: (symbols = []) =>
    apiFetch('/api/groww/user-watchlist', {
      method: 'PUT',
      body: JSON.stringify({ symbols }),
    }),
  getBias: (refresh = true, indicatorInterval = 15) =>
    apiFetch(
      `/api/bias?refresh=${refresh ? 'true' : 'false'}&indicatorInterval=${encodeURIComponent(
        indicatorInterval
      )}`
    ),
  syncBias: (indicatorInterval = 15) =>
    apiFetch('/api/bias/sync', {
      method: 'POST',
      body: JSON.stringify({ indicatorInterval }),
    }),
  saveManualBias: ({ manualSell, manualBuy }) =>
    apiFetch('/api/bias/manual', {
      method: 'POST',
      body: JSON.stringify({ manualSell, manualBuy }),
    }),
  getNiftyHedge: ({ indicatorInterval = 15 } = {}) => {
    const params = new URLSearchParams({
      indicatorInterval: String(indicatorInterval),
      _: String(Date.now()),
    });
    return apiFetch(`/api/bias/hedge?${params.toString()}`);
  },
  getStrategyBuilderChain: (symbol = 'NIFTY', expiry = '') =>
    apiFetch(
      `/api/strategy-builder/chain?symbol=${encodeURIComponent(symbol)}${
        expiry ? `&expiry=${encodeURIComponent(expiry)}` : ''
      }&_=${Date.now()}`
    ),
  getStrategyBuilderExpiryChain: (symbol = 'NIFTY', expiry = '') =>
    apiFetch(
      `/api/strategy-builder/expiry-chain?symbol=${encodeURIComponent(symbol)}&expiry=${encodeURIComponent(
        expiry
      )}&_=${Date.now()}`
    ),
  getLiveMomentumMonitor: (refresh = false) =>
    apiFetch(`/api/monitor/live?refresh=${refresh ? 'true' : 'false'}${refresh ? `&_=${Date.now()}` : ''}`),
  toggleMomentumMonitor: (paused) =>
    apiFetch('/api/monitor/toggle', {
      method: 'POST',
      body: JSON.stringify({ paused: Boolean(paused) }),
    }),
  evaluateStrategyBuilder: (payload) =>
    apiFetch('/api/strategy-builder/evaluate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getHistory: () => apiFetch(`/api/history?_=${Date.now()}`),
  captureHistory: (indicatorInterval = 15) =>
    apiFetch('/api/history/capture', {
      method: 'POST',
      body: JSON.stringify({ indicatorInterval }),
    }),
  deleteHistory: (date) =>
    apiFetch(`/api/history/${encodeURIComponent(date)}`, {
      method: 'DELETE',
    }),
  deleteAllHistory: () =>
    apiFetch('/api/history', {
      method: 'DELETE',
    }),
  getOiPredictions: (force = false) =>
    apiFetch(`/api/oi/predictions?force=${force ? 'true' : 'false'}${force ? `&_=${Date.now()}` : ''}`),
  getGannNifty500: async (force = false) => {
    const qs = `force=${force ? 'true' : 'false'}${force ? `&_=${Date.now()}` : ''}`;
    try {
      return await apiFetch(`/api/gann/nifty500?${qs}`);
    } catch (err) {
      if (err?.status === 404) {
        return apiFetch(`/api/gann/nifty100?${qs}`);
      }
      throw err;
    }
  },
  getGannNifty100: (force = false) => api.getGannNifty500(force),
  getGannIndexOptions: (force = false) =>
    apiFetch(`/api/gann/index-options?force=${force ? 'true' : 'false'}${force ? `&_=${Date.now()}` : ''}`),
  resetGannIndexOptionsState: () =>
    apiFetch('/api/gann/index-options/reset-state', {
      method: 'POST',
    }),
  calcGannSq9: (price) =>
    apiFetch(`/api/gann/calc?price=${encodeURIComponent(price)}&_=${Date.now()}`),
  resetGannState: () =>
    apiFetch('/api/gann/reset-state', {
      method: 'POST',
    }),
  getScanner: ({
    preset = '1h_15m',
    force = false,
    period = 10,
    multiplier = 3,
    tolerancePct = 0.1,
    includeMcx = false,
    compact = false,
  } = {}) => {
    const params = new URLSearchParams({
      preset: String(preset || '1h_15m'),
      force: force ? 'true' : 'false',
      period: String(period),
      multiplier: String(multiplier),
      tolerancePct: String(tolerancePct),
      includeMcx: includeMcx ? 'true' : 'false',
    });
    if (compact) params.set('compact', '1');
    if (force) params.set('_', String(Date.now()));
    return apiFetch(`/api/scanner?${params.toString()}`);
  },
  getScannerExcelDailyLogs: (preset = '4h_1h') => {
    const seg = String(preset || '').trim().toLowerCase() === '1d_4h' ? '1d-4h' : '4h-1h';
    return apiFetch(`/api/scanner/${seg}/daily-logs`);
  },
  downloadScannerDailyExcel: async (preset = '4h_1h', dateKey = '') => {
    const isS3 = String(preset || '').trim().toLowerCase() === '1d_4h';
    const seg = isS3 ? '1d-4h' : '4h-1h';
    const prefix = isS3 ? 'scanner3-1d-4h' : 'scanner2-4h-1h';
    const clean = String(dateKey || '').trim();
    const isMaster = clean.toLowerCase() === 'master';
    const qs = isMaster
      ? `?mode=master&_=${Date.now()}`
      : clean
        ? `?date=${encodeURIComponent(clean)}&_=${Date.now()}`
        : `?_=${Date.now()}`;
    const fallbackName = isMaster
      ? `${prefix}-master.xlsx`
      : `${prefix}-${clean || new Date().toISOString().slice(0, 10)}.xlsx`;
    return downloadXlsxFile(
      isMaster ? `/api/scanner/${seg}/excel/master?_=${Date.now()}` : `/api/scanner/${seg}/excel${qs}`,
      fallbackName
    );
  },
  downloadScannerMasterExcel: async (preset = '4h_1h') => {
    const isS3 = String(preset || '').trim().toLowerCase() === '1d_4h';
    const seg = isS3 ? '1d-4h' : '4h-1h';
    const prefix = isS3 ? 'scanner3-1d-4h' : 'scanner2-4h-1h';
    return downloadXlsxFile(`/api/scanner/${seg}/excel/master?_=${Date.now()}`, `${prefix}-master.xlsx`);
  },
  getScanner2DailyLogs: () => api.getScannerExcelDailyLogs('4h_1h'),
  downloadScanner2DailyExcel: (dateKey = '') => api.downloadScannerDailyExcel('4h_1h', dateKey),
  downloadScanner2MasterExcel: () => api.downloadScannerMasterExcel('4h_1h'),
  getScanner3DailyLogs: () => api.getScannerExcelDailyLogs('1d_4h'),
  downloadScanner3DailyExcel: (dateKey = '') => api.downloadScannerDailyExcel('1d_4h', dateKey),
  downloadScanner3MasterExcel: () => api.downloadScannerMasterExcel('1d_4h'),
  getMyViewAudit: () => apiFetch(`/api/tips/audit?_=${Date.now()}`),
  getExclusiveNifty: ({
    force = false,
    bandMode = 'ATR',
    tolerancePct = 0.002,
    useDeltaBandOnly = false,
    days = 5,
  } = {}) =>
    apiFetch(
      `/api/exclusive-nifty?force=${force ? 'true' : 'false'}&bandMode=${encodeURIComponent(
        bandMode
      )}&tolerancePct=${encodeURIComponent(tolerancePct)}&useDeltaBandOnly=${
        useDeltaBandOnly ? 'true' : 'false'
      }&days=${encodeURIComponent(days)}&_=${Date.now()}`
    ),
  resetExclusiveNifty: ({
    bandMode = 'ATR',
    tolerancePct = 0.002,
    useDeltaBandOnly = false,
    days = 5,
  } = {}) =>
    apiFetch('/api/exclusive-nifty/reset', {
      method: 'POST',
      body: JSON.stringify({ bandMode, tolerancePct, useDeltaBandOnly, days }),
    }),
  getExclusiveOosReport: () => apiFetch(`/api/exclusive-nifty/oos-report?_=${Date.now()}`),
  getExclusiveAuditLog: (limit = 50) =>
    apiFetch(`/api/exclusive-nifty/audit-log?limit=${limit}&_=${Date.now()}`),
  deleteExclusiveLogs: (scope = 'all') =>
    apiFetch(`/api/exclusive-nifty/logs?scope=${encodeURIComponent(scope)}`, {
      method: 'DELETE',
    }),
  deleteExclusiveNotedHit: (id) =>
    apiFetch(`/api/exclusive-nifty/logs/noted/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  deleteExclusiveAuditEvent: (seqId) =>
    apiFetch(`/api/exclusive-nifty/audit-log/${encodeURIComponent(seqId)}`, {
      method: 'DELETE',
    }),
  getTipsReport: ({ date = '', refresh = false } = {}) => {
    const params = new URLSearchParams({
      refresh: refresh ? 'true' : 'false',
      _: String(Date.now()),
    });
    if (date) params.set('date', date);
    return apiFetch(`/api/tips/report?${params.toString()}`);
  },
  deleteTipsReportByDate: (date) =>
    apiFetch(`/api/tips/report/${encodeURIComponent(date)}`, {
      method: 'DELETE',
    }),
  deleteAllTipsReports: () =>
    apiFetch('/api/tips/report', {
      method: 'DELETE',
    }),
  askAnalyst: ({ message, contextSymbol = '', indicatorInterval = 15, history = [], riskProfile = null }) =>
    apiFetch('/api/chat/analyze', {
      method: 'POST',
      body: JSON.stringify({ message, contextSymbol, indicatorInterval, history, riskProfile }),
    }),
  getPreviewQuote: ({ exchange, segment, tradingSymbol }) =>
    apiFetch(
      `/api/groww/preview/quote?exchange=${encodeURIComponent(exchange)}&segment=${encodeURIComponent(segment)}&tradingSymbol=${encodeURIComponent(tradingSymbol)}`
    ),
  getPreviewHistorical: ({ tradingSymbol, intervalInMinutes }) =>
    apiFetch(
      `/api/groww/preview/historical?tradingSymbol=${encodeURIComponent(tradingSymbol)}&intervalInMinutes=${encodeURIComponent(intervalInMinutes)}`
    ),
  getOrderDetails: (orderId, segment = 'CASH') =>
    apiFetch(`/api/groww/order/${encodeURIComponent(orderId)}?segment=${encodeURIComponent(segment)}`),
  getKillSwitchStatus: () =>
    apiFetch('/api/system/kill-switch', { retryOnGatewayError: false }),
  getAdminKillSwitch: () =>
    apiFetch(`/api/admin/kill-switch?_=${Date.now()}`, { retryOnGatewayError: false }),
  setAdminKillSwitch: ({ action, note = '' } = {}) =>
    apiFetch('/api/admin/kill-switch', {
      method: 'POST',
      body: JSON.stringify({ action, note }),
      retryOnGatewayError: false,
    }),
};
