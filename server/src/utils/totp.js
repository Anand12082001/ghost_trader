import crypto from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/**
 * Decodes an RFC 4648 Base32 secret string into a raw Buffer.
 */
export function decodeBase32(input) {
  if (!input || typeof input !== 'string') {
    throw new Error('TOTP secret must be a non-empty Base32 string');
  }

  const cleaned = input.toUpperCase().replace(/[\s=-]+/g, '');
  if (!cleaned || /[^A-Z2-7]/.test(cleaned)) {
    throw new Error('Invalid Base32 TOTP secret (expected characters A-Z and 2-7)');
  }

  let bits = 0;
  let value = 0;
  const bytes = [];

  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    value = (value << 5) | idx;
    bits += 5;

    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(bytes);
}

/**
 * Generates an RFC 6238 HMAC-SHA1 TOTP code from a Base32 secret.
 */
export function generateTotp(
  secretBase32,
  { timeStepSeconds = 30, digits = 6, timestampMs = Date.now() } = {}
) {
  const key = decodeBase32(secretBase32);
  const epochSeconds = Math.floor(timestampMs / 1000);
  const counter = Math.floor(epochSeconds / timeStepSeconds);

  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter), 0);

  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const mod = 10 ** digits;
  const code = String(binary % mod).padStart(digits, '0');
  const remainingSeconds = timeStepSeconds - (epochSeconds % timeStepSeconds);

  return { code, remainingSeconds, period: timeStepSeconds };
}

/**
 * Computes Groww's SHA-256(secret + timestamp) checksum for API Key & Secret approval flow.
 */
export function generateApprovalChecksum(apiSecret, timestampSeconds) {
  if (!apiSecret || typeof apiSecret !== 'string') {
    throw new Error('API Secret is required to generate checksum');
  }
  return crypto
    .createHash('sha256')
    .update(`${apiSecret.trim()}${String(timestampSeconds)}`, 'utf8')
    .digest('hex');
}

