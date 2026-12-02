import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

const TOKEN_PURPOSE = 'order_status_view';
const DEFAULT_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

/**
 * Derives a domain-separated HMAC-SHA256 signing key from JWT_SECRET
 * so order-status link tokens are cryptographically isolated from admin auth tokens.
 * @returns {Buffer}
 */
function getSigningKey() {
  return crypto
    .createHmac('sha256', env.JWT_SECRET)
    .update('auraadorn:order-status-link:v1')
    .digest();
}

/**
 * Generates a deterministic, expiring, order-scoped signed token for guest order status links
 * (used in post-commit webhook emails where the plaintext guest access token is not stored).
 *
 * Determinism: `iat` is anchored to persisted `order.createdAt` (or current UTC day boundary
 * if absent), so webhook retries produce an identical email payload for Resend idempotency.
 *
 * @param {Object} order
 * @param {Object} [options]
 * @param {number} [options.ttlSeconds=2592000] - Expiration window in seconds (default 30 days).
 * @returns {string|null}
 */
export function generateSignedOrderStatusToken(order, { ttlSeconds = DEFAULT_TTL_SECONDS } = {}) {
  if (!order || !order.id || !order.orderNumber) {
    return null;
  }

  let issuedAt;
  if (order.createdAt) {
    const parsed = new Date(order.createdAt).getTime();
    issuedAt = Number.isFinite(parsed)
      ? Math.floor(parsed / 1000)
      : Math.floor(Date.now() / 86400000) * 86400;
  } else {
    issuedAt = Math.floor(Date.now() / 86400000) * 86400;
  }

  const payload = {
    sub: String(order.id),
    orderNumber: String(order.orderNumber),
    purpose: TOKEN_PURPOSE,
    iat: issuedAt,
    exp: issuedAt + ttlSeconds,
  };

  if (typeof order.accessTokenHash === 'string' && order.accessTokenHash.length >= 16) {
    payload.ath = order.accessTokenHash.slice(0, 16);
  }

  return jwt.sign(payload, getSigningKey(), {
    algorithm: 'HS256',
    noTimestamp: true,
  });
}

/**
 * Verifies a signed expiring order-status link token against a specific persisted order.
 * Rejects expired tokens, wrong purpose, wrong orderId/orderNumber, or rotated accessTokenHash.
 *
 * @param {string} token
 * @param {Object} order
 * @returns {boolean}
 */
export function verifySignedOrderStatusToken(token, order) {
  if (!token || typeof token !== 'string' || !order || !order.id || !order.orderNumber) {
    return false;
  }

  // Fast reject non-JWT strings (e.g. standard 64-char hex raw tokens)
  if (token.split('.').length !== 3) {
    return false;
  }

  try {
    const decoded = jwt.verify(token, getSigningKey(), {
      algorithms: ['HS256'],
    });

    if (!decoded || typeof decoded !== 'object') return false;
    if (decoded.purpose !== TOKEN_PURPOSE) return false;
    if (decoded.sub !== String(order.id)) return false;
    if (decoded.orderNumber !== String(order.orderNumber)) return false;

    if (decoded.ath) {
      if (typeof order.accessTokenHash !== 'string' || !order.accessTokenHash.startsWith(decoded.ath)) {
        return false;
      }
    }

    return true;
  } catch {
    return false;
  }
}
