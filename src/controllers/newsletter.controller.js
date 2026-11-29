import { NewsletterService } from '../services/newsletter.service.js';
import { ApiResponse } from '../utils/apiResponse.js';

export const NewsletterController = {
  async subscribeNewsletter(req, res, next) {
    try {
      const { email, locale } = req.body;
      const result = await NewsletterService.subscribeNewsletter(email, locale);
      return ApiResponse.success(res, {
        message: result.message,
      });
    } catch (err) {
      next(err);
    }
  },

  async listSubscribers(req, res, next) {
    try {
      const subscribers = await NewsletterService.listSubscribers();
      return ApiResponse.success(res, { data: subscribers });
    } catch (err) {
      next(err);
    }
  },
};
