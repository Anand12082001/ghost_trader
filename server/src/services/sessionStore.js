import { config } from '../config/env.js';
import { diagnoseCredentials, maskToken } from '../utils/jwtInspect.js';

export function createSessionStore(initial = config.initialAuth) {
  const state = {
    mode: initial.mode || 'totp',
    apiKey: initial.apiKey || '',
    apiSecret: initial.apiSecret || '',
    directAccessToken: initial.accessToken || '',
    sessionToken: initial.accessToken || '',
    sessionMeta: initial.accessToken
      ? {
          tokenRefId: null,
          sessionName: 'Configured Access Token',
          expiry: null,
          isActive: true,
          connectedAt: new Date().toISOString(),
        }
      : null,
    lastError: null,
  };

  return {
    getAccessToken() {
      return state.sessionToken || '';
    },

    getCredentials() {
      return {
        mode: state.mode,
        apiKey: state.apiKey,
        apiSecret: state.apiSecret,
        directAccessToken: state.directAccessToken,
      };
    },

    setPendingCredentials({ mode, apiKey, apiSecret, accessToken }) {
      if (mode !== undefined) state.mode = mode;
      if (apiKey !== undefined) state.apiKey = apiKey.trim();
      if (apiSecret !== undefined) state.apiSecret = apiSecret.trim();
      if (accessToken !== undefined) state.directAccessToken = accessToken.trim();
    },

    setActiveSession({ mode, apiKey, apiSecret, accessToken, sessionMeta }) {
      if (mode) state.mode = mode;
      if (apiKey !== undefined) state.apiKey = apiKey.trim();
      if (apiSecret !== undefined) state.apiSecret = apiSecret.trim();
      state.sessionToken = accessToken.trim();
      state.sessionMeta = {
        tokenRefId: sessionMeta?.tokenRefId || null,
        sessionName: sessionMeta?.sessionName || 'MONEY API Session',
        expiry: sessionMeta?.expiry || null,
        isActive: sessionMeta?.isActive ?? true,
        connectedAt: new Date().toISOString(),
      };
      state.lastError = null;
    },

    setLastError(errorMessage) {
      state.lastError = errorMessage;
    },

    clearSession() {
      state.sessionToken = '';
      state.directAccessToken = '';
      state.sessionMeta = null;
      state.lastError = null;
    },

    exportSession() {
      return {
        mode: state.mode,
        apiKey: state.apiKey,
        apiSecret: state.apiSecret,
        directAccessToken: state.directAccessToken,
        accessToken: state.sessionToken,
        sessionMeta: state.sessionMeta,
      };
    },

    hydrateSession(saved = null) {
      if (!saved || typeof saved !== 'object') return false;
      const savedToken = String(saved.accessToken || '').trim();
      if (!savedToken) return false;
      state.mode = saved.mode || state.mode || 'totp';
      if (saved.apiKey) state.apiKey = String(saved.apiKey).trim();
      if (saved.apiSecret) state.apiSecret = String(saved.apiSecret).trim();
      if (saved.directAccessToken) state.directAccessToken = String(saved.directAccessToken).trim();
      state.sessionToken = savedToken;
      state.sessionMeta = saved.sessionMeta || state.sessionMeta || {
        tokenRefId: null,
        sessionName: 'Persisted MONEY Session',
        expiry: null,
        isActive: true,
        connectedAt: new Date().toISOString(),
      };
      state.lastError = null;
      return true;
    },

    getPublicStatus() {
      const diag = diagnoseCredentials({
        mode: state.mode,
        apiKey: state.apiKey,
        apiSecret: state.apiSecret,
        accessToken: state.directAccessToken,
        sessionToken: state.sessionToken,
      });

      return {
        connected: Boolean(state.sessionToken),
        mode: state.mode,
        hasApiKey: Boolean(state.apiKey),
        apiKeyMasked: maskToken(state.apiKey),
        hasApiSecret: Boolean(state.apiSecret),
        apiSecretMasked: maskToken(state.apiSecret),
        hasSessionToken: Boolean(state.sessionToken),
        sessionTokenMasked: maskToken(state.sessionToken),
        duplicateKeyAndSecret: diag.duplicateKeyAndSecret,
        jwtInspection: diag.keyInfo,
        diagnostics: diag.diagnostics,
        session: state.sessionMeta,
        lastError: state.lastError,
      };
    },
  };
}

export const sessionStore = createSessionStore();

