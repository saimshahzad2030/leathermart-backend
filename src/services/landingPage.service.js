import crypto from 'node:crypto';
import { prisma } from '../lib/prisma.js';
import { HTTP_STATUS } from '../config/constants.js';
import {
  LANDING_SECTION_TYPES,
  validateSectionContent,
  validatePartialSectionContent,
} from '../validators/landingPage.validator.js';

function hashContent(content) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(content ?? {}))
    .digest('hex');
}

function mergeLocalizedContent(enContent, itContent, locale) {
  if (locale !== 'it' || !itContent || typeof itContent !== 'object') {
    return enContent || {};
  }
  const merged = { ...(enContent || {}) };
  for (const [key, val] of Object.entries(itContent)) {
    if (val !== undefined && val !== null && val !== '') {
      merged[key] = val;
    }
  }
  return merged;
}

function toPublicSectionDto(section, locale) {
  const enContent = section.publishedContent || {};
  const itContent = section.publishedTranslationsIt || null;
  const content = mergeLocalizedContent(enContent, itContent, locale);
  return {
    sectionKey: section.sectionKey,
    sectionType: section.sectionType,
    sortOrder: section.sortOrder,
    content,
    publishedAt: section.publishedAt,
    version: section.version,
  };
}

function computeHasUnpublishedChanges(s) {
  if (!s?.isPublished) return false;
  if (!s.publishedContent) return true;
  if (hashContent(s.draftContent) !== hashContent(s.publishedContent)) return true;
  if (s.draftTranslationsIt && hashContent(s.draftTranslationsIt) !== hashContent(s.publishedTranslationsIt)) {
    return true;
  }
  return false;
}

function toAdminSectionDetail(section) {
  return {
    ...section,
    hasUnpublishedChanges: computeHasUnpublishedChanges(section),
    translationStatus: {
      hasIt: Boolean(section.draftTranslationsIt && Object.keys(section.draftTranslationsIt).length > 0),
      isItStale: Boolean(
        section.draftTranslationsIt &&
          section.itSourceHash &&
          section.itSourceHash !== section.draftSourceHash
      ),
    },
  };
}

export const LandingPageService = {
  async listSectionsAdmin() {
    const sections = await prisma.landingPageSection.findMany({
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return sections.map((s) => ({
      id: s.id,
      sectionKey: s.sectionKey,
      sectionType: s.sectionType,
      title: s.title,
      sortOrder: s.sortOrder,
      isVisible: s.isVisible,
      isPublished: s.isPublished,
      hasUnpublishedChanges: computeHasUnpublishedChanges(s),
      version: s.version,
      publishedAt: s.publishedAt,
      updatedAt: s.updatedAt,
      translationStatus: {
        hasIt: Boolean(s.draftTranslationsIt && Object.keys(s.draftTranslationsIt).length > 0),
        isItStale: Boolean(s.draftTranslationsIt && s.itSourceHash && s.itSourceHash !== s.draftSourceHash),
      },
    }));
  },

  async getSectionByIdAdmin(id) {
    const section = await prisma.landingPageSection.findUnique({ where: { id } });
    if (!section) {
      const err = new Error('Landing page section not found');
      err.statusCode = HTTP_STATUS.NOT_FOUND;
      err.errorCode = 'ERR_SECTION_NOT_FOUND';
      throw err;
    }
    return toAdminSectionDetail(section);
  },

  async createSection(data) {
    const validated = validateSectionContent(data.sectionType, data.draftContent);
    if (!validated.success) {
      const err = new Error(validated.error);
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      err.errorCode = 'ERR_INVALID_SECTION_CONTENT';
      throw err;
    }

    const existing = await prisma.landingPageSection.findUnique({
      where: { sectionKey: data.sectionKey },
    });
    if (existing) {
      const err = new Error(`Section with key '${data.sectionKey}' already exists`);
      err.statusCode = HTTP_STATUS.CONFLICT;
      err.errorCode = 'ERR_DUPLICATE_SECTION_KEY';
      throw err;
    }

    const existingType = await prisma.landingPageSection.findFirst({
      where: { sectionType: data.sectionType },
    });
    if (existingType) {
      const err = new Error(`Section type '${data.sectionType}' already exists`);
      err.statusCode = HTTP_STATUS.CONFLICT;
      err.errorCode = 'ERR_DUPLICATE_SECTION_TYPE';
      throw err;
    }

    const draftSourceHash = hashContent(validated.data);
    return prisma.landingPageSection.create({
      data: {
        sectionKey: data.sectionKey,
        sectionType: data.sectionType,
        title: data.title,
        sortOrder: data.sortOrder ?? 0,
        isVisible: data.isVisible ?? true,
        isPublished: false,
        draftContent: validated.data,
        draftSourceHash,
      },
    });
  },

  async updateSectionDraft(id, data) {
    const existing = await this.getSectionByIdAdmin(id);
    const updateData = {};

    if (data.title !== undefined) updateData.title = data.title;
    if (data.sortOrder !== undefined) updateData.sortOrder = data.sortOrder;
    if (data.isVisible !== undefined) updateData.isVisible = data.isVisible;

    if (data.draftContent !== undefined) {
      const validated = validateSectionContent(existing.sectionType, data.draftContent);
      if (!validated.success) {
        const err = new Error(validated.error);
        err.statusCode = HTTP_STATUS.BAD_REQUEST;
        err.errorCode = 'ERR_INVALID_SECTION_CONTENT';
        throw err;
      }
      updateData.draftContent = validated.data;
      updateData.draftSourceHash = hashContent(validated.data);
      updateData.version = existing.version + 1;
    }

    const updated = await prisma.landingPageSection.update({
      where: { id },
      data: updateData,
    });
    return toAdminSectionDetail(updated);
  },

  async updateSectionTranslationIt(id, itContent) {
    const existing = await this.getSectionByIdAdmin(id);
    const validated = validatePartialSectionContent(existing.sectionType, itContent);
    if (!validated.success) {
      const err = new Error(`Invalid Italian translation: ${validated.error}`);
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      err.errorCode = 'ERR_INVALID_TRANSLATION_CONTENT';
      throw err;
    }
    const updated = await prisma.landingPageSection.update({
      where: { id },
      data: {
        draftTranslationsIt: validated.data,
        itSourceHash: existing.draftSourceHash || hashContent(existing.draftContent),
      },
    });
    return toAdminSectionDetail(updated);
  },

  async publishSection(id) {
    const existing = await this.getSectionByIdAdmin(id);
    const validated = validateSectionContent(existing.sectionType, existing.draftContent);
    if (!validated.success) {
      const err = new Error(`Cannot publish invalid draft: ${validated.error}`);
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      err.errorCode = 'ERR_INVALID_SECTION_CONTENT';
      throw err;
    }

    const updated = await prisma.landingPageSection.update({
      where: { id },
      data: {
        isPublished: true,
        publishedContent: validated.data,
        publishedTranslationsIt: existing.draftTranslationsIt ?? existing.publishedTranslationsIt,
        publishedAt: new Date(),
        version: existing.version + 1,
      },
    });
    return toAdminSectionDetail(updated);
  },

  async unpublishSection(id) {
    await this.getSectionByIdAdmin(id);
    const updated = await prisma.landingPageSection.update({
      where: { id },
      data: {
        isPublished: false,
      },
    });
    return toAdminSectionDetail(updated);
  },

  async deleteSection(id) {
    const existing = await this.getSectionByIdAdmin(id);
    if (existing.isPublished) {
      const err = new Error('Cannot delete a published section. Unpublish it first.');
      err.statusCode = HTTP_STATUS.CONFLICT;
      err.errorCode = 'ERR_SECTION_PUBLISHED';
      throw err;
    }
    await prisma.landingPageSection.delete({ where: { id } });
    return { deleted: true, id };
  },

  async reorderSections(items) {
    const ids = items.map((i) => i.id);
    if (new Set(ids).size !== ids.length) {
      const err = new Error('Duplicate section IDs are not allowed in reorder payload');
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      err.errorCode = 'ERR_DUPLICATE_IDS';
      throw err;
    }

    const existing = await prisma.landingPageSection.findMany({
      where: { id: { in: ids } },
      select: { id: true },
    });
    if (existing.length !== ids.length) {
      const err = new Error('One or more section IDs do not exist');
      err.statusCode = HTTP_STATUS.NOT_FOUND;
      err.errorCode = 'ERR_SECTION_NOT_FOUND';
      throw err;
    }

    await prisma.$transaction(
      items.map((item) =>
        prisma.landingPageSection.update({
          where: { id: item.id },
          data: { sortOrder: item.sortOrder },
        })
      )
    );
    return { reordered: items.length };
  },

  async getPreviewAdmin(id, locale = 'en') {
    const normLocale = String(locale || 'en').toLowerCase().trim();
    if (normLocale !== 'en' && normLocale !== 'it') {
      const err = new Error(`Unsupported locale '${locale}'. Supported locales: en, it.`);
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      err.errorCode = 'ERR_UNSUPPORTED_LOCALE';
      throw err;
    }
    const section = await this.getSectionByIdAdmin(id);
    return {
      sectionKey: section.sectionKey,
      sectionType: section.sectionType,
      title: section.title,
      isVisible: section.isVisible,
      isPublished: section.isPublished,
      locale: normLocale,
      content: mergeLocalizedContent(section.draftContent, section.draftTranslationsIt, normLocale),
    };
  },

  async getPublicHomepage(locale = 'en') {
    const normLocale = String(locale || 'en').toLowerCase().trim();
    if (normLocale !== 'en' && normLocale !== 'it') {
      const err = new Error(`Unsupported locale '${locale}'. Supported locales: en, it.`);
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      err.errorCode = 'ERR_UNSUPPORTED_LOCALE';
      throw err;
    }

    const sections = await prisma.landingPageSection.findMany({
      where: {
        isPublished: true,
        isVisible: true,
        sectionType: { in: LANDING_SECTION_TYPES },
      },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });

    const publicSections = sections.map((s) => toPublicSectionDto(s, normLocale));
    const hasIt = sections.some(
      (s) => s.publishedTranslationsIt && Object.keys(s.publishedTranslationsIt).length > 0
    );

    return {
      locale: normLocale,
      translationAvailable: normLocale === 'en' ? true : hasIt,
      sections: publicSections,
    };
  },
};
