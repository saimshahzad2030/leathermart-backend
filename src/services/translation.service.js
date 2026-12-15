import crypto from 'node:crypto';
import { prisma } from '../lib/prisma.js';
import { env } from '../config/env.js';
import { HTTP_STATUS } from '../config/constants.js';
import { ProductService } from './product.service.js';

export const TRANSLATABLE_FIELD_ALLOWLISTS = {
  landing_section: [
    'title',
    'heading',
    'eyebrow',
    'subtitle',
    'subheading',
    'description',
    'calloutHeading',
    'calloutDesc',
    'quote',
    'body',
    'body1',
    'body2',
    'caption',
    'macroDetail',
    'imageEyebrow',
    'imageTitle',
    'imageCaption',
    'grainImageAlt',
    'anatomyTitle',
    'specsTitle',
    'anatomyDesc',
    'specsDescription',
    'primaryCtaLabel',
    'secondaryCtaLabel',
    'ctaLabel',
    'specs',
    'features',
    'pillars',
    'perks',
    'looks',
  ],
  product: [
    'name',
    'tagline',
    'description',
    'editorialQuote',
    'seoTitle',
    'seoDescription',
    'leatherType',
    'hardware',
    'lining',
    'modelInfo',
    'specifications',
    'careInstructions',
  ],
  category: [
    'name',
    'subtitle',
    'description',
    'seoTitle',
    'seoDescription',
  ],
  policy: ['name', 'description', 'bulletPoints'],
  navigation: [
    'name',
    'label',
    'title',
    'description',
    'ctaText',
    'ctaLabel',
    'departmentLabel',
    'groups',
    'featured',
  ],
  footer: [
    'brandDescription',
    'infoHeading',
    'certificationLine',
    'atelierAddress',
    'copyrightText',
    'infoLinks',
  ],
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
    } else if (
      (key === 'specifications' || key === 'careInstructions' || key === 'bulletPoints') &&
      Array.isArray(val) &&
      val.length > 0
    ) {
      const items = val
        .filter((item) => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim().slice(0, MAX_CHARS_PER_TEXT));
      if (items.length > 0) {
        filtered[key] = items;
      }
    } else if (key === 'features' && Array.isArray(val) && val.length > 0) {
      if (val.some((item) => typeof item === 'string')) {
        const items = val
          .filter((item) => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim().slice(0, MAX_CHARS_PER_TEXT));
        if (items.length > 0) {
          filtered.features = items;
        }
      } else {
        const items = val
          .filter((item) => item && typeof item === 'object')
          .map((item) => ({
            ...(typeof item?.title === 'string' && item.title.trim()
              ? { title: item.title.trim().slice(0, MAX_CHARS_PER_TEXT) }
              : {}),
            ...(typeof item?.description === 'string' && item.description.trim()
              ? { description: item.description.trim().slice(0, MAX_CHARS_PER_TEXT) }
              : {}),
          }));
        if (items.some((obj) => Object.keys(obj).length > 0)) {
          filtered.features = items;
        }
      }
    } else if (key === 'specs' && Array.isArray(val) && val.length > 0) {
      filtered.specs = val.map((item) => ({
        ...(typeof item?.label === 'string' && item.label.trim()
          ? { label: item.label.trim().slice(0, MAX_CHARS_PER_TEXT) }
          : {}),
        ...(typeof item?.value === 'string' && item.value.trim()
          ? { value: item.value.trim().slice(0, MAX_CHARS_PER_TEXT) }
          : {}),
      }));
    } else if ((key === 'pillars' || key === 'perks') && Array.isArray(val) && val.length > 0) {
      filtered[key] = val.map((item) => ({
        ...(typeof item?.title === 'string' && item.title.trim() ? { title: item.title.trim().slice(0, MAX_CHARS_PER_TEXT) } : {}),
        ...(typeof item?.description === 'string' && item.description.trim()
          ? { description: item.description.trim().slice(0, MAX_CHARS_PER_TEXT) }
          : {}),
        ...(key === 'pillars' && typeof item?.detail === 'string' && item.detail.trim()
          ? { detail: item.detail.trim().slice(0, MAX_CHARS_PER_TEXT) }
          : {}),
        ...(key === 'perks' && typeof item?.subtext === 'string' && item.subtext.trim()
          ? { subtext: item.subtext.trim().slice(0, MAX_CHARS_PER_TEXT) }
          : {}),
      }));
    } else if (key === 'looks' && Array.isArray(val) && val.length > 0) {
      filtered.looks = val.map((item) => ({
        ...(typeof item?.caption === 'string' && item.caption.trim()
          ? { caption: item.caption.trim().slice(0, MAX_CHARS_PER_TEXT) }
          : {}),
        ...(typeof item?.alt === 'string' && item.alt.trim()
          ? { alt: item.alt.trim().slice(0, MAX_CHARS_PER_TEXT) }
          : {}),
      }));
    } else if (key === 'groups' && Array.isArray(val) && val.length > 0) {
      const groups = val
        .filter((g) => g && typeof g === 'object')
        .map((g) => ({
          ...(typeof g.id === 'string' && g.id.trim() ? { id: g.id.trim() } : {}),
          ...(typeof g.title === 'string' && g.title.trim()
            ? { title: g.title.trim().slice(0, MAX_CHARS_PER_TEXT) }
            : {}),
          items: Array.isArray(g.items)
            ? g.items
                .filter((it) => it && typeof it === 'object' && typeof it.label === 'string' && it.label.trim())
                .map((it) => ({
                  ...(typeof it.id === 'string' && it.id.trim() ? { id: it.id.trim() } : {}),
                  label: it.label.trim().slice(0, MAX_CHARS_PER_TEXT),
                }))
            : [],
        }));
      if (groups.length > 0) {
        filtered.groups = groups;
      }
    } else if (key === 'featured' && val && typeof val === 'object' && !Array.isArray(val)) {
      const feat = {
        ...(typeof val.title === 'string' && val.title.trim()
          ? { title: val.title.trim().slice(0, MAX_CHARS_PER_TEXT) }
          : {}),
        ...(typeof val.description === 'string' && val.description.trim()
          ? { description: val.description.trim().slice(0, MAX_CHARS_PER_TEXT) }
          : {}),
        ...(typeof val.ctaText === 'string' && val.ctaText.trim()
          ? { ctaText: val.ctaText.trim().slice(0, MAX_CHARS_PER_TEXT) }
          : {}),
      };
      if (Object.keys(feat).length > 0) {
        filtered.featured = feat;
      }
    } else if (key === 'infoLinks' && Array.isArray(val) && val.length > 0) {
      const links = val
        .filter((l) => l && typeof l === 'object' && typeof l.label === 'string' && l.label.trim())
        .map((l) => ({
          ...(typeof l.key === 'string' && l.key.trim() ? { key: l.key.trim() } : {}),
          label: l.label.trim().slice(0, MAX_CHARS_PER_TEXT),
        }));
      if (links.length > 0) {
        filtered.infoLinks = links;
      }
    }
  }
  return filtered;
}

export function computeNavigationSourceHash(source = {}) {
  const canonical = {
    name: typeof source.name === 'string' ? source.name.trim() : '',
    ctaText: typeof source.ctaText === 'string' ? source.ctaText.trim() : '',
    departmentLabel: typeof source.departmentLabel === 'string' ? source.departmentLabel.trim() : '',
    groups: Array.isArray(source.groups)
      ? source.groups.map((g) => ({
          id: typeof g?.id === 'string' ? g.id.trim() : '',
          title: typeof g?.title === 'string' ? g.title.trim() : '',
          items: Array.isArray(g?.items)
            ? g.items.map((it) => ({
                id: typeof it?.id === 'string' ? it.id.trim() : '',
                label: typeof it?.label === 'string' ? it.label.trim() : '',
              }))
            : [],
        }))
      : [],
    featured: source.featured && typeof source.featured === 'object'
      ? {
          title: typeof source.featured.title === 'string' ? source.featured.title.trim() : '',
          description: typeof source.featured.description === 'string' ? source.featured.description.trim() : '',
          ctaText: typeof source.featured.ctaText === 'string' ? source.featured.ctaText.trim() : '',
        }
      : null,
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export function computeFooterSourceHash(source = {}) {
  const canonical = {
    brandDescription: typeof source.brandDescription === 'string' ? source.brandDescription.trim() : '',
    infoHeading: typeof source.infoHeading === 'string' ? source.infoHeading.trim() : '',
    certificationLine: typeof source.certificationLine === 'string' ? source.certificationLine.trim() : '',
    atelierAddress: typeof source.atelierAddress === 'string' ? source.atelierAddress.trim() : '',
    copyrightText: typeof source.copyrightText === 'string' ? source.copyrightText.trim() : '',
    infoLinks: Array.isArray(source.infoLinks)
      ? source.infoLinks.map((l) => ({
          key: typeof l?.key === 'string' ? l.key.trim() : (typeof l?.href === 'string' ? l.href.trim() : ''),
          label: typeof l?.label === 'string' ? l.label.trim() : '',
        }))
      : [],
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export function computeTranslatableSourceHash(resourceType, fields = {}) {
  if (resourceType === 'navigation' && (Array.isArray(fields?.groups) || fields?.featured !== undefined)) {
    return computeNavigationSourceHash(fields);
  }
  if (resourceType === 'footer' && Array.isArray(fields?.infoLinks)) {
    return computeFooterSourceHash(fields);
  }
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

    const flatTexts = [];
    const mapping = [];
    for (const k of keys) {
      if (
        (k === 'features' || k === 'specifications' || k === 'careInstructions' || k === 'bulletPoints') &&
        Array.isArray(filtered[k]) &&
        typeof filtered[k][0] === 'string'
      ) {
        const start = flatTexts.length;
        flatTexts.push(...filtered[k]);
        mapping.push({ key: k, kind: 'stringArray', start, length: filtered[k].length });
      } else if (
        (k === 'pillars' || k === 'perks' || k === 'looks' || k === 'specs' || k === 'features') &&
        Array.isArray(filtered[k])
      ) {
        const itemMappings = filtered[k].map((obj, idx) => {
          const origObj = Array.isArray(fields[k]) ? fields[k][idx] || {} : {};
          const sub = {};
          for (const subKey of Object.keys(obj)) {
            sub[subKey] = flatTexts.length;
            flatTexts.push(obj[subKey]);
          }
          return { sub, origObj };
        });
        mapping.push({ key: k, kind: 'objectArray', itemMappings });
      } else if (k === 'groups' && Array.isArray(filtered[k])) {
        const groupMappings = filtered[k].map((grp) => {
          const titleIdx = grp.title ? flatTexts.length : null;
          if (grp.title) flatTexts.push(grp.title);
          const itemMappings = (grp.items || []).map((it) => {
            const idx = flatTexts.length;
            flatTexts.push(it.label);
            return { id: it.id, index: idx };
          });
          return { id: grp.id, titleIdx, itemMappings };
        });
        mapping.push({ key: k, kind: 'navGroups', groupMappings });
      } else if (k === 'featured' && filtered[k] && typeof filtered[k] === 'object') {
        const sub = {};
        for (const subKey of Object.keys(filtered[k])) {
          sub[subKey] = flatTexts.length;
          flatTexts.push(filtered[k][subKey]);
        }
        mapping.push({ key: k, kind: 'navFeatured', sub });
      } else if (k === 'infoLinks' && Array.isArray(filtered[k])) {
        const linkMappings = filtered[k].map((l) => {
          const idx = flatTexts.length;
          flatTexts.push(l.label);
          return { key: l.key, index: idx };
        });
        mapping.push({ key: k, kind: 'footerInfoLinks', linkMappings });
      } else {
        mapping.push({ key: k, kind: 'string', index: flatTexts.length });
        flatTexts.push(filtered[k]);
      }
    }

    const translatedValues = [];
    for (let offset = 0; offset < flatTexts.length; offset += MAX_TEXTS_PER_REQUEST) {
      const chunk = flatTexts.slice(offset, offset + MAX_TEXTS_PER_REQUEST);
      const translatedChunk = await provider.translateTexts(chunk, { sourceLang: 'EN', targetLang: 'IT' });
      translatedValues.push(...translatedChunk);
    }

    const translatedFields = {};
    for (const m of mapping) {
      if (m.kind === 'stringArray') {
        translatedFields[m.key] = translatedValues.slice(m.start, m.start + m.length);
      } else if (m.kind === 'objectArray') {
        translatedFields[m.key] = m.itemMappings.map(({ sub, origObj }) => {
          const out = { ...origObj };
          for (const [subKey, idx] of Object.entries(sub)) {
            out[subKey] = translatedValues[idx];
          }
          return out;
        });
      } else if (m.kind === 'navGroups') {
        translatedFields.groups = m.groupMappings.map((g) => ({
          ...(g.id ? { id: g.id } : {}),
          ...(g.titleIdx !== null ? { title: translatedValues[g.titleIdx] } : {}),
          items: g.itemMappings.map((it) => ({
            ...(it.id ? { id: it.id } : {}),
            label: translatedValues[it.index],
          })),
        }));
      } else if (m.kind === 'navFeatured') {
        const out = {};
        for (const [subKey, idx] of Object.entries(m.sub)) {
          out[subKey] = translatedValues[idx];
        }
        translatedFields.featured = out;
      } else if (m.kind === 'footerInfoLinks') {
        translatedFields.infoLinks = m.linkMappings.map((l) => ({
          ...(l.key ? { key: l.key } : {}),
          label: translatedValues[l.index],
        }));
      } else {
        translatedFields[m.key] = translatedValues[m.index];
      }
    }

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
        slug: true,
        name: true,
        tagline: true,
        description: true,
        editorialQuote: true,
        seoTitle: true,
        seoDescription: true,
        leatherType: true,
        hardware: true,
        lining: true,
        modelInfo: true,
        specifications: true,
        careInstructions: true,
      },
    });
    if (!existing) {
      const err = new Error('Product not found');
      err.statusCode = HTTP_STATUS.NOT_FOUND;
      err.errorCode = 'ERR_PRODUCT_NOT_FOUND';
      throw err;
    }

    const itSourceHash = computeTranslatableSourceHash('product', existing);
    const updated = await prisma.product.update({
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
    ProductService.invalidateProductCache(existing.slug);
    return updated;
  },

  async saveCategoryTranslationIt(categoryId, itContent) {
    const existing = await prisma.category.findUnique({
      where: { id: categoryId },
      select: {
        id: true,
        slug: true,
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

  async saveNavigationTranslationIt(menuId, itContent, { overwrite = false } = {}) {
    const existing = await prisma.navigationMenu.findUnique({
      where: { id: menuId },
      select: {
        id: true,
        slug: true,
        name: true,
        payload: true,
        sections: {
          orderBy: { sortOrder: 'asc' },
          select: {
            id: true,
            title: true,
            items: {
              orderBy: { sortOrder: 'asc' },
              select: { id: true, label: true },
            },
          },
        },
        features: {
          orderBy: { sortOrder: 'asc' },
          select: { id: true, title: true, description: true, ctaText: true },
        },
      },
    });
    if (!existing) {
      const err = new Error('Navigation menu not found');
      err.statusCode = HTTP_STATUS.NOT_FOUND;
      err.errorCode = 'ERR_MENU_NOT_FOUND';
      throw err;
    }

    const currentPayload = existing.payload && typeof existing.payload === 'object' ? existing.payload : {};
    if (currentPayload.translations_it && !overwrite) {
      const err = new Error('Existing Italian navigation translation would be overwritten. Pass overwrite: true to confirm.');
      err.statusCode = HTTP_STATUS.CONFLICT;
      err.errorCode = 'ERR_TRANSLATION_OVERWRITE_REQUIRED';
      throw err;
    }

    const firstFeature = (existing.features || [])[0] || null;
    const itSourceHash = computeNavigationSourceHash({
      name: currentPayload.name || existing.name || '',
      ctaText: currentPayload.bottomCta?.label || '',
      departmentLabel: currentPayload.footerIdentity?.departmentLabel || '',
      groups: (existing.sections || []).map((s) => ({
        id: s.id,
        title: s.title || '',
        items: (s.items || []).map((it) => ({ id: it.id, label: it.label || '' })),
      })),
      featured: firstFeature
        ? {
            title: firstFeature.title || '',
            description: firstFeature.description || '',
            ctaText: firstFeature.ctaText || '',
          }
        : null,
    });

    const updatedPayload = {
      ...currentPayload,
      translations_it: itContent,
      it_source_hash: itSourceHash,
    };

    const updated = await prisma.navigationMenu.update({
      where: { id: menuId },
      data: { payload: updatedPayload },
      select: { id: true, menuKey: true, payload: true, updatedAt: true },
    });

    return {
      id: updated.id,
      menuKey: updated.menuKey,
      translations_it: updated.payload.translations_it,
      it_source_hash: updated.payload.it_source_hash,
      updatedAt: updated.updatedAt,
    };
  },

  async saveFooterTranslationIt(itContent, { overwrite = false } = {}) {
    const existing = await prisma.siteSetting.findFirst({
      select: { id: true, footer: true },
    });
    if (!existing) {
      const err = new Error('Site settings not found');
      err.statusCode = HTTP_STATUS.NOT_FOUND;
      err.errorCode = 'ERR_SETTINGS_NOT_FOUND';
      throw err;
    }

    const currentFooter = existing.footer && typeof existing.footer === 'object' ? existing.footer : {};
    if (currentFooter.translations_it && !overwrite) {
      const err = new Error('Existing Italian footer translation would be overwritten. Pass overwrite: true to confirm.');
      err.statusCode = HTTP_STATUS.CONFLICT;
      err.errorCode = 'ERR_TRANSLATION_OVERWRITE_REQUIRED';
      throw err;
    }

    const infoCol = Array.isArray(currentFooter.columns)
      ? currentFooter.columns.find((c) => /^information$/i.test((c?.title || '').trim()))
      : null;
    const itSourceHash = computeFooterSourceHash({
      brandDescription: currentFooter.brandDescription || '',
      infoHeading: currentFooter.infoHeading || '',
      certificationLine: currentFooter.certificationLine || '',
      atelierAddress: currentFooter.atelierAddress || '',
      copyrightText: currentFooter.copyrightText || '',
      infoLinks: Array.isArray(infoCol?.links)
        ? infoCol.links.map((l) => ({ key: l?.href || '', label: l?.label || '' }))
        : [],
    });

    const updatedFooter = {
      ...currentFooter,
      translations_it: itContent,
      it_source_hash: itSourceHash,
    };

    const updated = await prisma.siteSetting.update({
      where: { id: existing.id },
      data: { footer: updatedFooter },
      select: { id: true, footer: true, updatedAt: true },
    });

    return {
      id: updated.id,
      translations_it: updated.footer.translations_it,
      it_source_hash: updated.footer.it_source_hash,
      updatedAt: updated.updatedAt,
    };
  },

  /**
   * Automatically translates changed/missing English navigation fields to Italian
   * after a menu, section, item, or feature save, while preserving existing manual
   * Italian translations for unchanged fields. Never throws on DeepL failure.
   */
  async syncMenuItalianTranslation(menuId, { changedHints = 'auto' } = {}) {
    try {
      const existing = await prisma.navigationMenu.findUnique({
        where: { id: menuId },
        select: {
          id: true,
          name: true,
          payload: true,
          sections: {
            orderBy: { sortOrder: 'asc' },
            select: {
              id: true,
              title: true,
              items: {
                orderBy: { sortOrder: 'asc' },
                select: { id: true, label: true },
              },
            },
          },
          features: {
            orderBy: { sortOrder: 'asc' },
            select: { id: true, title: true, description: true, ctaText: true },
          },
        },
      });
      if (!existing) {
        return { synced: false, skipped: true, failed: false };
      }

      const currentPayload =
        existing.payload && typeof existing.payload === 'object' ? existing.payload : {};
      const prevIt =
        currentPayload.translations_it && typeof currentPayload.translations_it === 'object'
          ? currentPayload.translations_it
          : null;
      const prevHash =
        typeof currentPayload.it_source_hash === 'string' ? currentPayload.it_source_hash : null;

      const menuName = currentPayload.name || existing.name || '';
      const bottomCtaLabel = currentPayload.bottomCta?.label || '';
      const footerDeptLabel = currentPayload.footerIdentity?.departmentLabel || '';
      const firstFeature = (existing.features || [])[0] || null;

      const source = {
        name: menuName,
        ctaText: bottomCtaLabel,
        departmentLabel: footerDeptLabel,
        groups: (existing.sections || []).map((s) => ({
          id: s.id,
          title: s.title || '',
          items: (s.items || []).map((it) => ({ id: it.id, label: it.label || '' })),
        })),
        featured: firstFeature
          ? {
              title: firstFeature.title || '',
              description: firstFeature.description || '',
              ctaText: firstFeature.ctaText || '',
            }
          : null,
      };
      const nextHash = computeNavigationSourceHash(source);

      if (prevIt && prevHash === nextHash) {
        return { synced: false, skipped: true, failed: false, it_source_hash: nextHash };
      }

      const isFull = !prevIt || changedHints === 'all';
      const hintObj = changedHints && typeof changedHints === 'object' ? changedHints : {};
      const menuFieldHints = Array.isArray(hintObj.menuFields) ? new Set(hintObj.menuFields) : null;
      const sectionHints = Array.isArray(hintObj.sectionIds) ? new Set(hintObj.sectionIds) : null;
      const itemHints = Array.isArray(hintObj.itemIds) ? new Set(hintObj.itemIds) : null;
      const featureChanged = Boolean(hintObj.featureChanged);

      const fieldsToTranslate = {};
      if (menuName.trim() && (isFull || !prevIt?.name || menuFieldHints?.has('name'))) {
        fieldsToTranslate.name = menuName.trim();
      }
      if (
        bottomCtaLabel.trim() &&
        (isFull || !prevIt?.bottomCtaLabel || menuFieldHints?.has('bottomCtaLabel'))
      ) {
        fieldsToTranslate.ctaLabel = bottomCtaLabel.trim();
      }
      if (
        footerDeptLabel.trim() &&
        (isFull || !prevIt?.footerDepartmentLabel || menuFieldHints?.has('footerDepartmentLabel'))
      ) {
        fieldsToTranslate.departmentLabel = footerDeptLabel.trim();
      }

      const groupsToTranslate = [];
      for (const s of existing.sections || []) {
        const prevGroup = prevIt?.groups?.[s.id] || {};
        const needTitle = Boolean(
          s.title?.trim() && (isFull || !prevGroup.title || sectionHints?.has(s.id))
        );
        const itemsToTranslate = [];
        for (const it of s.items || []) {
          if (it.label?.trim() && (isFull || !prevGroup.items?.[it.id] || itemHints?.has(it.id))) {
            itemsToTranslate.push({ id: it.id, label: it.label.trim() });
          }
        }
        if (needTitle || itemsToTranslate.length > 0) {
          groupsToTranslate.push({
            id: s.id,
            ...(needTitle ? { title: s.title.trim() } : {}),
            items: itemsToTranslate,
          });
        }
      }
      if (groupsToTranslate.length > 0) {
        fieldsToTranslate.groups = groupsToTranslate;
      }

      if (firstFeature) {
        const prevFeat = prevIt?.featured || {};
        const featReq = {};
        if (firstFeature.title?.trim() && (isFull || !prevFeat.title || featureChanged)) {
          featReq.title = firstFeature.title.trim();
        }
        if (
          firstFeature.description?.trim() &&
          (isFull || !prevFeat.description || featureChanged)
        ) {
          featReq.description = firstFeature.description.trim();
        }
        if (firstFeature.ctaText?.trim() && (isFull || !prevFeat.ctaText || featureChanged)) {
          featReq.ctaText = firstFeature.ctaText.trim();
        }
        if (Object.keys(featReq).length > 0) {
          fieldsToTranslate.featured = featReq;
        }
      }

      if (Object.keys(fieldsToTranslate).length === 0) {
        if (prevIt) {
          await prisma.navigationMenu.update({
            where: { id: menuId },
            data: { payload: { ...currentPayload, it_source_hash: nextHash } },
          });
        }
        return { synced: false, skipped: true, failed: false, it_source_hash: nextHash };
      }

      const preview = await this.generateItalianPreview({
        resourceType: 'navigation',
        sourceLang: 'en',
        targetLang: 'it',
        fields: fieldsToTranslate,
      });
      const tr = preview.translatedFields || {};

      const mergedIt = {
        ...(prevIt || {}),
        ...(typeof tr.name === 'string' && tr.name.trim() ? { name: tr.name.trim() } : {}),
        ...(typeof tr.ctaLabel === 'string' && tr.ctaLabel.trim()
          ? { bottomCtaLabel: tr.ctaLabel.trim() }
          : {}),
        ...(typeof tr.departmentLabel === 'string' && tr.departmentLabel.trim()
          ? { footerDepartmentLabel: tr.departmentLabel.trim() }
          : {}),
      };

      if (Array.isArray(tr.groups)) {
        const mergedGroups = { ...(prevIt?.groups || {}) };
        for (const g of tr.groups) {
          if (!g?.id) continue;
          const prevG = mergedGroups[g.id] || {};
          const nextItems = { ...(prevG.items || {}) };
          for (const it of g.items || []) {
            if (it?.id && typeof it.label === 'string' && it.label.trim()) {
              nextItems[it.id] = it.label.trim();
            }
          }
          mergedGroups[g.id] = {
            ...(prevG.title ? { title: prevG.title } : {}),
            ...(typeof g.title === 'string' && g.title.trim() ? { title: g.title.trim() } : {}),
            items: nextItems,
          };
        }
        mergedIt.groups = mergedGroups;
      }

      if (tr.featured && typeof tr.featured === 'object') {
        mergedIt.featured = {
          ...(prevIt?.featured || {}),
          ...(typeof tr.featured.title === 'string' && tr.featured.title.trim()
            ? { title: tr.featured.title.trim() }
            : {}),
          ...(typeof tr.featured.description === 'string' && tr.featured.description.trim()
            ? { description: tr.featured.description.trim() }
            : {}),
          ...(typeof tr.featured.ctaText === 'string' && tr.featured.ctaText.trim()
            ? { ctaText: tr.featured.ctaText.trim() }
            : {}),
        };
      }

      const updatedPayload = {
        ...currentPayload,
        translations_it: mergedIt,
        it_source_hash: nextHash,
      };
      await prisma.navigationMenu.update({
        where: { id: menuId },
        data: { payload: updatedPayload },
      });

      return {
        synced: true,
        skipped: false,
        failed: false,
        translations_it: mergedIt,
        it_source_hash: nextHash,
      };
    } catch (err) {
      return {
        synced: false,
        skipped: false,
        failed: true,
        error: err?.message || 'Automatic Italian navigation translation failed',
      };
    }
  },

  /**
   * Automatically translates changed/missing English footer fields to Italian
   * after footer settings save, preserving unchanged manual Italian translations.
   * Never throws on DeepL failure.
   */
  async syncFooterItalianTranslation({ changedFields = null } = {}) {
    try {
      const existing = await prisma.siteSetting.findFirst({
        select: { id: true, footer: true },
      });
      if (!existing) {
        return { synced: false, skipped: true, failed: false };
      }

      const currentFooter =
        existing.footer && typeof existing.footer === 'object' ? existing.footer : {};
      const prevIt =
        currentFooter.translations_it && typeof currentFooter.translations_it === 'object'
          ? currentFooter.translations_it
          : null;
      const prevHash =
        typeof currentFooter.it_source_hash === 'string' ? currentFooter.it_source_hash : null;

      const infoCol = Array.isArray(currentFooter.columns)
        ? currentFooter.columns.find((c) => /^information$/i.test((c?.title || '').trim()))
        : null;
      const infoLinks = Array.isArray(infoCol?.links)
        ? infoCol.links
            .filter((l) => l && typeof l.href === 'string' && l.href.trim() && typeof l.label === 'string' && l.label.trim())
            .map((l) => ({ key: l.href.trim(), label: l.label.trim() }))
        : [];

      const source = {
        brandDescription: currentFooter.brandDescription || '',
        infoHeading: currentFooter.infoHeading || '',
        certificationLine: currentFooter.certificationLine || '',
        atelierAddress: currentFooter.atelierAddress || '',
        copyrightText: currentFooter.copyrightText || '',
        infoLinks,
      };
      const nextHash = computeFooterSourceHash(source);

      if (prevIt && prevHash === nextHash) {
        return { synced: false, skipped: true, failed: false, it_source_hash: nextHash };
      }

      const changedSet = Array.isArray(changedFields) ? new Set(changedFields) : null;
      const isFull = !prevIt || !changedSet;
      const fieldsToTranslate = {};
      for (const key of [
        'brandDescription',
        'infoHeading',
        'certificationLine',
        'atelierAddress',
        'copyrightText',
      ]) {
        const val = typeof source[key] === 'string' ? source[key].trim() : '';
        if (val && (isFull || !prevIt?.[key] || changedSet?.has(key))) {
          fieldsToTranslate[key] = val;
        }
      }

      const linksToTranslate = infoLinks.filter(
        (l) => isFull || !prevIt?.infoLinks?.[l.key] || changedSet?.has(`infoLink:${l.key}`) || changedSet?.has('infoLinks')
      );
      if (linksToTranslate.length > 0) {
        fieldsToTranslate.infoLinks = linksToTranslate;
      }

      if (Object.keys(fieldsToTranslate).length === 0) {
        if (prevIt) {
          await prisma.siteSetting.update({
            where: { id: existing.id },
            data: { footer: { ...currentFooter, it_source_hash: nextHash } },
          });
        }
        return { synced: false, skipped: true, failed: false, it_source_hash: nextHash };
      }

      const preview = await this.generateItalianPreview({
        resourceType: 'footer',
        sourceLang: 'en',
        targetLang: 'it',
        fields: fieldsToTranslate,
      });
      const tr = preview.translatedFields || {};

      const mergedIt = {
        ...(prevIt || {}),
        ...(typeof tr.brandDescription === 'string' && tr.brandDescription.trim()
          ? { brandDescription: tr.brandDescription.trim() }
          : {}),
        ...(typeof tr.infoHeading === 'string' && tr.infoHeading.trim()
          ? { infoHeading: tr.infoHeading.trim() }
          : {}),
        ...(typeof tr.certificationLine === 'string' && tr.certificationLine.trim()
          ? { certificationLine: tr.certificationLine.trim() }
          : {}),
        ...(typeof tr.atelierAddress === 'string' && tr.atelierAddress.trim()
          ? { atelierAddress: tr.atelierAddress.trim() }
          : {}),
        ...(typeof tr.copyrightText === 'string' && tr.copyrightText.trim()
          ? { copyrightText: tr.copyrightText.trim() }
          : {}),
      };

      if (Array.isArray(tr.infoLinks)) {
        const mergedLinks = { ...(prevIt?.infoLinks || {}) };
        for (const l of tr.infoLinks) {
          if (l?.key && typeof l.label === 'string' && l.label.trim()) {
            mergedLinks[l.key] = l.label.trim();
          }
        }
        mergedIt.infoLinks = mergedLinks;
      }

      const updatedFooter = {
        ...currentFooter,
        translations_it: mergedIt,
        it_source_hash: nextHash,
      };
      await prisma.siteSetting.update({
        where: { id: existing.id },
        data: { footer: updatedFooter },
      });

      return {
        synced: true,
        skipped: false,
        failed: false,
        translations_it: mergedIt,
        it_source_hash: nextHash,
      };
    } catch (err) {
      return {
        synced: false,
        skipped: false,
        failed: true,
        error: err?.message || 'Automatic Italian footer translation failed',
      };
    }
  },
};
