import { prisma } from '../src/lib/prisma.js';
import fs from 'fs';

async function snapshot() {
  const counts = {
    products: await prisma.product.count(),
    variants: await prisma.productVariant.count(),
    categories: await prisma.category.count(),
    colors: await prisma.productColor.count(),
    sizes: await prisma.productSize.count(),
    images: await prisma.productImage.count(),
    prices: await prisma.productPrice.count(),
    colorAssignments: await prisma.productColorAssignment.count(),
    sizeAssignments: await prisma.productSizeAssignment.count(),
    users: await prisma.adminUser.count(),
    orders: await prisma.order.count(),
    orderItems: await prisma.orderItem.count(),
    orderStatusHistory: await prisma.orderStatusHistory.count(),
    payments: await prisma.payment.count(),
    paymentWebhookEvents: await prisma.paymentWebhookEvent.count(),
    inventoryReservations: await prisma.inventoryReservation.count(),
  };

  const existingProducts = await prisma.product.findMany({
    select: { id: true, sku: true, slug: true, name: true }
  });

  const data = { counts, existingProducts, timestamp: new Date().toISOString() };
  fs.writeFileSync('scratch/pre_import_snapshot.json', JSON.stringify(data, null, 2));
  console.log('Pre-import snapshot taken:');
  console.log(JSON.stringify(counts, null, 2));
  await prisma.$disconnect();
}

snapshot().catch(e => {
  console.error(e);
  process.exit(1);
});
