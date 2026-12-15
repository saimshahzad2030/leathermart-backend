import rateLimit from 'express-rate-limit';
import { ApiResponse } from '../utils/apiResponse.js';

export const apiRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 1000, // Limit each IP to 1000 requests per 15 minutes
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    return ApiResponse.error(res, {
      message: 'Too many requests from this IP address, please try again later.',
      errorCode: 'ERR_RATE_LIMIT_EXCEEDED',
      statusCode: 429,
    });
  },
});

export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20, // 20 attempts per 15 minutes for auth endpoints
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    return ApiResponse.error(res, {
      message: 'Too many login attempts. Please try again after 15 minutes.',
      errorCode: 'ERR_AUTH_RATE_LIMIT',
      statusCode: 429,
    });
  },
});

export const contactRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // Max 10 contact submissions per 15 minutes per IP
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    return ApiResponse.error(res, {
      message: 'Too many contact inquiries received from this IP address. Please try again after a few minutes.',
      errorCode: 'ERR_CONTACT_RATE_LIMIT',
      statusCode: 429,
    });
  },
});

const DEFAULT_TRANSLATION_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const DEFAULT_TRANSLATION_MAX = Number(process.env.TRANSLATION_RATE_LIMIT_MAX) || 250;

/**
 * Dedicated rate limiter for authenticated DeepL translation generation.
 * Sized to support legitimate bounded-concurrency bulk catalog translations
 * while still protecting DeepL quota from abuse.
 */
export function createTranslationRateLimiter({
  windowMs = DEFAULT_TRANSLATION_WINDOW_MS,
  max = DEFAULT_TRANSLATION_MAX,
} = {}) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => (req.user?.id ? `admin:${req.user.id}` : req.ip || 'anonymous'),
    validate: { ip: false },
    handler: (req, res) => {
      const retryAfterSec = Math.max(1, Math.ceil(windowMs / 1000));
      res.set('Retry-After', String(retryAfterSec));
      return ApiResponse.error(res, {
        message: 'Translation rate limit exceeded. Please wait a moment and retry failed items.',
        errorCode: 'ERR_TRANSLATION_RATE_LIMIT',
        statusCode: 429,
      });
    },
  });
}

export const translationRateLimiter = createTranslationRateLimiter();
