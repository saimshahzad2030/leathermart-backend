import { prisma } from '../lib/prisma.js';
import { generateSlug } from '../utils/slugify.js';
import { HTTP_STATUS } from '../config/constants.js';
import { applyItalianTranslation } from '../utils/mapper.js';
import {
  TranslationService,
  computeTranslatableSourceHash,
} from './translation.service.js';

function formatPolicyResponse(p, { isPublic = false, locale = 'en' } = {}) {
  const baseFields = {
    name: p.name,
    description: p.description,
    bulletPoints: p.bulletPoints || [],
  };
  const localized = isPublic
    ? applyItalianTranslation(baseFields, p.translationsIt || null, locale, [
        'name',
        'description',
        'bulletPoints',
      ])
    : baseFields;

  const result = {
    id: p.id,
    name: localized.name,
    slug: p.slug,
    description: localized.description,
    bulletPoints: localized.bulletPoints,
    sortOrder: p.sortOrder,
    isActive: p.isActive,
    productCount: p._count?.productPolicies ?? p.productCount ?? 0,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };

  if (!isPublic) {
    result.translationsIt = p.translationsIt ?? null;
    result.itSourceHash = p.itSourceHash ?? null;
    result.translationStatus = p.translationStatus || (p.translationsIt ? 'translated' : 'pending');
    result.translationError = p.translationError ?? null;
  }

  return result;
}

export const PolicyService = {
  async autoTranslatePolicy(policyId, { force = false, provider } = {}) {
    const policy = await prisma.productPolicy.findUnique({
      where: { id: policyId },
      include: {
        _count: { select: { productPolicies: true } },
      },
    });

    if (!policy) {
      const err = new Error(`Policy with id '${policyId}' not found`);
      err.statusCode = HTTP_STATUS.NOT_FOUND;
      throw err;
    }

    const nextHash = computeTranslatableSourceHash('policy', {
      name: policy.name,
      description: policy.description,
      bulletPoints: policy.bulletPoints || [],
    });

    if (
      !force &&
      policy.translationsIt &&
      policy.itSourceHash === nextHash &&
      policy.translationStatus === 'translated'
    ) {
      return { policy: formatPolicyResponse(policy), translated: false, skipped: true };
    }

    try {
      const preview = await TranslationService.generateItalianPreview(
        {
          resourceType: 'policy',
          fields: {
            name: policy.name,
            description: policy.description,
            bulletPoints: policy.bulletPoints || [],
          },
        },
        provider
      );

      const updated = await prisma.productPolicy.update({
        where: { id: policyId },
        data: {
          translationsIt: preview.translatedFields,
          itSourceHash: nextHash,
          translationStatus: 'translated',
          translationError: null,
        },
        include: {
          _count: { select: { productPolicies: true } },
        },
      });

      return { policy: formatPolicyResponse(updated), translated: true, skipped: false };
    } catch (err) {
      console.error(`[PolicyService] Auto-translation failed for policy ${policyId}:`, err?.message || err);
      const failed = await prisma.productPolicy
        .update({
          where: { id: policyId },
          data: {
            translationStatus: 'failed',
            translationError: String(err?.message || 'DeepL translation failed').slice(0, 500),
          },
          include: {
            _count: { select: { productPolicies: true } },
          },
        })
        .catch(() => policy);

      return {
        policy: formatPolicyResponse(failed),
        translated: false,
        skipped: false,
        error: err?.message || 'DeepL translation failed',
      };
    }
  },

  async retryPolicyTranslation(id, { provider } = {}) {
    return this.autoTranslatePolicy(id, { force: true, provider });
  },

  async ensurePoliciesTranslated(policyIds = []) {
    const uniqueIds = [...new Set((policyIds || []).filter(Boolean))];
    for (const id of uniqueIds) {
      await this.autoTranslatePolicy(id, { force: false });
    }
  },

  /**
   * List all policies. If isPublic=true, only active policies are returned.
   */
  async listPolicies(query = {}, isPublic = false, locale = 'en') {
    const where = {};
    if (isPublic) {
      where.isActive = true;
    } else if (query.status === 'active') {
      where.isActive = true;
    } else if (query.status === 'inactive') {
      where.isActive = false;
    }

    if (query.search) {
      where.OR = [
        { name: { contains: query.search, mode: 'insensitive' } },
        { slug: { contains: query.search, mode: 'insensitive' } },
        { description: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const policies = await prisma.productPolicy.findMany({
      where,
      orderBy: [
        { sortOrder: 'asc' },
        { createdAt: 'asc' },
      ],
      include: {
        _count: {
          select: { productPolicies: true },
        },
      },
    });

    return policies.map((p) => formatPolicyResponse(p, { isPublic, locale }));
  },

  async getPolicyById(id, { isPublic = false, locale = 'en' } = {}) {
    const policy = await prisma.productPolicy.findUnique({
      where: { id },
      include: {
        _count: {
          select: { productPolicies: true },
        },
      },
    });

    if (!policy) {
      const err = new Error(`Policy with id '${id}' not found`);
      err.statusCode = HTTP_STATUS.NOT_FOUND;
      throw err;
    }

    return formatPolicyResponse(policy, { isPublic, locale });
  },

  async createPolicy(data) {
    const name = data.name?.trim();
    if (!name) {
      const err = new Error('Policy name is required');
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      throw err;
    }

    const description = data.description?.trim();
    if (!description) {
      const err = new Error('Policy description is required');
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      throw err;
    }

    const slug = (data.slug?.trim() || generateSlug(name)).toLowerCase();

    // Check duplicate slug
    const existing = await prisma.productPolicy.findFirst({
      where: {
        OR: [
          { name: { equals: name, mode: 'insensitive' } },
          { slug },
        ],
      },
    });

    if (existing) {
      const err = new Error(`A policy with name '${name}' or slug '${slug}' already exists`);
      err.statusCode = HTTP_STATUS.CONFLICT;
      throw err;
    }

    const bulletPoints = Array.isArray(data.bulletPoints)
      ? data.bulletPoints.map((b) => (typeof b === 'string' ? b.trim() : '')).filter(Boolean)
      : [];

    const sortOrder = data.sortOrder !== undefined ? parseInt(data.sortOrder, 10) : 0;
    const isActive = data.isActive !== undefined ? !!data.isActive : true;

    const policy = await prisma.productPolicy.create({
      data: {
        name,
        slug,
        description,
        bulletPoints,
        sortOrder,
        isActive,
        translationStatus: 'pending',
      },
    });

    const autoResult = await this.autoTranslatePolicy(policy.id, { force: true });
    return autoResult.policy;
  },

  async updatePolicy(id, data) {
    const policy = await prisma.productPolicy.findUnique({ where: { id } });
    if (!policy) {
      const err = new Error(`Policy with id '${id}' not found`);
      err.statusCode = HTTP_STATUS.NOT_FOUND;
      throw err;
    }

    const updates = {};
    if (data.name !== undefined) {
      const name = data.name.trim();
      if (!name) {
        const err = new Error('Policy name cannot be empty');
        err.statusCode = HTTP_STATUS.BAD_REQUEST;
        throw err;
      }
      const duplicate = await prisma.productPolicy.findFirst({
        where: {
          id: { not: id },
          name: { equals: name, mode: 'insensitive' },
        },
      });
      if (duplicate) {
        const err = new Error(`A policy with name '${name}' already exists`);
        err.statusCode = HTTP_STATUS.CONFLICT;
        throw err;
      }
      updates.name = name;
    }

    if (data.description !== undefined) {
      const description = data.description.trim();
      if (!description) {
        const err = new Error('Policy description cannot be empty');
        err.statusCode = HTTP_STATUS.BAD_REQUEST;
        throw err;
      }
      updates.description = description;
    }

    if (data.slug !== undefined) {
      const slug = data.slug.trim().toLowerCase();
      const duplicateSlug = await prisma.productPolicy.findFirst({
        where: {
          id: { not: id },
          slug,
        },
      });
      if (duplicateSlug) {
        const err = new Error(`A policy with slug '${slug}' already exists`);
        err.statusCode = HTTP_STATUS.CONFLICT;
        throw err;
      }
      updates.slug = slug;
    }

    if (data.bulletPoints !== undefined) {
      updates.bulletPoints = Array.isArray(data.bulletPoints)
        ? data.bulletPoints.map((b) => (typeof b === 'string' ? b.trim() : '')).filter(Boolean)
        : [];
    }

    if (data.sortOrder !== undefined) {
      updates.sortOrder = parseInt(data.sortOrder, 10) || 0;
    }

    if (data.isActive !== undefined) {
      updates.isActive = !!data.isActive;
    }

    const updated = await prisma.productPolicy.update({
      where: { id },
      data: updates,
      include: {
        _count: {
          select: { productPolicies: true },
        },
      },
    });

    const autoResult = await this.autoTranslatePolicy(updated.id, { force: false });
    return autoResult.policy;
  },

  async toggleActive(id) {
    const policy = await prisma.productPolicy.findUnique({ where: { id } });
    if (!policy) {
      const err = new Error(`Policy with id '${id}' not found`);
      err.statusCode = HTTP_STATUS.NOT_FOUND;
      throw err;
    }

    const updated = await prisma.productPolicy.update({
      where: { id },
      data: { isActive: !policy.isActive },
      include: {
        _count: {
          select: { productPolicies: true },
        },
      },
    });

    return {
      id: updated.id,
      name: updated.name,
      slug: updated.slug,
      description: updated.description,
      bulletPoints: updated.bulletPoints,
      sortOrder: updated.sortOrder,
      isActive: updated.isActive,
      productCount: updated._count?.productPolicies || 0,
      createdAt: updated.createdAt,
      updatedAt: updated.updatedAt,
    };
  },

  async deletePolicy(id) {
    const policy = await prisma.productPolicy.findUnique({
      where: { id },
      include: {
        _count: {
          select: { productPolicies: true },
        },
      },
    });

    if (!policy) {
      const err = new Error(`Policy with id '${id}' not found`);
      err.statusCode = HTTP_STATUS.NOT_FOUND;
      throw err;
    }

    const assignedCount = policy._count?.productPolicies || 0;
    if (assignedCount > 0) {
      const err = new Error(
        `Cannot delete policy '${policy.name}' because it is currently assigned to ${assignedCount} product(s). Please unassign this policy from all products before deleting, or deactivate it instead.`
      );
      err.statusCode = HTTP_STATUS.BAD_REQUEST;
      err.errorCode = 'ERR_POLICY_IN_USE';
      throw err;
    }

    await prisma.productPolicy.delete({ where: { id } });
    return { success: true, message: `Policy '${policy.name}' deleted successfully` };
  },
};
