/**
 * Masks sensitive credentials while preserving start/end characters for recognition.
 */
export function maskToken(value) {
  if (!value || typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (trimmed.length <= 12) {
    return `${trimmed.slice(0, 2)}${'*'.repeat(Math.max(4, trimmed.length - 4))}${trimmed.slice(-2)}`;
  }
  return `${trimmed.slice(0, 14)}...${trimmed.slice(-8)}`;
}

function decodeBase64UrlJson(segment) {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const raw = Buffer.from(padded, 'base64').toString('utf8');
  return JSON.parse(raw);
}

/**
 * Safely decodes a Groww JWT without verifying its signature, surfacing role and expiry metadata.
 */
export function inspectGrowwToken(token) {
  if (!token || typeof token !== 'string') {
    return { isJwt: false, error: 'No token supplied' };
  }

  const trimmed = token.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 3) {
    return {
      isJwt: false,
      length: trimmed.length,
      looksLikeBase32: /^[A-Z2-7=\s-]+$/i.test(trimmed) && trimmed.length >= 16,
    };
  }

  try {
    const header = decodeBase64UrlJson(parts[0]);
    const payload = decodeBase64UrlJson(parts[1]);

    let subParsed = null;
    if (typeof payload.sub === 'string') {
      try {
        subParsed = JSON.parse(payload.sub);
      } catch {
        subParsed = { raw: payload.sub };
      }
    } else if (payload.sub && typeof payload.sub === 'object') {
      subParsed = payload.sub;
    }

    const iatIso = payload.iat ? new Date(payload.iat * 1000).toISOString() : null;
    const expIso = payload.exp ? new Date(payload.exp * 1000).toISOString() : null;
    const isExpired = payload.exp ? payload.exp * 1000 < Date.now() : false;

    const role = subParsed?.role || payload.role || null;
    let detectedFlow = 'unknown';
    if (role === 'auth-totp') {
      detectedFlow = 'totp';
    } else if (role && role.toLowerCase().includes('approval')) {
      detectedFlow = 'approval';
    } else if (role && !role.startsWith('auth-')) {
      detectedFlow = 'access_token';
    }

    return {
      isJwt: true,
      header,
      iss: payload.iss || null,
      iat: payload.iat || null,
      exp: payload.exp || null,
      iatIso,
      expIso,
      isExpired,
      role,
      vendorName: subParsed?.vendorName || null,
      detectedFlow,
      claims: subParsed
        ? {
            tokenRefId: subParsed.tokenRefId || null,
            vendorIntegrationKey: subParsed.vendorIntegrationKey || null,
            userAccountId: subParsed.userAccountId || null,
            deviceId: subParsed.deviceId || null,
            sessionId: subParsed.sessionId || null,
            role: subParsed.role || null,
            vendorName: subParsed.vendorName || null,
            sourceIpAddress: subParsed.sourceIpAddress || null,
            twoFaExpiryTs: subParsed.twoFaExpiryTs || null,
          }
        : null,
    };
  } catch (err) {
    return {
      isJwt: false,
      error: `Failed to parse JWT payload: ${err.message}`,
    };
  }
}

/**
 * Produces human-readable diagnostics for the currently configured Groww credentials.
 */
export function diagnoseCredentials({ mode, apiKey, apiSecret, accessToken, sessionToken }) {
  const diagnostics = [];
  const trimmedKey = (apiKey || '').trim();
  const trimmedSecret = (apiSecret || '').trim();
  const trimmedAccess = (accessToken || sessionToken || '').trim();

  const keyInfo = trimmedKey ? inspectGrowwToken(trimmedKey) : null;
  const secretInfo = trimmedSecret ? inspectGrowwToken(trimmedSecret) : null;

  const duplicateKeyAndSecret = Boolean(trimmedKey && trimmedSecret && trimmedKey === trimmedSecret);

  if (trimmedAccess) {
    diagnostics.push({
      severity: 'success',
      code: 'SESSION_ACTIVE',
      message: `Connected live to MONEY API (${mode.toUpperCase()} mode). Ready to fetch portfolio and account endpoints.`,
    });
    return {
      duplicateKeyAndSecret,
      keyInfo,
      secretInfo,
      diagnostics,
    };
  }

  if (duplicateKeyAndSecret) {
    diagnostics.push({
      severity: 'warning',
      code: 'DUPLICATE_KEY_SECRET',
      message:
        'API Secret matches API Key character-for-character. In MONEY Cloud, the second credential should be your Base32 TOTP Secret (or API Secret), not a second copy of the JWT.',
    });
  }

  if (keyInfo?.isJwt && keyInfo.role === 'auth-totp') {
    diagnostics.push({
      severity: 'info',
      code: 'TOTP_TOKEN_DETECTED',
      message:
        'Detected a MONEY TOTP Token (role: auth-totp). This JWT cannot call portfolio/market endpoints directly; it must be exchanged at /v1/token/api/access using a Base32 TOTP Secret or a 6-digit TOTP code.',
    });
  }

  if (keyInfo?.isExpired) {
    diagnostics.push({
      severity: 'error',
      code: 'API_KEY_EXPIRED',
      message: `API Key JWT expired at ${keyInfo.expIso}. Generate a fresh key on MONEY Cloud.`,
    });
  }

  if (secretInfo?.isJwt && !duplicateKeyAndSecret) {
    diagnostics.push({
      severity: 'warning',
      code: 'SECRET_LOOKS_LIKE_JWT',
      message:
        'The value in API Secret looks like a JWT rather than a Base32 TOTP Secret or MONEY API Secret.',
    });
  }

  if (mode === 'totp' && trimmedKey && !trimmedSecret && !trimmedAccess) {
    diagnostics.push({
      severity: 'warning',
      code: 'MISSING_TOTP_SECRET',
      message:
        'TOTP Token is loaded, but TOTP Secret / 6-digit OTP is missing. Enter your Base32 TOTP Secret (e.g. from MONEY Cloud) or a live 6-digit authenticator code to activate your session.',
    });
  }

  if (mode === 'approval' && trimmedKey && !trimmedSecret && !trimmedAccess) {
    diagnostics.push({
      severity: 'warning',
      code: 'MISSING_API_SECRET',
      message: 'API Key is loaded, but API Secret is missing for approval checksum generation.',
    });
  }

  return {
    duplicateKeyAndSecret,
    keyInfo,
    secretInfo,
    diagnostics,
  };
}

