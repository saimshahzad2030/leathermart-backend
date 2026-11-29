import { z } from 'zod';

export const subscribeNewsletterSchema = z.object({
  email: z.string().email('Please provide a valid email address'),
  locale: z.string().optional().default('en'),
});
