import test from 'node:test';
import assert from 'node:assert/strict';
import { LandingPageService } from '../src/services/landingPage.service.js';
import { prisma } from '../src/lib/prisma.js';

function createInMemoryStore() {
  const rows = new Map();
  let seq = 1;

  const originals = {
    findMany: prisma.landingPageSection.findMany,
    findUnique: prisma.landingPageSection.findUnique,
    create: prisma.landingPageSection.create,
    update: prisma.landingPageSection.update,
    delete: prisma.landingPageSection.delete,
    $transaction: prisma.$transaction,
  };

  prisma.landingPageSection.findMany = async ({ where = {}, orderBy, select } = {}) => {
    let list = Array.from(rows.values());
    if (where.isPublished !== undefined) list = list.filter((r) => r.isPublished === where.isPublished);
    if (where.isVisible !== undefined) list = list.filter((r) => r.isVisible === where.isVisible);
    if (where.sectionType?.in) list = list.filter((r) => where.sectionType.in.includes(r.sectionType));
    if (where.id?.in) list = list.filter((r) => where.id.in.includes(r.id));
    list.sort((a, b) => a.sortOrder - b.sortOrder);
    if (select) {
      return list.map((r) => {
        const out = {};
        for (const k of Object.keys(select)) if (select[k]) out[k] = r[k];
        return out;
      });
    }
    return list;
  };

  prisma.landingPageSection.findUnique = async ({ where }) => {
    if (where.id) return rows.get(where.id) || null;
    if (where.sectionKey) {
      return Array.from(rows.values()).find((r) => r.sectionKey === where.sectionKey) || null;
    }
    return null;
  };

  prisma.landingPageSection.create = async ({ data }) => {
    const id = `00000000-0000-4000-8000-00000000000${seq++}`;
    const row = {
      id,
      version: 1,
      publishedContent: null,
      draftTranslationsIt: null,
      publishedTranslationsIt: null,
      itSourceHash: null,
      publishedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    };
    rows.set(id, row);
    return row;
  };

  prisma.landingPageSection.update = async ({ where, data }) => {
    const existing = rows.get(where.id);
    const updated = { ...existing, ...data, updatedAt: new Date() };
    rows.set(where.id, updated);
    return updated;
  };

  prisma.landingPageSection.delete = async ({ where }) => {
    const existing = rows.get(where.id);
    rows.delete(where.id);
    return existing;
  };

  prisma.$transaction = async (ops) => Promise.all(ops);

  return {
    restore() {
      prisma.landingPageSection.findMany = originals.findMany;
      prisma.landingPageSection.findUnique = originals.findUnique;
      prisma.landingPageSection.create = originals.create;
      prisma.landingPageSection.update = originals.update;
      prisma.landingPageSection.delete = originals.delete;
      prisma.$transaction = originals.$transaction;
    },
  };
}

test('LandingPageService CRUD, publication isolation, visibility, and delete guard', async () => {
  const store = createInMemoryStore();
  try {
    // Reject invalid URL scheme
    await assert.rejects(
      () =>
        LandingPageService.createSection({
          sectionKey: 'hero',
          sectionType: 'hero',
          title: 'Hero',
          draftContent: { title: 'Test', primaryCtaHref: 'javascript:alert(1)' },
        }),
      { statusCode: 400 }
    );

    // Create valid section
    const created = await LandingPageService.createSection({
      sectionKey: 'hero',
      sectionType: 'hero',
      title: 'Main Hero',
      sortOrder: 1,
      isVisible: true,
      draftContent: { title: 'Italian Leather', primaryCtaHref: '/shop' },
    });
    assert.equal(created.isPublished, false);

    // Duplicate key rejected
    await assert.rejects(
      () =>
        LandingPageService.createSection({
          sectionKey: 'hero',
          sectionType: 'hero',
          title: 'Dup',
          draftContent: { title: 'Dup' },
        }),
      { statusCode: 409 }
    );

    // Draft is not public
    const pubBefore = await LandingPageService.getPublicHomepage('en');
    assert.equal(pubBefore.sections.length, 0);

    // Publish makes it public with strict DTO
    await LandingPageService.publishSection(created.id);
    const pubAfter = await LandingPageService.getPublicHomepage('en');
    assert.equal(pubAfter.sections.length, 1);
    assert.equal(pubAfter.sections[0].content.title, 'Italian Leather');
    assert.equal('draftContent' in pubAfter.sections[0], false);

    // Updating draft does not mutate published content
    await LandingPageService.updateSectionDraft(created.id, {
      draftContent: { title: 'Updated Draft Title', primaryCtaHref: '/shop' },
    });
    const pubStillOld = await LandingPageService.getPublicHomepage('en');
    assert.equal(pubStillOld.sections[0].content.title, 'Italian Leather');

    // Cannot delete published section
    await assert.rejects(() => LandingPageService.deleteSection(created.id), { statusCode: 409 });

    // Unpublish removes public content while preserving draft
    await LandingPageService.unpublishSection(created.id);
    const pubUnpub = await LandingPageService.getPublicHomepage('en');
    assert.equal(pubUnpub.sections.length, 0);
    const adminRec = await LandingPageService.getSectionByIdAdmin(created.id);
    assert.equal(adminRec.draftContent.title, 'Updated Draft Title');

    // Now delete succeeds
    const del = await LandingPageService.deleteSection(created.id);
    assert.equal(del.deleted, true);
  } finally {
    store.restore();
  }
});

test('LandingPageService EN/IT localization, stale detection, and unsupported locale rejection', async () => {
  const store = createInMemoryStore();
  try {
    const sec = await LandingPageService.createSection({
      sectionKey: 'editorial-story',
      sectionType: 'editorial_story',
      title: 'Editorial',
      draftContent: { heading: 'Our Story', body: 'Handcrafted in Italy.' },
    });

    // Save IT translation
    await LandingPageService.updateSectionTranslationIt(sec.id, { heading: 'La Nostra Storia' });
    let admin = await LandingPageService.getSectionByIdAdmin(sec.id);
    assert.equal(admin.translationStatus.hasIt, true);
    assert.equal(admin.translationStatus.isItStale, false);

    // Publish and check IT fallback for missing body
    await LandingPageService.publishSection(sec.id);
    const pubIt = await LandingPageService.getPublicHomepage('it');
    assert.equal(pubIt.locale, 'it');
    assert.equal(pubIt.translationAvailable, true);
    assert.equal(pubIt.sections[0].content.heading, 'La Nostra Storia');
    assert.equal(pubIt.sections[0].content.body, 'Handcrafted in Italy.');

    // Editing EN marks IT stale without overwriting IT
    await LandingPageService.updateSectionDraft(sec.id, {
      draftContent: { heading: 'Our Heritage', body: 'Handcrafted in Milan.' },
    });
    admin = await LandingPageService.getSectionByIdAdmin(sec.id);
    assert.equal(admin.translationStatus.isItStale, true);
    assert.equal(admin.draftTranslationsIt.heading, 'La Nostra Storia');

    // Unsupported locale rejected
    await assert.rejects(() => LandingPageService.getPublicHomepage('de'), { statusCode: 400 });
  } finally {
    store.restore();
  }
});

test('LandingPageService reorder validates duplicate and missing IDs', async () => {
  const store = createInMemoryStore();
  try {
    const s1 = await LandingPageService.createSection({
      sectionKey: 'hero',
      sectionType: 'hero',
      title: 'Hero',
      sortOrder: 1,
      draftContent: { title: 'Hero' },
    });
    const s2 = await LandingPageService.createSection({
      sectionKey: 'trust-section',
      sectionType: 'trust_section',
      title: 'Trust',
      sortOrder: 2,
      draftContent: { perks: [{ title: 'Free Shipping', description: 'Worldwide' }] },
    });

    await assert.rejects(
      () => LandingPageService.reorderSections([{ id: s1.id, sortOrder: 1 }, { id: s1.id, sortOrder: 2 }]),
      { statusCode: 400 }
    );

    await assert.rejects(
      () => LandingPageService.reorderSections([{ id: '00000000-0000-4000-8000-000000000099', sortOrder: 1 }]),
      { statusCode: 404 }
    );

    const res = await LandingPageService.reorderSections([
      { id: s2.id, sortOrder: 0 },
      { id: s1.id, sortOrder: 1 },
    ]);
    assert.equal(res.reordered, 2);
  } finally {
    store.restore();
  }
});

import {
  safeUrlSchema,
  landingSectionIdParamSchema,
} from '../src/validators/landingPage.validator.js';

test('Phase 2C hardening: protocol-relative URLs, Italian partial validation, and UUID param validation', async () => {
  assert.equal(safeUrlSchema.safeParse('//evil.com').success, false);
  assert.equal(safeUrlSchema.safeParse('/shop').success, true);
  assert.equal(safeUrlSchema.safeParse('https://auraadorn.com/shop').success, true);

  assert.equal(landingSectionIdParamSchema.safeParse({ id: 'not-a-uuid' }).success, false);
  assert.equal(landingSectionIdParamSchema.safeParse({ id: '11111111-1111-4111-8111-111111111111' }).success, true);

  const store = createInMemoryStore();
  try {
    const sec = await LandingPageService.createSection({
      sectionKey: 'hero',
      sectionType: 'hero',
      title: 'Hero',
      draftContent: { title: 'Hero Title', primaryCtaHref: '/shop' },
    });

    await assert.rejects(
      () => LandingPageService.updateSectionTranslationIt(sec.id, { primaryCtaHref: 'javascript:alert(1)' }),
      { statusCode: 400 }
    );

    const updated = await LandingPageService.updateSectionTranslationIt(sec.id, { title: 'Titolo Hero' });
    assert.equal(updated.draftTranslationsIt.title, 'Titolo Hero');
  } finally {
    store.restore();
  }
});
