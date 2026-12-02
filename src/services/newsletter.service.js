import { prisma } from '../lib/prisma.js';

export const NewsletterService = {
  async subscribeNewsletter(email, locale = 'en') {
    const cleanEmail = email.toLowerCase().trim();

    const existing = await prisma.newsletterSubscriber.findUnique({
      where: { email: cleanEmail },
    });

    if (existing) {
      if (!existing.isActive) {
        await prisma.newsletterSubscriber.update({
          where: { id: existing.id },
          data: { isActive: true },
        });
      }
      return { message: 'Thank you for re-subscribing to the Atelier newsletter.' };
    }

    await prisma.newsletterSubscriber.create({
      data: {
        email: cleanEmail,
        locale,
      },
    });

    return { message: 'Thank you for subscribing to the Atelier Valenti newsletter.' };
  },

  async listSubscribers() {
    const subscribers = await prisma.newsletterSubscriber.findMany({
      orderBy: { subscribedAt: 'desc' },
    });
    return subscribers.map((s) => ({
      ...s,
      _id: s.id,
    }));
  },
};
