import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EmailService } from '../src/services/email.service.js';

describe('Pre-Payment Order Email Removal', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('OrderService.createOrder does not contain ORDER_CREATED EmailService.sendOrderStatusLink trigger', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync('src/services/order.service.js', 'utf8');
    expect(src).not.toContain("eventType: 'ORDER_CREATED'");
    expect(src).not.toContain('sendOrderStatusLink');
  });

  it('EmailService.sendPaymentNotification remains defined for post-payment confirmation', () => {
    expect(typeof EmailService.sendPaymentNotification).toBe('function');
  });
});
