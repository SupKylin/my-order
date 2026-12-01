import { migrateTrackingRegistration } from '../src/migrations/tracking-registration.js';
import { migrateTrackingDelivery } from '../src/migrations/tracking-delivery.js';
import { db } from '../src/models.js';
import { migrateProcurementConversations } from '../src/migrations/procurement-conversations.js';
import { migratePurchaseStatistics } from '../src/services/purchase-statistics/model.js';
import { migratePurchaseAfterSales } from '../src/migrations/purchase-after-sales.js';
import { migrateChannelChangeTickets } from '../src/migrations/channel-change-tickets.js';
import { migrateHome } from '../src/services/home/model.js';
import { migrateOrderTablePreferences } from '../src/migrations/order-table-preferences.js';
import { migratePermissionsAudit } from '../src/migrations/permissions-audit.js';
import { migrateUserRoles } from '../src/migrations/user-roles.js';
import { migrateWalmart } from '../src/migrations/walmart.js';
import { migrateDictionaries, migrateOrderFields, migrateStores } from '../src/migrations.js';

try {
  await migrateUserRoles();
  await migrateOrderTablePreferences();
  await migrateDictionaries();
  await migrateStores();
  await migrateOrderFields();
  await migrateTrackingDelivery();
  await migrateWalmart();
  await migratePermissionsAudit();
  await migrateTrackingRegistration();
  await migrateHome();
  await migratePurchaseAfterSales();
  await migrateProcurementConversations();
  await migrateChannelChangeTickets();
  await migratePurchaseStatistics();
  console.log('字典、店铺、模板与订单字段增量升级完成，已有订单和模板保留。');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await db.close();
}
