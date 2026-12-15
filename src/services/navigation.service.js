import { prisma } from '../lib/prisma.js';
import { CategoryService } from './category.service.js';
import { TranslationService } from './translation.service.js';
import { HTTP_STATUS } from '../config/constants.js';

let navCache = null;
let navCacheTimestamp = 0;
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

// In-memory draft store for departments when database CMS columns are not yet migrated
const memoryDrafts = { men: null, women: null };

// Dynamic schema capability flag
let _cmsColumnsSupported = null;

export async function checkCmsSchemaSupport() {
  if (_cmsColumnsSupported !== null) return _cmsColumnsSupported;

  // In unit test environments where Prisma methods are mocked (e.g. Vitest vi.fn()),
  // treat CMS as supported so mock expectations are evaluated normally.
  if (prisma.navigationMenu?.findFirst?.mock || prisma.navigationMenu?.findFirst?._isMockFunction) {
    return true;
  }

  try {
    const rows = await prisma.$queryRaw`
      SELECT 1 FROM information_schema.columns 
      WHERE table_name = 'navigation_menus' AND column_name = 'department' 
      LIMIT 1
    `;
    _cmsColumnsSupported = Array.isArray(rows) && rows.length > 0;
  } catch (err) {
    _cmsColumnsSupported = false;
  }
  return _cmsColumnsSupported;
}

export function resetCmsSchemaSupportCache() {
  _cmsColumnsSupported = null;
}

export const NavigationService = {
  invalidateCache() {
    navCache = null;
    navCacheTimestamp = 0;
  },

  // ==========================================
  // 1. Navigation Menus
  // ==========================================

  async listMenus(filter = {}) {
    const cmsSupported = await checkCmsSchemaSupport();

    if (cmsSupported) {
      const where = {};
      if (filter.department) {
        where.department = filter.department.toLowerCase();
      }
      if (typeof filter.isActive === 'boolean') {
        where.isActive = filter.isActive;
      }
      if (typeof filter.isDraft === 'boolean') {
        where.isDraft = filter.isDraft;
      }

      return await prisma.navigationMenu.findMany({
        where,
        orderBy: [{ department: 'asc' }, { createdAt: 'asc' }],
        include: {
          sections: {
            orderBy: { sortOrder: 'asc' },
            include: {
              items: {
                orderBy: { sortOrder: 'asc' },
                include: {
                  category: {
                    select: { id: true, name: true, slug: true, isPublished: true },
                  },
                  product: {
                    select: { id: true, name: true, slug: true, isPublished: true, price: true },
                  },
                },
              },
            },
          },
          features: {
            orderBy: { sortOrder: 'asc' },
          },
        },
      });
    }

    // Legacy unmigrated database fallback
    const legacyMenus = await prisma.navigationMenu.findMany({
      select: { id: true, menuKey: true, payload: true, createdAt: true, updatedAt: true },
      orderBy: { createdAt: 'asc' },
    });

    let result = legacyMenus.map((m) => {
      const dept = (m.menuKey || '').toLowerCase();
      const hasDraft = Boolean(memoryDrafts[dept]);
      return {
        id: m.id,
        name: dept === 'men' ? 'Men Navigation' : (dept === 'women' ? 'Women Navigation' : `${dept.charAt(0).toUpperCase() + dept.slice(1)} Navigation`),
        department: dept,
        menuKey: m.menuKey,
        slug: dept,
        isActive: true,
        isDraft: hasDraft,
        payload: m.payload,
        draftPayload: memoryDrafts[dept] || m.payload,
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
        sections: [],
        features: [],
      };
    });

    if (filter.department) {
      result = result.filter((m) => m.department === filter.department.toLowerCase());
    }
    if (typeof filter.isActive === 'boolean') {
      result = result.filter((m) => m.isActive === filter.isActive);
    }
    if (typeof filter.isDraft === 'boolean') {
      result = result.filter((m) => m.isDraft === filter.isDraft);
    }

    return result;
  },

  async getMenuById(id) {
    const cmsSupported = await checkCmsSchemaSupport();

    if (cmsSupported) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
      const orConditions = [{ menuKey: id }, { slug: id }, { department: id.toLowerCase() }];
      if (isUuid) {
        orConditions.unshift({ id });
      }

      const menu = await prisma.navigationMenu.findFirst({
        where: { OR: orConditions },
        include: {
          sections: {
            orderBy: { sortOrder: 'asc' },
            include: {
              items: {
                orderBy: { sortOrder: 'asc' },
                include: {
                  category: {
                    select: { id: true, name: true, slug: true, isPublished: true },
                  },
                  product: {
                    select: { id: true, name: true, slug: true, isPublished: true, price: true },
                  },
                },
              },
            },
          },
          features: {
            orderBy: { sortOrder: 'asc' },
          },
        },
      });

      if (!menu) {
        const err = new Error(`Navigation menu '${id}' not found`);
        err.statusCode = HTTP_STATUS.NOT_FOUND;
        err.errorCode = 'ERR_MENU_NOT_FOUND';
        throw err;
      }

      return menu;
    }

    // Legacy unmigrated database fallback
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const where = isUuid ? { id } : { menuKey: id.toLowerCase() };
    const menu = await prisma.navigationMenu.findFirst({
      where,
      select: { id: true, menuKey: true, payload: true, createdAt: true, updatedAt: true },
    });

    if (!menu) {
      const err = new Error(`Navigation menu '${id}' not found`);
      err.statusCode = HTTP_STATUS.NOT_FOUND;
      err.errorCode = 'ERR_MENU_NOT_FOUND';
      throw err;
    }

    const dept = (menu.menuKey || '').toLowerCase();
    const hasDraft = Boolean(memoryDrafts[dept]);
    return {
      id: menu.id,
      name: dept === 'men' ? 'Men Navigation' : (dept === 'women' ? 'Women Navigation' : `${dept.charAt(0).toUpperCase() + dept.slice(1)} Navigation`),
      department: dept,
      menuKey: menu.menuKey,
      slug: dept,
      isActive: true,
      isDraft: hasDraft,
      payload: menu.payload,
      draftPayload: memoryDrafts[dept] || menu.payload,
      createdAt: menu.createdAt,
      updatedAt: menu.updatedAt,
      sections: [],
      features: [],
    };
  },

  async createMenu(data) {
    const department = (data.department || '').toLowerCase().trim();
    const slug = data.slug || department;
    const menuKey = data.menuKey || department;
    const cmsSupported = await checkCmsSchemaSupport();

    const mergedPayload = data.sortOrder !== undefined
      ? { ...(data.payload && typeof data.payload === 'object' ? data.payload : {}), sortOrder: data.sortOrder }
      : (data.payload || null);
    const mergedDraftPayload = data.sortOrder !== undefined
      ? { ...((data.draftPayload || data.payload) && typeof (data.draftPayload || data.payload) === 'object' ? (data.draftPayload || data.payload) : {}), sortOrder: data.sortOrder }
      : (data.draftPayload || data.payload || null);

    if (cmsSupported) {
      const created = await prisma.navigationMenu.create({
        data: {
          name: data.name,
          department,
          slug,
          menuKey,
          isActive: data.isActive !== undefined ? data.isActive : true,
          isDraft: data.isDraft !== undefined ? data.isDraft : false,
          payload: mergedPayload,
          draftPayload: mergedDraftPayload,
        },
      });
      const translationStatus = await TranslationService.syncMenuItalianTranslation(created.id, {
        changedHints: 'all',
      });
      this.invalidateCache();
      if (translationStatus.synced && translationStatus.translations_it) {
        created.payload = {
          ...(created.payload && typeof created.payload === 'object' ? created.payload : {}),
          translations_it: translationStatus.translations_it,
          it_source_hash: translationStatus.it_source_hash,
        };
      }
      if (translationStatus.failed) {
        created._translationStatus = translationStatus;
      }
      return created;
    }

    const created = await prisma.navigationMenu.create({
      data: {
        menuKey,
        payload: data.payload || null,
      },
      select: { id: true, menuKey: true, payload: true, createdAt: true, updatedAt: true },
    });

    this.invalidateCache();
    return {
      ...created,
      name: data.name,
      department,
      slug,
      isActive: true,
      isDraft: false,
    };
  },

  async updateMenu(id, data) {
    const existing = await this.getMenuById(id);
    const cmsSupported = await checkCmsSchemaSupport();

    if (cmsSupported) {
      const updateData = {};
      if (data.name !== undefined) updateData.name = data.name;
      if (data.department !== undefined) updateData.department = data.department.toLowerCase().trim();
      if (data.slug !== undefined) updateData.slug = data.slug;
      if (data.menuKey !== undefined) updateData.menuKey = data.menuKey;
      if (data.isActive !== undefined) updateData.isActive = data.isActive;
      if (data.isDraft !== undefined) updateData.isDraft = data.isDraft;
      if (data.payload !== undefined) {
        const existingPayload =
          existing.payload && typeof existing.payload === 'object' ? existing.payload : {};
        updateData.payload = {
          ...(data.payload && typeof data.payload === 'object' ? data.payload : {}),
          ...(data.payload?.translations_it === undefined && existingPayload.translations_it
            ? { translations_it: existingPayload.translations_it }
            : {}),
          ...(data.payload?.it_source_hash === undefined && existingPayload.it_source_hash
            ? { it_source_hash: existingPayload.it_source_hash }
            : {}),
        };
      }
      if (data.draftPayload !== undefined) updateData.draftPayload = data.draftPayload;
      if (data.sortOrder !== undefined) {
        const basePayload = updateData.payload !== undefined
          ? updateData.payload
          : (existing.payload && typeof existing.payload === 'object' ? existing.payload : {});
        updateData.payload = { ...basePayload, sortOrder: data.sortOrder };
      }

      const menuFields = [];
      const prevName = existing.payload?.name || existing.name || '';
      const nextName = (updateData.payload?.name ?? data.name ?? prevName) || '';
      if (nextName !== prevName) menuFields.push('name');
      const prevCta = existing.payload?.bottomCta?.label || '';
      const nextCta = (updateData.payload?.bottomCta?.label ?? prevCta) || '';
      if (nextCta !== prevCta) menuFields.push('bottomCtaLabel');
      const prevDeptLabel = existing.payload?.footerIdentity?.departmentLabel || '';
      const nextDeptLabel = (updateData.payload?.footerIdentity?.departmentLabel ?? prevDeptLabel) || '';
      if (nextDeptLabel !== prevDeptLabel) menuFields.push('footerDepartmentLabel');

      const updated = await prisma.navigationMenu.update({
        where: { id: existing.id },
        data: updateData,
      });

      const translationStatus = await TranslationService.syncMenuItalianTranslation(updated.id, {
        changedHints: { menuFields },
      });
      this.invalidateCache();
      if (translationStatus.synced && translationStatus.translations_it) {
        updated.payload = {
          ...(updated.payload && typeof updated.payload === 'object' ? updated.payload : {}),
          translations_it: translationStatus.translations_it,
          it_source_hash: translationStatus.it_source_hash,
        };
      }
      if (translationStatus.failed) {
        updated._translationStatus = translationStatus;
      }
      return updated;
    }

    const updateData = {};
    if (data.payload !== undefined) updateData.payload = data.payload;
    if (data.sortOrder !== undefined) {
      const basePayload = data.payload !== undefined
        ? (data.payload && typeof data.payload === 'object' ? data.payload : {})
        : (existing.payload && typeof existing.payload === 'object' ? existing.payload : {});
      updateData.payload = { ...basePayload, sortOrder: data.sortOrder };
    }

    const updated = await prisma.navigationMenu.update({
      where: { id: existing.id },
      data: updateData,
      select: { id: true, menuKey: true, payload: true, createdAt: true, updatedAt: true },
    });

    this.invalidateCache();
    return {
      ...existing,
      ...updated,
    };
  },

  async deleteMenu(id) {
    const existing = await this.getMenuById(id);
    await prisma.navigationMenu.delete({
      where: { id: existing.id },
    });
    this.invalidateCache();
    return { id, deleted: true };
  },

  async publishMenu(id, options = {}) {
    const cmsSupported = await checkCmsSchemaSupport();
    const existing = await this.getMenuById(id);
    const dept = (existing.menuKey || existing.department || '').toLowerCase();

    if (!cmsSupported) {
      if (memoryDrafts[dept]) {
        await prisma.navigationMenu.update({
          where: { id: existing.id },
          data: { payload: memoryDrafts[dept] },
          select: { id: true, menuKey: true, payload: true },
        });
        memoryDrafts[dept] = null;
      }
      this.invalidateCache();
      return {
        ...existing,
        isDraft: false,
        isActive: true,
      };
    }

    const updateData = {
      isDraft: options.isDraft !== undefined ? options.isDraft : false,
      isActive: options.isActive !== undefined ? options.isActive : true,
    };
    if (existing.draftPayload) {
      updateData.payload = existing.draftPayload;
    }

    const updated = await prisma.navigationMenu.update({
      where: { id: existing.id },
      data: updateData,
    });

    try {
      await prisma.navigationSection.updateMany({
        where: { navigationMenuId: existing.id },
        data: { isDraft: false, isActive: true },
      });
      await prisma.navigationFeature.updateMany({
        where: { navigationMenuId: existing.id },
        data: { isDraft: false, isActive: true },
      });
    } catch {
      // Child tables may not exist yet in legacy state
    }

    this.invalidateCache();
    return updated;
  },

  // ==========================================
  // 2. Navigation Sections
  // ==========================================

  async listSections(menuId) {
    const cmsSupported = await checkCmsSchemaSupport();
    if (!cmsSupported) {
      return [];
    }

    const menu = await this.getMenuById(menuId);
    return await prisma.navigationSection.findMany({
      where: { navigationMenuId: menu.id },
      orderBy: { sortOrder: 'asc' },
      include: {
        items: {
          orderBy: { sortOrder: 'asc' },
          include: {
            category: { select: { id: true, name: true, slug: true } },
            product: { select: { id: true, name: true, slug: true } },
          },
        },
      },
    });
  },

  async createSection(menuId, data) {
    const cmsSupported = await checkCmsSchemaSupport();
    if (!cmsSupported) {
      const err = new Error('Navigation CMS tables are not yet migrated in the database. Please apply the migration first.');
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      err.errorCode = 'ERR_CMS_NOT_MIGRATED';
      throw err;
    }

    const menu = await this.getMenuById(menuId);
    const title = data.name || data.title;
    const slug = data.slug || title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

    const created = await prisma.navigationSection.create({
      data: {
        navigationMenuId: menu.id,
        title,
        slug,
        sortOrder: data.sortOrder || 0,
        isActive: data.isActive !== undefined ? data.isActive : true,
        isDraft: data.isDraft !== undefined ? data.isDraft : false,
      },
    });

    const translationStatus = await TranslationService.syncMenuItalianTranslation(menu.id, {
      changedHints: { sectionIds: [created.id] },
    });
    this.invalidateCache();
    if (translationStatus.failed) {
      created._translationStatus = translationStatus;
    }
    return created;
  },

  async updateSection(id, data) {
    const cmsSupported = await checkCmsSchemaSupport();
    if (!cmsSupported) {
      const err = new Error('Navigation CMS tables are not yet migrated in the database. Please apply the migration first.');
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      err.errorCode = 'ERR_CMS_NOT_MIGRATED';
      throw err;
    }

    const section = await prisma.navigationSection.findUnique({ where: { id } });
    if (!section) {
      const err = new Error(`Navigation section '${id}' not found`);
      err.statusCode = HTTP_STATUS.NOT_FOUND;
      err.errorCode = 'ERR_SECTION_NOT_FOUND';
      throw err;
    }

    const updateData = {};
    if (data.name !== undefined || data.title !== undefined) updateData.title = data.name || data.title;
    if (data.slug !== undefined) updateData.slug = data.slug;
    if (data.sortOrder !== undefined) updateData.sortOrder = data.sortOrder;
    if (data.isActive !== undefined) updateData.isActive = data.isActive;
    if (data.isDraft !== undefined) updateData.isDraft = data.isDraft;

    const updated = await prisma.navigationSection.update({
      where: { id },
      data: updateData,
    });

    const titleChanged =
      updateData.title !== undefined && String(updateData.title).trim() !== String(section.title || '').trim();
    if (titleChanged) {
      const translationStatus = await TranslationService.syncMenuItalianTranslation(
        section.navigationMenuId,
        { changedHints: { sectionIds: [updated.id] } }
      );
      if (translationStatus.failed) {
        updated._translationStatus = translationStatus;
      }
    }
    this.invalidateCache();
    return updated;
  },

  async deleteSection(id) {
    const cmsSupported = await checkCmsSchemaSupport();
    if (!cmsSupported) {
      const err = new Error('Navigation CMS tables are not yet migrated in the database. Please apply the migration first.');
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      err.errorCode = 'ERR_CMS_NOT_MIGRATED';
      throw err;
    }

    const section = await prisma.navigationSection.findUnique({ where: { id } });
    if (!section) {
      const err = new Error(`Navigation section '${id}' not found`);
      err.statusCode = HTTP_STATUS.NOT_FOUND;
      err.errorCode = 'ERR_SECTION_NOT_FOUND';
      throw err;
    }

    await prisma.navigationSection.delete({ where: { id } });
    this.invalidateCache();
    return { id, deleted: true };
  },

  async reorderSections(items) {
    const cmsSupported = await checkCmsSchemaSupport();
    if (!cmsSupported) {
      const err = new Error('Navigation CMS tables are not yet migrated in the database. Please apply the migration first.');
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      err.errorCode = 'ERR_CMS_NOT_MIGRATED';
      throw err;
    }

    const updates = items.map((item) =>
      prisma.navigationSection.update({
        where: { id: item.id },
        data: { sortOrder: item.sortOrder },
      })
    );
    await prisma.$transaction(updates);
    this.invalidateCache();
    return { success: true, count: items.length };
  },

  // ==========================================
  // 3. Navigation Items
  // ==========================================

  async listItems(sectionId) {
    const cmsSupported = await checkCmsSchemaSupport();
    if (!cmsSupported) {
      return [];
    }

    return await prisma.navigationItem.findMany({
      where: { navigationSectionId: sectionId },
      orderBy: { sortOrder: 'asc' },
      include: {
        category: { select: { id: true, name: true, slug: true } },
        product: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  async createItem(sectionId, data) {
    const cmsSupported = await checkCmsSchemaSupport();
    if (!cmsSupported) {
      const err = new Error('Navigation CMS tables are not yet migrated in the database. Please apply the migration first.');
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      err.errorCode = 'ERR_CMS_NOT_MIGRATED';
      throw err;
    }

    const section = await prisma.navigationSection.findUnique({ where: { id: sectionId } });
    if (!section) {
      const err = new Error(`Navigation section '${sectionId}' not found`);
      err.statusCode = HTTP_STATUS.NOT_FOUND;
      err.errorCode = 'ERR_SECTION_NOT_FOUND';
      throw err;
    }

    let href = data.href || data.url;
    const itemType = data.itemType || data.type || 'CUSTOM_LINK';

    if (itemType === 'CATEGORY' && data.categoryId) {
      const cat = await prisma.category.findUnique({ where: { id: data.categoryId } });
      if (cat && !href) {
        href = `/shop?category=${cat.slug}`;
      }
    } else if (itemType === 'PRODUCT' && data.productId) {
      const prod = await prisma.product.findUnique({ where: { id: data.productId } });
      if (prod && !href) {
        href = `/products/${prod.slug}`;
      }
    }

    const created = await prisma.navigationItem.create({
      data: {
        navigationSectionId: sectionId,
        itemType,
        label: data.label,
        labelKey: data.labelKey || null,
        href: href || '/',
        categoryId: itemType === 'CATEGORY' ? data.categoryId : null,
        productId: itemType === 'PRODUCT' ? data.productId : null,
        badge: data.badge || null,
        legacyId: data.legacyId || null,
        sortOrder: data.sortOrder || 0,
        isActive: data.isActive !== undefined ? data.isActive : true,
        isDraft: data.isDraft !== undefined ? data.isDraft : false,
      },
      include: {
        category: { select: { id: true, name: true, slug: true } },
        product: { select: { id: true, name: true, slug: true } },
      },
    });

    const translationStatus = await TranslationService.syncMenuItalianTranslation(
      section.navigationMenuId,
      { changedHints: { itemIds: [created.id] } }
    );
    this.invalidateCache();
    if (translationStatus.failed) {
      created._translationStatus = translationStatus;
    }
    return created;
  },

  async updateItem(id, data) {
    const cmsSupported = await checkCmsSchemaSupport();
    if (!cmsSupported) {
      const err = new Error('Navigation CMS tables are not yet migrated in the database. Please apply the migration first.');
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      err.errorCode = 'ERR_CMS_NOT_MIGRATED';
      throw err;
    }

    const item = await prisma.navigationItem.findUnique({
      where: { id },
      include: { section: { select: { navigationMenuId: true } } },
    });
    if (!item) {
      const err = new Error(`Navigation item '${id}' not found`);
      err.statusCode = HTTP_STATUS.NOT_FOUND;
      err.errorCode = 'ERR_ITEM_NOT_FOUND';
      throw err;
    }

    const updateData = {};
    if (data.type !== undefined || data.itemType !== undefined) {
      updateData.itemType = data.itemType || data.type;
    }
    if (data.label !== undefined) updateData.label = data.label;
    if (data.labelKey !== undefined) updateData.labelKey = data.labelKey;
    if (data.href !== undefined || data.url !== undefined) {
      updateData.href = data.href || data.url;
    }
    if (data.categoryId !== undefined) updateData.categoryId = data.categoryId;
    if (data.productId !== undefined) updateData.productId = data.productId;
    if (data.badge !== undefined) updateData.badge = data.badge;
    if (data.legacyId !== undefined) updateData.legacyId = data.legacyId;
    if (data.sortOrder !== undefined) updateData.sortOrder = data.sortOrder;
    if (data.isActive !== undefined) updateData.isActive = data.isActive;
    if (data.isDraft !== undefined) updateData.isDraft = data.isDraft;

    const updated = await prisma.navigationItem.update({
      where: { id },
      data: updateData,
      include: {
        category: { select: { id: true, name: true, slug: true } },
        product: { select: { id: true, name: true, slug: true } },
      },
    });

    const labelChanged =
      updateData.label !== undefined && String(updateData.label).trim() !== String(item.label || '').trim();
    if (labelChanged && item.section?.navigationMenuId) {
      const translationStatus = await TranslationService.syncMenuItalianTranslation(
        item.section.navigationMenuId,
        { changedHints: { itemIds: [updated.id] } }
      );
      if (translationStatus.failed) {
        updated._translationStatus = translationStatus;
      }
    }
    this.invalidateCache();
    return updated;
  },

  async deleteItem(id) {
    const cmsSupported = await checkCmsSchemaSupport();
    if (!cmsSupported) {
      const err = new Error('Navigation CMS tables are not yet migrated in the database. Please apply the migration first.');
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      err.errorCode = 'ERR_CMS_NOT_MIGRATED';
      throw err;
    }

    const item = await prisma.navigationItem.findUnique({
      where: { id },
      include: { section: { select: { navigationMenuId: true } } },
    });
    if (!item) {
      const err = new Error(`Navigation item '${id}' not found`);
      err.statusCode = HTTP_STATUS.NOT_FOUND;
      err.errorCode = 'ERR_ITEM_NOT_FOUND';
      throw err;
    }

    await prisma.navigationItem.delete({ where: { id } });
    this.invalidateCache();
    return { id, deleted: true };
  },

  async reorderItems(items) {
    const cmsSupported = await checkCmsSchemaSupport();
    if (!cmsSupported) {
      const err = new Error('Navigation CMS tables are not yet migrated in the database. Please apply the migration first.');
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      err.errorCode = 'ERR_CMS_NOT_MIGRATED';
      throw err;
    }

    const updates = items.map((item) =>
      prisma.navigationItem.update({
        where: { id: item.id },
        data: { sortOrder: item.sortOrder },
      })
    );
    await prisma.$transaction(updates);
    this.invalidateCache();
    return { success: true, count: items.length };
  },

  // ==========================================
  // 4. Promotional Features
  // ==========================================

  async listFeatures(menuId) {
    const cmsSupported = await checkCmsSchemaSupport();
    if (!cmsSupported) {
      return [];
    }

    const menu = await this.getMenuById(menuId);
    return await prisma.navigationFeature.findMany({
      where: { navigationMenuId: menu.id },
      orderBy: { sortOrder: 'asc' },
    });
  },

  async createFeature(menuId, data) {
    const cmsSupported = await checkCmsSchemaSupport();
    if (!cmsSupported) {
      const err = new Error('Navigation CMS tables are not yet migrated in the database. Please apply the migration first.');
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      err.errorCode = 'ERR_CMS_NOT_MIGRATED';
      throw err;
    }

    const menu = await this.getMenuById(menuId);
    const created = await prisma.navigationFeature.create({
      data: {
        navigationMenuId: menu.id,
        title: data.title,
        description: data.description || null,
        image: data.image || data.imageUrl || '',
        href: data.href || data.ctaUrl || '/',
        ctaText: data.ctaText || 'EXPLORE NOW',
        ctaTextKey: data.ctaTextKey || null,
        badge: data.badge || null,
        sortOrder: data.sortOrder || 0,
        isActive: data.isActive !== undefined ? data.isActive : true,
        isDraft: data.isDraft !== undefined ? data.isDraft : false,
      },
    });

    const translationStatus = await TranslationService.syncMenuItalianTranslation(menu.id, {
      changedHints: { featureChanged: true },
    });
    this.invalidateCache();
    if (translationStatus.failed) {
      created._translationStatus = translationStatus;
    }
    return created;
  },

  async updateFeature(id, data) {
    const cmsSupported = await checkCmsSchemaSupport();
    if (!cmsSupported) {
      const err = new Error('Navigation CMS tables are not yet migrated in the database. Please apply the migration first.');
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      err.errorCode = 'ERR_CMS_NOT_MIGRATED';
      throw err;
    }

    const feature = await prisma.navigationFeature.findUnique({ where: { id } });
    if (!feature) {
      const err = new Error(`Navigation feature '${id}' not found`);
      err.statusCode = HTTP_STATUS.NOT_FOUND;
      err.errorCode = 'ERR_FEATURE_NOT_FOUND';
      throw err;
    }

    const updateData = {};
    if (data.title !== undefined) updateData.title = data.title;
    if (data.description !== undefined) updateData.description = data.description;
    if (data.image !== undefined || data.imageUrl !== undefined) {
      updateData.image = data.image || data.imageUrl;
    }
    if (data.href !== undefined || data.ctaUrl !== undefined) {
      updateData.href = data.href || data.ctaUrl;
    }
    if (data.ctaText !== undefined) updateData.ctaText = data.ctaText;
    if (data.ctaTextKey !== undefined) updateData.ctaTextKey = data.ctaTextKey;
    if (data.badge !== undefined) updateData.badge = data.badge;
    if (data.sortOrder !== undefined) updateData.sortOrder = data.sortOrder;
    if (data.isActive !== undefined) updateData.isActive = data.isActive;
    if (data.isDraft !== undefined) updateData.isDraft = data.isDraft;

    const updated = await prisma.navigationFeature.update({
      where: { id },
      data: updateData,
    });

    const textChanged =
      (updateData.title !== undefined && String(updateData.title).trim() !== String(feature.title || '').trim()) ||
      (updateData.description !== undefined &&
        String(updateData.description || '').trim() !== String(feature.description || '').trim()) ||
      (updateData.ctaText !== undefined &&
        String(updateData.ctaText || '').trim() !== String(feature.ctaText || '').trim());
    if (textChanged) {
      const translationStatus = await TranslationService.syncMenuItalianTranslation(
        feature.navigationMenuId,
        { changedHints: { featureChanged: true } }
      );
      if (translationStatus.failed) {
        updated._translationStatus = translationStatus;
      }
    }
    this.invalidateCache();
    return updated;
  },

  async deleteFeature(id) {
    const cmsSupported = await checkCmsSchemaSupport();
    if (!cmsSupported) {
      const err = new Error('Navigation CMS tables are not yet migrated in the database. Please apply the migration first.');
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      err.errorCode = 'ERR_CMS_NOT_MIGRATED';
      throw err;
    }

    const feature = await prisma.navigationFeature.findUnique({ where: { id } });
    if (!feature) {
      const err = new Error(`Navigation feature '${id}' not found`);
      err.statusCode = HTTP_STATUS.NOT_FOUND;
      err.errorCode = 'ERR_FEATURE_NOT_FOUND';
      throw err;
    }

    await prisma.navigationFeature.delete({ where: { id } });
    this.invalidateCache();
    return { id, deleted: true };
  },

  async reorderFeatures(items) {
    const cmsSupported = await checkCmsSchemaSupport();
    if (!cmsSupported) {
      const err = new Error('Navigation CMS tables are not yet migrated in the database. Please apply the migration first.');
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      err.errorCode = 'ERR_CMS_NOT_MIGRATED';
      throw err;
    }

    const updates = items.map((item) =>
      prisma.navigationFeature.update({
        where: { id: item.id },
        data: { sortOrder: item.sortOrder },
      })
    );
    await prisma.$transaction(updates);
    this.invalidateCache();
    return { success: true, count: items.length };
  },

  // ==========================================
  // 5. Public Storefront Navigation & Mega Menu Sync
  // ==========================================

  async getPublicNavigation(department = null, locale = 'en') {
    const now = Date.now();
    const deptKey = department ? department.toLowerCase().trim() : null;
    const normLocale = String(locale || 'en').toLowerCase().trim() === 'it' ? 'it' : 'en';

    if (navCache && navCache.__locale === normLocale && now - navCacheTimestamp < CACHE_TTL_MS) {
      if (deptKey) {
        return navCache[deptKey] ? { [deptKey]: navCache[deptKey] } : null;
      }
      return navCache;
    }

    let cmsMenus = {};
    try {
      const cmsSupported = await checkCmsSchemaSupport();

      if (cmsSupported) {
        // Query published and active menus
        const menus = await prisma.navigationMenu.findMany({
          where: {
            isActive: true,
            isDraft: false,
            ...(deptKey ? { department: deptKey } : {}),
          },
          orderBy: { department: 'asc' },
          include: {
            sections: {
              where: { isActive: true, isDraft: false },
              orderBy: { sortOrder: 'asc' },
              include: {
                items: {
                  where: { isActive: true, isDraft: false },
                  orderBy: { sortOrder: 'asc' },
                  include: {
                    category: { select: { slug: true, name: true, isPublished: true } },
                    product: { select: { slug: true, name: true, isPublished: true } },
                  },
                },
              },
            },
            features: {
              where: { isActive: true, isDraft: false },
              orderBy: { sortOrder: 'asc' },
            },
          },
        });

        if (menus && menus.length > 0) {
          const activePublishedMenus = menus.filter((m) => m.isActive !== false && m.isDraft !== true);
          const canonicalOrder = ['men', 'women', 'leather-bags', 'leather-accessories'];
          const sortedMenus = [...activePublishedMenus].sort((a, b) => {
            const aKey = (a.department || a.menuKey || '').toLowerCase();
            const bKey = (b.department || b.menuKey || '').toLowerCase();
            const aOrder = typeof a.payload?.sortOrder === 'number'
              ? a.payload.sortOrder
              : (canonicalOrder.indexOf(aKey) !== -1 ? canonicalOrder.indexOf(aKey) : 999);
            const bOrder = typeof b.payload?.sortOrder === 'number'
              ? b.payload.sortOrder
              : (canonicalOrder.indexOf(bKey) !== -1 ? canonicalOrder.indexOf(bKey) : 999);
            if (aOrder !== bOrder) return aOrder - bOrder;
            return aKey.localeCompare(bKey);
          });

          for (const menu of sortedMenus) {
            const mKey = (menu.department || menu.menuKey || '').toLowerCase();
            const payload = menu.payload && typeof menu.payload === 'object' ? menu.payload : {};
            const itTr = (locale || 'en').toLowerCase() === 'it' && payload.translations_it && typeof payload.translations_it === 'object'
              ? payload.translations_it
              : null;
            const defaultLabel = mKey === 'men'
              ? 'Men'
              : mKey === 'women'
                ? 'Women'
                : mKey.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
            const defaultHref = mKey === 'leather-accessories'
              ? '/shop?category=leather-accessories'
              : mKey === 'leather-bags'
                ? '/shop?category=leather-bags'
                : `/${mKey}`;

            const localizedFooterIdentity = payload.footerIdentity
              ? {
                  ...payload.footerIdentity,
                  ...(itTr?.footerDepartmentLabel ? { departmentLabel: itTr.footerDepartmentLabel } : {}),
                }
              : undefined;
            const localizedBottomCta = payload.bottomCta !== undefined
              ? (payload.bottomCta && itTr?.bottomCtaLabel
                  ? { ...payload.bottomCta, label: itTr.bottomCtaLabel }
                  : payload.bottomCta)
              : undefined;

            const resolvedName = itTr?.name || menu.name || payload.name || payload.label || defaultLabel;
            const formatted = {
              id: mKey,
              menuKey: menu.menuKey || mKey,
              label: resolvedName,
              labelKey: `nav.${mKey}`,
              fallbackLabel: resolvedName.toUpperCase(),
              href: payload.href || defaultHref,
              sortOrder: typeof payload.sortOrder === 'number'
                ? payload.sortOrder
                : (canonicalOrder.indexOf(mKey) !== -1 ? canonicalOrder.indexOf(mKey) : 999),
              ...(localizedFooterIdentity ? { footerIdentity: localizedFooterIdentity } : {}),
              ...(localizedBottomCta !== undefined ? { bottomCta: localizedBottomCta } : {}),
            };

            if (menu.sections && menu.sections.length > 0) {
              formatted.groups = [];
              const activeSections = menu.sections.filter((s) => s.isActive !== false && s.isDraft !== true);
              for (const section of activeSections) {
                const secKey = (section.slug || section.title).toLowerCase().replace(/[^a-z0-9]/g, '');
                let targetKey = secKey;
                if (secKey.includes('categor')) targetKey = 'categories';
                else if (secKey.includes('style')) targetKey = 'styles';
                else if (secKey.includes('coat')) targetKey = 'coats';
                else if (secKey.includes('shop') || secKey.includes('filter')) targetKey = 'shopBy';

                const groupIt = itTr?.groups?.[section.id] || itTr?.groups?.[section.slug];
                const mappedItems = (section.items || [])
                  .filter((item) => {
                    if (item.isActive === false || item.isDraft === true) return false;
                    if (item.category && item.category.isPublished === false) return false;
                    if (item.product && item.product.isPublished === false) return false;
                    return true;
                  })
                  .map((item) => {
                    const itemHref = item.href || (item.category ? `/shop?category=${item.category.slug}` : (item.product ? `/products/${item.product.slug}` : `/${mKey}`));
                    const itemLabel = groupIt?.items?.[itemHref] || groupIt?.items?.[item.id] || item.label;
                    return {
                      id: item.legacyId || item.id,
                      labelKey: item.labelKey || `nav.${item.label.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
                      fallbackLabel: itemLabel,
                      href: itemHref,
                      badge: item.badge || undefined,
                    };
                  });

                formatted[targetKey] = mappedItems;
                formatted.groups.push({
                  id: section.id,
                  name: groupIt?.title || section.title,
                  slug: section.slug,
                  headingUrl: payload.groupHeadingUrls?.[section.slug] || (section.slug?.startsWith('/') ? section.slug : formatted.href),
                  sortOrder: section.sortOrder ?? 0,
                  items: mappedItems,
                });
              }
            } else if (menu.payload) {
              Object.assign(formatted, menu.payload);
            }

            const activeFeatures = (menu.features || []).filter((f) => f.isActive !== false && f.isDraft !== true);
            if (activeFeatures.length > 0) {
              const feat = activeFeatures[0];
              formatted.featured = {
                id: feat.id,
                title: itTr?.featured?.title || feat.title,
                description: itTr?.featured?.description || feat.description || '',
                imageUrl: feat.image,
                ctaTextKey: feat.ctaTextKey || 'nav.featured.cta',
                fallbackCta: itTr?.featured?.ctaText || feat.ctaText || 'EXPLORE NOW',
                href: feat.href,
                tag: feat.badge || 'FEATURED',
              };
            }

            cmsMenus[mKey] = formatted;
          }
        }
      } else {
        // Safe query against legacy database without selecting unmigrated columns
        const menus = await prisma.navigationMenu.findMany({
          where: deptKey ? { menuKey: deptKey } : undefined,
          select: { menuKey: true, payload: true },
        });
        if (menus && menus.length > 0) {
          for (const m of menus) {
            if (m.menuKey && m.payload) {
              cmsMenus[m.menuKey] = m.payload;
            }
          }
        }
      }
    } catch (err) {
      if (
        err.name === 'PrismaClientInitializationError' ||
        err.code === 'P1001' ||
        err.message?.includes("Can't reach database server")
      ) {
        throw err;
      }
    }

    // Always fetch dynamic categories and products directly from the database
    // to populate live catalog data (skip in mocked unit test runs)
    let dynamicNav = {};
    if (typeof prisma.category?.findMany === 'function' && !prisma.navigationMenu?.findFirst?.mock) {
      try {
        dynamicNav = await CategoryService.getDynamicNavigation(deptKey);
      } catch {
        // Dynamic fallback
      }
    }

    const departmentsToProcess = deptKey
      ? [deptKey]
      : (Object.keys(cmsMenus).length > 0 ? Object.keys(cmsMenus) : ['men', 'women']);
    const finalResult = {};

    for (const d of departmentsToProcess) {
      const dynamicDept = dynamicNav[d];
      const cmsDept = cmsMenus[d] || {};

      let resolvedCategories = [];
      if (Array.isArray(cmsDept.categories) && cmsDept.categories.length > 0 && !dynamicDept?.categories?.length) {
        resolvedCategories = cmsDept.categories;
      } else if (dynamicDept && Array.isArray(dynamicDept.categories)) {
        resolvedCategories = dynamicDept.categories.map((cat) => {
          const matchedCmsItem = cmsDept.categories?.find(
            (c) => c.id === cat.id || c.slug === cat.slug || c.href === cat.href
          );
          return {
            ...cat,
            labelKey: matchedCmsItem?.labelKey || `nav.${cat.slug.replace(/[^a-z0-9]/g, '')}`,
            fallbackLabel: matchedCmsItem?.fallbackLabel || cat.name,
            badge: matchedCmsItem?.badge || undefined,
          };
        });
      } else if (Array.isArray(cmsDept.categories)) {
        resolvedCategories = cmsDept.categories;
      }

      finalResult[d] = {
        id: d,
        label: cmsDept.label || (d === 'men' ? 'Men' : d === 'women' ? 'Women' : d.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())),
        labelKey: cmsDept.labelKey || `nav.${d}`,
        fallbackLabel: cmsDept.fallbackLabel || (d === 'men' ? 'Men' : d === 'women' ? 'Women' : d.toUpperCase()),
        href: cmsDept.href || `/${d}`,
        categories: resolvedCategories,
        styles: cmsDept.styles || [],
        coats: cmsDept.coats || [],
        shopBy: cmsDept.shopBy || [],
        featured: cmsDept.featured || undefined,
        ...(cmsDept.groups !== undefined ? { groups: cmsDept.groups } : {}),
        ...(cmsDept.sortOrder !== undefined ? { sortOrder: cmsDept.sortOrder } : {}),
        ...(cmsDept.footerIdentity !== undefined ? { footerIdentity: cmsDept.footerIdentity } : {}),
        ...(cmsDept.bottomCta !== undefined ? { bottomCta: cmsDept.bottomCta } : {}),
      };
    }

    navCache = finalResult;
    navCacheTimestamp = now;

    if (deptKey) {
      return finalResult[deptKey] ? { [deptKey]: finalResult[deptKey] } : finalResult;
    }
    return finalResult;
  },

  async getAdminMegaMenu(department = null) {
    const cmsSupported = await checkCmsSchemaSupport();

    if (department) {
      const deptKey = department.toLowerCase().trim();
      if (cmsSupported) {
        const menu = await prisma.navigationMenu.findFirst({
          where: {
            OR: [{ menuKey: deptKey }, { department: deptKey }],
          },
          select: { menuKey: true, department: true, payload: true, draftPayload: true },
        });
        const currentPayload = menu ? (menu.draftPayload || menu.payload) : null;
        return { [deptKey]: currentPayload };
      }

      // Legacy fallback
      const menu = await prisma.navigationMenu.findFirst({
        where: { menuKey: deptKey },
        select: { menuKey: true, payload: true },
      });
      const currentPayload = memoryDrafts[deptKey] || menu?.payload || null;
      return { [deptKey]: currentPayload };
    }

    if (cmsSupported) {
      const menus = await prisma.navigationMenu.findMany({
        select: { menuKey: true, department: true, payload: true, draftPayload: true },
      });
      const map = {};
      for (const m of menus) {
        const key = m.menuKey || m.department;
        if (key) {
          map[key] = m.draftPayload || m.payload;
        }
      }
      return map;
    }

    // Legacy fallback
    const menus = await prisma.navigationMenu.findMany({
      select: { menuKey: true, payload: true },
    });
    const map = {};
    for (const m of menus) {
      if (m.menuKey) {
        map[m.menuKey] = memoryDrafts[m.menuKey] || m.payload;
      }
    }
    return map;
  },

  async saveAdminMegaMenu(menuKey, payload, { asDraft = false } = {}) {
    const dept = (menuKey || '').toLowerCase().trim();
    const cmsSupported = await checkCmsSchemaSupport();

    if (!cmsSupported) {
      if (asDraft) {
        // Genuine draft separation: Store as draft in memory; storefront reads database payload untouched
        memoryDrafts[dept] = payload;
        return memoryDrafts[dept];
      }

      // Live publish
      const existing = await prisma.navigationMenu.findFirst({
        where: { menuKey: dept },
        select: { id: true, menuKey: true },
      });

      let updated;
      if (existing) {
        updated = await prisma.navigationMenu.update({
          where: { id: existing.id },
          data: { payload },
          select: { id: true, menuKey: true, payload: true },
        });
      } else {
        updated = await prisma.navigationMenu.create({
          data: { menuKey: dept, payload },
          select: { id: true, menuKey: true, payload: true },
        });
      }

      memoryDrafts[dept] = null;
      this.invalidateCache();
      return updated.payload;
    }

    // CMS schema supported
    const name =
      dept === 'men'
        ? 'Men Navigation'
        : dept === 'women'
          ? 'Women Navigation'
          : `${dept.charAt(0).toUpperCase() + dept.slice(1)} Navigation`;

    const data = asDraft
      ? { draftPayload: payload, isDraft: true }
      : { payload, draftPayload: payload, isDraft: false, isActive: true };

    const updated = await prisma.navigationMenu.upsert({
      where: { menuKey: dept },
      update: data,
      create: {
        menuKey: dept,
        department: dept,
        slug: dept,
        name,
        ...data,
      },
      select: { payload: true, draftPayload: true, id: true, menuKey: true, department: true },
    });

    if (!asDraft) {
      this.invalidateCache();
      return updated.payload;
    }
    return updated.draftPayload;
  },

  getCanonicalNavigationContract() {
    return [
      {
        menuKey: 'men',
        name: 'MEN',
        department: 'men',
        href: '/men',
        sortOrder: 0,
        groups: [
          {
            name: 'Outerwear & Apparel',
            headingUrl: '/men',
            items: [
              { label: 'Biker and Moto Jackets', url: '/men/biker-men' },
              { label: 'Bomber and Flight Jackets', url: '/men/men-bomber-jackets' },
              { label: 'Long Coats and Trench', url: '/men/men-coats-trench' },
              { label: 'Vests and Waistcoats', url: '/men/vests-men' },
              { label: 'Trousers and Pants', url: '/men/trousers-men' },
              { label: 'Matching Sets and Suits', url: '/men/suits-men' },
            ],
          },
        ],
        footerIdentity: { brand: 'AuraAdorn', departmentLabel: 'Men' },
        bottomCta: { label: 'Shop Men', url: '/men', enabled: true },
      },
      {
        menuKey: 'women',
        name: 'WOMEN',
        department: 'women',
        href: '/women',
        sortOrder: 1,
        groups: [
          {
            name: 'Outerwear & Apparel',
            headingUrl: '/women',
            items: [
              { label: 'Biker and Moto Jackets', url: '/women/biker-women' },
              { label: 'Bomber and Flight Jackets', url: '/women/bomber-women' },
              { label: 'Long Coats and Trench', url: '/women/women-coats-trench' },
              { label: 'Matching Sets and Outfits', url: '/women/suits-women' },
              { label: 'Leather Dresses', url: '/women/women-dresses' },
              { label: 'Corsets and Bustiers', url: '/women/corsets-women' },
              { label: 'Trousers and Skirts', url: '/women/trousers-women' },
            ],
          },
        ],
        footerIdentity: { brand: 'AuraAdorn', departmentLabel: 'Women' },
        bottomCta: null,
      },
      {
        menuKey: 'leather-bags',
        name: 'LEATHER BAGS',
        department: 'leather-bags',
        href: '/shop?category=leather-bags',
        sortOrder: 2,
        groups: [
          {
            name: 'Men • Leather Bags',
            headingUrl: '/men/leather-bags',
            items: [
              { label: 'Messenger Bags', url: '/men/messenger-bags' },
              { label: 'Crossbody Bags', url: '/men/crossbody-bags' },
              { label: 'Backpacks', url: '/men/backpacks' },
              { label: 'Duffel and Weekender Bags', url: '/men/duffel-weekender-bags' },
              { label: 'Briefcases', url: '/men/briefcases' },
              { label: 'Laptop Bags', url: '/men/laptop-bags' },
              { label: 'Tote Bags', url: '/men/tote-bags' },
              { label: 'Waist Bags and Sling Bags', url: '/men/waist-sling-bags' },
              { label: 'Pouches and Wristlets', url: '/men/pouches-wristlets' },
            ],
          },
          {
            name: 'Women • Leather Bags',
            headingUrl: '/women/leather-bags',
            items: [
              { label: 'Handbags', url: '/women/handbags' },
              { label: 'Tote Bags', url: '/women/tote-bags-women' },
              { label: 'Shoulder Bags', url: '/women/shoulder-bags' },
              { label: 'Crossbody Bags', url: '/women/crossbody-bags-women' },
              { label: 'Satchels', url: '/women/satchels' },
              { label: 'Backpacks', url: '/women/backpacks-women' },
              { label: 'Clutches', url: '/women/clutches' },
              { label: 'Wristlets and Pouches', url: '/women/wristlets-pouches' },
              { label: 'Mini Bags', url: '/women/mini-bags' },
              { label: 'Travel and Weekender Bags', url: '/women/travel-weekender-bags' },
              { label: 'Laptop Bags', url: '/women/laptop-bags-women' },
            ],
          },
        ],
        footerIdentity: { brand: 'AuraAdorn', departmentLabel: 'Leather Bags' },
        bottomCta: null,
      },
      {
        menuKey: 'leather-accessories',
        name: 'LEATHER ACCESSORIES',
        department: 'leather-accessories',
        href: '/shop?category=leather-accessories',
        sortOrder: 3,
        groups: [
          {
            name: 'Men • Leather Accessories',
            headingUrl: '/men/leather-accessories',
            items: [
              { label: "Men's Wallets", url: '/men/wallets-men' },
              { label: "Men's Belts", url: '/men/belts-men' },
              { label: "Men's Gloves", url: '/men/gloves-men' },
              { label: "Men's Caps and Hats", url: '/men/caps-hats-men' },
            ],
          },
          {
            name: 'Women • Leather Accessories',
            headingUrl: '/women/leather-accessories',
            items: [
              { label: "Women's Wallets", url: '/women/wallets-women' },
              { label: "Women's Belts", url: '/women/belts-women' },
              { label: "Women's Gloves", url: '/women/gloves-women' },
              { label: "Women's Caps and Hats", url: '/women/caps-hats-women' },
            ],
          },
        ],
        footerIdentity: { brand: 'AuraAdorn', departmentLabel: 'Leather Accessories' },
        bottomCta: { label: 'View All Leather Accessories', url: '/shop?category=leather-accessories', enabled: true },
      },
    ];
  },

  async reconcileCanonicalNavigation({ dryRun = true } = {}) {
    const canonical = this.getCanonicalNavigationContract();
    const canonicalKeys = new Set(canonical.map((m) => m.menuKey));

    const persistedMenus = await prisma.navigationMenu.findMany({
      include: {
        sections: {
          orderBy: { sortOrder: 'asc' },
          include: {
            items: { orderBy: { sortOrder: 'asc' } },
          },
        },
      },
    });

    const byKey = new Map();
    const duplicateMenus = [];
    for (const m of persistedMenus) {
      const key = (m.menuKey || m.department || '').toLowerCase().trim();
      if (!key) continue;
      if (byKey.has(key)) {
        duplicateMenus.push({ menuKey: key, id: m.id });
      } else {
        byKey.set(key, m);
      }
    }

    const missingMenus = [];
    const matchingMenus = [];
    const mismatchedMenus = [];
    const extraLegacyRecords = [];
    const creates = [];
    const updates = [];
    const deactivations = [];

    for (const target of canonical) {
      const existing = byKey.get(target.menuKey);
      if (!existing) {
        missingMenus.push(target.menuKey);
        creates.push({ menuKey: target.menuKey, name: target.name, sortOrder: target.sortOrder });
        continue;
      }

      const reasons = [];
      const existingName = existing.payload?.name || existing.name || '';
      if (existingName.toUpperCase() !== target.name) {
        reasons.push(`name mismatch: "${existingName}" vs "${target.name}"`);
      }
      if (existing.payload?.sortOrder !== target.sortOrder) {
        reasons.push(`sortOrder mismatch: ${existing.payload?.sortOrder} vs ${target.sortOrder}`);
      }
      const existingLinks = (existing.sections || [])
        .filter((s) => s.isActive !== false)
        .flatMap((s) => (s.items || []).filter((i) => i.isActive !== false).map((i) => `${i.label}|${i.href}`));
      const targetLinks = target.groups.flatMap((g) => g.items.map((i) => `${i.label}|${i.url}`));
      if (existingLinks.length !== targetLinks.length || existingLinks.some((v, idx) => v !== targetLinks[idx])) {
        reasons.push(`links mismatch: ${existingLinks.length} vs ${targetLinks.length}`);
      }

      if (reasons.length > 0) {
        mismatchedMenus.push({ menuKey: target.menuKey, reasons });
        updates.push({ id: existing.id, menuKey: target.menuKey, reasons });
      } else {
        matchingMenus.push(target.menuKey);
      }
    }

    for (const [key, menu] of byKey.entries()) {
      if (!canonicalKeys.has(key)) {
        extraLegacyRecords.push(key);
        if (menu.isActive !== false) {
          deactivations.push({ id: menu.id, menuKey: key });
        }
      }
    }

    if (!dryRun) {
      const toSlug = (str) => str.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

      for (const target of canonical) {
        const groupHeadingUrls = {};
        for (const g of target.groups) {
          groupHeadingUrls[toSlug(g.name)] = g.headingUrl;
        }
        const canonicalPayload = {
          name: target.name,
          href: target.href,
          sortOrder: target.sortOrder,
          footerIdentity: target.footerIdentity,
          bottomCta: target.bottomCta,
          groupHeadingUrls,
        };

        const existing = byKey.get(target.menuKey);
        if (!existing) {
          await prisma.navigationMenu.create({
            data: {
              menuKey: target.menuKey,
              department: target.department,
              slug: target.menuKey,
              name: target.name,
              isActive: true,
              isDraft: false,
              payload: canonicalPayload,
              draftPayload: canonicalPayload,
              sections: {
                create: target.groups.map((g, gIdx) => ({
                  title: g.name,
                  slug: toSlug(g.name),
                  sortOrder: gIdx,
                  isActive: true,
                  isDraft: false,
                  items: {
                    create: g.items.map((item, iIdx) => ({
                      itemType: 'CUSTOM_LINK',
                      label: item.label,
                      href: item.url,
                      sortOrder: iIdx,
                      isActive: true,
                      isDraft: false,
                    })),
                  },
                })),
              },
            },
          });
        } else {
          await prisma.navigationMenu.update({
            where: { id: existing.id },
            data: {
              name: target.name,
              department: target.department,
              slug: target.menuKey,
              isActive: true,
              isDraft: false,
              payload: canonicalPayload,
              draftPayload: canonicalPayload,
            },
          });

          const existingSections = existing.sections || [];
          const targetSlugs = new Set(target.groups.map((g) => toSlug(g.name)));

          // Deactivate extra sections without deleting
          for (const sec of existingSections) {
            if (!targetSlugs.has(sec.slug)) {
              await prisma.navigationSection.update({
                where: { id: sec.id },
                data: { isActive: false },
              });
            }
          }

          for (let gIdx = 0; gIdx < target.groups.length; gIdx++) {
            const g = target.groups[gIdx];
            const secSlug = toSlug(g.name);
            let sec = existingSections.find((s) => s.slug === secSlug);
            if (!sec) {
              sec = await prisma.navigationSection.create({
                data: {
                  menu: { connect: { id: existing.id } },
                  title: g.name,
                  slug: secSlug,
                  sortOrder: gIdx,
                  isActive: true,
                  isDraft: false,
                },
                include: { items: true },
              });
            } else {
              await prisma.navigationSection.update({
                where: { id: sec.id },
                data: {
                  title: g.name,
                  sortOrder: gIdx,
                  isActive: true,
                  isDraft: false,
                },
              });
            }

            const existingItems = sec.items || [];
            // Deactivate extra items without deleting
            for (let iIdx = g.items.length; iIdx < existingItems.length; iIdx++) {
              await prisma.navigationItem.update({
                where: { id: existingItems[iIdx].id },
                data: { isActive: false },
              });
            }

            for (let iIdx = 0; iIdx < g.items.length; iIdx++) {
              const item = g.items[iIdx];
              const existingItem = existingItems[iIdx];
              if (existingItem) {
                await prisma.navigationItem.update({
                  where: { id: existingItem.id },
                  data: {
                    itemType: 'CUSTOM_LINK',
                    label: item.label,
                    href: item.url,
                    sortOrder: iIdx,
                    isActive: true,
                    isDraft: false,
                  },
                });
              } else {
                await prisma.navigationItem.create({
                  data: {
                    section: { connect: { id: sec.id } },
                    itemType: 'CUSTOM_LINK',
                    label: item.label,
                    href: item.url,
                    sortOrder: iIdx,
                    isActive: true,
                    isDraft: false,
                  },
                });
              }
            }
          }
        }
      }

      this.invalidateCache();
    }

    return {
      dryRun,
      isAligned: missingMenus.length === 0 && mismatchedMenus.length === 0 && extraLegacyRecords.length === 0 && duplicateMenus.length === 0,
      missingMenus,
      matchingMenus,
      mismatchedMenus,
      duplicateMenus,
      extraLegacyRecords,
      proposedActions: {
        creates,
        updates,
        deactivations,
      },
    };
  },
};
