import { TranslationService } from '../services/translation.service.js';
import { ApiResponse } from '../utils/apiResponse.js';

export const TranslationController = {
  async generateItalianPreview(req, res, next) {
    try {
      const result = await TranslationService.generateItalianPreview(req.body);
      return ApiResponse.success(res, {
        message: 'Italian translation preview generated',
        data: result,
      });
    } catch (err) {
      next(err);
    }
  },

  async saveProductTranslationIt(req, res, next) {
    try {
      const result = await TranslationService.saveProductTranslationIt(
        req.params.id,
        req.body
      );
      return ApiResponse.success(res, {
        message: 'Product Italian translation saved',
        data: result,
      });
    } catch (err) {
      next(err);
    }
  },

  async saveCategoryTranslationIt(req, res, next) {
    try {
      const result = await TranslationService.saveCategoryTranslationIt(
        req.params.id,
        req.body
      );
      return ApiResponse.success(res, {
        message: 'Category Italian translation saved',
        data: result,
      });
    } catch (err) {
      next(err);
    }
  },

  async saveNavigationTranslationIt(req, res, next) {
    try {
      const { overwrite = false, ...itContent } = req.body;
      const result = await TranslationService.saveNavigationTranslationIt(
        req.params.id,
        itContent,
        { overwrite }
      );
      return ApiResponse.success(res, {
        message: 'Navigation Italian translation saved',
        data: result,
      });
    } catch (err) {
      next(err);
    }
  },

  async saveFooterTranslationIt(req, res, next) {
    try {
      const { overwrite = false, ...itContent } = req.body;
      const result = await TranslationService.saveFooterTranslationIt(
        itContent,
        { overwrite }
      );
      return ApiResponse.success(res, {
        message: 'Footer Italian translation saved',
        data: result,
      });
    } catch (err) {
      next(err);
    }
  },
};
