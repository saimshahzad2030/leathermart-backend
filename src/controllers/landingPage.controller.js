import { LandingPageService } from '../services/landingPage.service.js';
import { ApiResponse } from '../utils/apiResponse.js';
import { HTTP_STATUS } from '../config/constants.js';

export const LandingPageController = {
  async getPublicHomepage(req, res, next) {
    try {
      const locale = req.query.locale || req.headers['x-locale'] || 'en';
      res.set('Vary', 'x-locale');
      res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=120');
      const data = await LandingPageService.getPublicHomepage(locale);
      return ApiResponse.success(res, { data });
    } catch (err) {
      next(err);
    }
  },

  async listSectionsAdmin(req, res, next) {
    try {
      const data = await LandingPageService.listSectionsAdmin();
      return ApiResponse.success(res, { data });
    } catch (err) {
      next(err);
    }
  },

  async getSectionByIdAdmin(req, res, next) {
    try {
      const data = await LandingPageService.getSectionByIdAdmin(req.params.id);
      return ApiResponse.success(res, { data });
    } catch (err) {
      next(err);
    }
  },

  async createSection(req, res, next) {
    try {
      const data = await LandingPageService.createSection(req.body);
      return ApiResponse.created(res, {
        message: 'Landing page section created',
        data,
      });
    } catch (err) {
      next(err);
    }
  },

  async updateSectionDraft(req, res, next) {
    try {
      const data = await LandingPageService.updateSectionDraft(req.params.id, req.body);
      return ApiResponse.success(res, {
        message: 'Landing page section draft updated',
        data,
      });
    } catch (err) {
      next(err);
    }
  },

  async updateSectionTranslationIt(req, res, next) {
    try {
      const data = await LandingPageService.updateSectionTranslationIt(
        req.params.id,
        req.body.content
      );
      return ApiResponse.success(res, {
        message: 'Italian translation updated',
        data,
      });
    } catch (err) {
      next(err);
    }
  },

  async publishSection(req, res, next) {
    try {
      const data = await LandingPageService.publishSection(req.params.id);
      return ApiResponse.success(res, {
        message: 'Landing page section published',
        data,
      });
    } catch (err) {
      next(err);
    }
  },

  async unpublishSection(req, res, next) {
    try {
      const data = await LandingPageService.unpublishSection(req.params.id);
      return ApiResponse.success(res, {
        message: 'Landing page section unpublished',
        data,
      });
    } catch (err) {
      next(err);
    }
  },

  async deleteSection(req, res, next) {
    try {
      const data = await LandingPageService.deleteSection(req.params.id);
      return ApiResponse.success(res, {
        message: 'Landing page section deleted',
        data,
      });
    } catch (err) {
      next(err);
    }
  },

  async reorderSections(req, res, next) {
    try {
      const data = await LandingPageService.reorderSections(req.body.items);
      return ApiResponse.success(res, {
        message: 'Landing page sections reordered',
        data,
      });
    } catch (err) {
      next(err);
    }
  },

  async getPreviewAdmin(req, res, next) {
    try {
      const locale = req.query.locale || 'en';
      const data = await LandingPageService.getPreviewAdmin(req.params.id, locale);
      return ApiResponse.success(res, { data });
    } catch (err) {
      next(err);
    }
  },
};
