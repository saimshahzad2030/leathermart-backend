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
};
