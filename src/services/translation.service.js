import crypto from 'node:crypto';
import { prisma } from '../lib/prisma.js';
import { env } from '../config/env.js';
import { HTTP_STATUS } from '../config/constants.js';

export const TRANSLATABLE_FIELD_ALLOWLISTS = {
  landing_section: [
    'title',
    'heading',
    'eyebrow',
    'subtitle',
    'body',
    'primaryCtaLabel',
    'secondaryCtaLabel',
    'ctaLabel',
  ],
  product: [
    'name',
    'tagline',
    'description',
    'editorialQuote',
    'seoTitle',
    'seoDescription',
  ],
  category: [
    'name',
    'subtitle',
    'description',
    'seoTitle',
    'seoDescription',
  ],
  navigation: ['label', 'title', 'ctaText'],
  footer: ['certificationLine', 'atelierAddress', 'copyrightText'],
  static_page: ['title', 'subtitle', 'body'],
};

const MAX_TEXTS_PER_REQUEST = 30;
const MAX_CHARS_PER_TEXT = 5000;
const DEEPL_TIMEOUT_MS = 10000;

export function filterAllowlistedFields(resourceType, fields = {}) {
  const allowlist = TRANSLATABLE_FIELD_ALLOWLISTS[resourceType];
  if (!allowlist) {
    const err = new Error(`Unsupported translation resource type: ${resourceType}`);
    err.statusCode = HTTP_STATUS.BAD_REQUEST;
    err.errorCode = 'ERR_UNSUPPORTED_RESOURCE_TYPE';
    throw err;
  }

  const filtered = {};
  for (const key of allowlist) {
    const val = fields[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      filtered[key] = val.trim().slice(0, MAX_CHARS_PER_TEXT);
    }
  }
  return filtered;
}

export function computeTranslatableSourceHash(resourceType, fields = {}) {
  const filtered = filterAllowlistedFields(resourceType, fields);
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(filtered))
    .digest('hex');
}

export class DeepLProvider {
  constructor({
    apiKey = env.DEEPL_API_KEY,
    baseUrl = env.DEEPL_API_BASE_URL,
    fetchImpl = globalThis.fetch,
  } = {}) {
    this.apiKey = apiKey;
    this.baseUrl = (baseUrl || 'https://api-free.deepl.com').replace(/\/+$/, '');
    this.fetchImpl = fetchImpl;
  }

  async translateTexts(texts, { sourceLang = 'EN', targetLang = 'IT' } = {}) {
    if (!this.apiKey) {
      const err = new Error('Translation provider is not configured on the server.');
      err.statusCode = HTTP_STATUS.SERVICE_UNAVAILABLE;
      err.errorCode = 'ERR_TRANSLATION_NOT_CONFIGURED';
      throw err;
    }

    if (!Array.isArray(texts) || texts.length === 0) {
      return [];
    }

    if (texts.length > MAX_TEXTS_PER_REQUEST) {
      const err = new Error(`Too many fields in a single translation request (max ${MAX_TEXTS_PER_REQUEST}).`);
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      err.errorCode = 'ERR_TRANSLATION_BATCH_LIMIT';
      throw err;
    }

    let response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/v2/translate`, {
        method: 'POST',
        headers: {
          Authorization: `DeepL-Auth-Key ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          text: texts,
          source_lang: sourceLang,
          target_lang: targetLang,
        }),
        signal: AbortSignal.timeout(DEEPL_TIMEOUT_MS),
      });
    } catch (networkErr) {
      const err = new Error('Translation provider request timed out or failed.');
      err.statusCode = 502;
      err.errorCode = 'ERR_TRANSLATION_PROVIDER_UNAVAILABLE';
      throw err;
    }

    if (response.status === 456) {
      const err = new Error('DeepL translation quota has been exhausted.');
      err.statusCode = 429;
      err.errorCode = 'ERR_TRANSLATION_QUOTA_EXCEEDED';
      throw err;
    }

    if (response.status === 429) {
      const err = new Error('DeepL rate limit exceeded. Please try again shortly.');
      err.statusCode = 429;
      err.errorCode = 'ERR_TRANSLATION_RATE_LIMITED';
      throw err;
    }

    if (response.status === 401 || response.status === 403) {
      const err = new Error('Translation provider authentication failed.');
      err.statusCode = 502;
      err.errorCode = 'ERR_TRANSLATION_AUTH_FAILED';
      throw err;
    }

    if (!response.ok) {
      const err = new Error(`Translation provider returned HTTP ${response.status}.`);
      err.statusCode = 502;
      err.errorCode = 'ERR_TRANSLATION_PROVIDER_ERROR';
      throw err;
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      const err = new Error('Translation provider returned malformed JSON.');
      err.statusCode = 502;
      err.errorCode = 'ERR_TRANSLATION_MALFORMED_RESPONSE';
      throw err;
    }

    if (!payload || !Array.isArray(payload.translations) || payload.translations.length !== texts.length) {
      const err = new Error('Translation provider returned an unexpected response shape.');
      err.statusCode = 502;
      err.errorCode = 'ERR_TRANSLATION_MALFORMED_RESPONSE';
      throw err;
    }

    return payload.translations.map((t) => (typeof t?.text === 'string' ? t.text : ''));
  }
}

export const TranslationService = {
  async generateItalianPreview(
    { resourceType, fields, sourceLang = 'en', targetLang = 'it' },
    provider = new DeepLProvider()
  ) {
    if (String(sourceLang).toLowerCase() !== 'en' || String(targetLang).toLowerCase() !== 'it') {
      const err = new Error('Only English (en) to Italian (it) translation is supported.');
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      err.errorCode = 'ERR_UNSUPPORTED_LANGUAGE_PAIR';
      throw err;
    }

    if (env.TRANSLATION_PROVIDER !== 'deepl') {
      const err = new Error(`Unsupported translation provider: ${env.TRANSLATION_PROVIDER}`);
      err.statusCode = HTTP_STATUS.SERVICE_UNAVAILABLE;
      err.errorCode = 'ERR_TRANSLATION_PROVIDER_UNSUPPORTED';
      throw err;
    }

    const filtered = filterAllowlistedFields(resourceType, fields);
    const keys = Object.keys(filtered);
    if (keys.length === 0) {
      return {
        resourceType,
        sourceLang: 'en',
        targetLang: 'it',
        provider: 'deepl',
        sourceHash: computeTranslatableSourceHash(resourceType, fields),
        translatedFields: {},
      };
    }

    const values = keys.map((k) => filtered[k]);
    const translatedValues = await provider.translateTexts(values, {
      sourceLang: 'EN',
      targetLang: 'IT',
    });

    const translatedFields = {};
    keys.forEach((k, idx) => {
      translatedFields[k] = translatedValues[idx];
    });

    return {
      resourceType,
      sourceLang: 'en',
      targetLang: 'it',
      provider: 'deepl',
      sourceHash: computeTranslatableSourceHash(resourceType, fields),
      translatedFields,
    };
  },

  async saveProductTranslationIt(productId, itContent) {
    const existing = await prisma.product.findUnique({
      where: { id: productId },
      select: {
        id: true,
        name: true,
        tagline: true,
        description: true,
        editorialQuote: true,
        seoTitle: true,
        seoDescription: true,
      },
    });
    if (!existing) {
      const err = new Error('Product not found');
      err.statusCode = HTTP_STATUS.NOT_FOUND;
      err.errorCode = 'ERR_PRODUCT_NOT_FOUND';
      throw err;
    }

    const itSourceHash = computeTranslatableSourceHash('product', existing);
    return prisma.product.update({
      where: { id: productId },
      data: {
        translationsIt: itContent,
        itSourceHash,
      },
      select: {
        id: true,
        translationsIt: true,
        itSourceHash: true,
        updatedAt: true,
      },
    });
  },

  async saveCategoryTranslationIt(categoryId, itContent) {
    const existing = await prisma.category.findUnique({
      where: { id: categoryId },
      select: {
        id: true,
        name: true,
        subtitle: true,
        description: true,
        seoTitle: true,
        seoDescription: true,
      },
    });
    if (!existing) {
      const err = new Error('Category not found');
      err.statusCode = HTTP_STATUS.NOT_FOUND;
      err.errorCode = 'ERR_CATEGORY_NOT_FOUND';
      throw err;
    }

    const itSourceHash = computeTranslatableSourceHash('category', existing);
    return prisma.category.update({
      where: { id: categoryId },
      data: {
        translationsIt: itContent,
        itSourceHash,
      },
      select: {
        id: true,
        translationsIt: true,
        itSourceHash: true,
        updatedAt: true,
      },
    });
  },
};
