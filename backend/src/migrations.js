import { DataTypes, Op, col } from 'sequelize';
import { db, DictionaryOption, ImportTemplate, OrderItem, Store, StoreOperator } from './models.js';
import { dictionaryKinds } from './dictionaries.js';
import { fields, PURCHASE_SHIPPED_NO_TRACKING_STATUS } from './fields.js';
import { migrateOrderIdentity } from './migrations/order-identity.js';
import { migratePurchaseConfirmation } from './migrations/purchase-confirmation.js';
import { migrateProcurementFields } from './migrations/procurement-fields.js';
import { migrateProcurementState } from './migrations/procurement-state.js';
import { migratePurchaseAssignment } from './migrations/purchase-assignment.js';
import { migratePurchaseStarted } from './migrations/purchase-started.js';
import { migratePurchaseQuantity } from './migrations/purchase-quantity.js';
import { migratePurchaseCost } from './migrations/purchase-cost.js';
import { migrateProfit } from './migrations/profit.js';
import { migrateOrderLoss } from './migrations/order-loss.js';
import { migrateOrderClosure } from './migrations/order-closure.js';

/** 仅增加本次所需表和可空字段，禁止通过 alter/force 改写现有业务表。 */
export async function migrateDictionaries() {
  const query = db.getQueryInterface();
  await DictionaryOption.sync();
  await migratePurchaseCost('dictionary_options');
  await migrateProfit('dictionary_options');
  const columns = await query.describeTable('import_templates');
  if (!columns.purchaseChannelId)
    await query.addColumn('import_templates', 'purchaseChannelId', {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: true,
    });
  for (const [kind, definition] of Object.entries(dictionaryKinds)) {
    // 界面只提供停用，不物理清空字典；已有配置永远不被默认值覆盖。
    if (!(await DictionaryOption.count({ where: { kind } })))
      await DictionaryOption.bulkCreate(
        definition.defaults.map((value, sortOrder) => ({ kind, value, sortOrder })),
      );
  }
  const normalizePurchaseStatus = (value) => String(value || '').replace(/[\s（）()]/g, '');
  const purchaseStatuses = await DictionaryOption.findAll({
    where: { kind: 'purchaseStatus' },
    attributes: ['value'],
  });
  const shippedNoTracking = purchaseStatuses.some(
    ({ value }) =>
      normalizePurchaseStatus(value) ===
      normalizePurchaseStatus(PURCHASE_SHIPPED_NO_TRACKING_STATUS),
  );
  if (!shippedNoTracking) {
    const maxSortOrder = await DictionaryOption.max('sortOrder', {
      where: { kind: 'purchaseStatus' },
    });
    await DictionaryOption.create({
      kind: 'purchaseStatus',
      value: PURCHASE_SHIPPED_NO_TRACKING_STATUS,
      sortOrder: Number(maxSortOrder ?? -1) + 1,
    });
  }
}

/** 复合唯一索引由迁移在补齐站点列后创建，兼容缺少 marketplace 的旧表。 */
export async function migrateStores() {
  await Store.sync();
  await StoreOperator.sync();
  await migrateProfit('stores');
  const query = db.getQueryInterface();
  const columns = await query.describeTable('stores');
  if (!columns.marketplace)
    await query.addColumn('stores', 'marketplace', {
      type: DataTypes.STRING(2),
      allowNull: false,
      defaultValue: 'US',
    });
  if (!columns.isThirdParty)
    await query.addColumn('stores', 'isThirdParty', {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
  if (!columns.ownerId)
    await query.addColumn('stores', 'ownerId', {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: true,
      references: { model: 'users', key: 'id' },
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
    });
  if (!columns.clientId)
    await query.addColumn('stores', 'clientId', {
      type: DataTypes.STRING(255),
      allowNull: true,
    });
  if (!columns.clientSecret) {
    if (columns.secretInfo) {
      await query.renameColumn('stores', 'secretInfo', 'clientSecret');
    } else {
      await query.addColumn('stores', 'clientSecret', {
        type: DataTypes.TEXT,
        allowNull: true,
      });
    }
  }
  const indexes = await query.showIndex('stores');
  for (const index of indexes) {
    if (
      index.unique &&
      index.fields.length === 1 &&
      index.fields[0].attribute === 'walmartStoreName'
    )
      await query.removeIndex('stores', index.name);
  }
  const currentIndexes = await query.showIndex('stores');
  if (
    !currentIndexes.some(
      (index) =>
        index.unique &&
        index.fields.map((field) => field.attribute).join(',') === 'marketplace,walmartStoreName',
    )
  )
    await query.addIndex('stores', ['marketplace', 'walmartStoreName'], {
      name: 'stores_marketplace_walmart_name',
      unique: true,
    });
}

/** 仅扩展指定列的容量，保留旧数据；不使用 sync alter/force 重建业务表。 */
export async function migrateOrderFields() {
  await migrateOrderLoss();
  await migrateOrderClosure();
  await migrateProfit('purchases');
  await migratePurchaseCost('purchases');
  await migratePurchaseQuantity();
  await migratePurchaseAssignment();
  await migratePurchaseStarted();
  await migrateProcurementState();
  await migrateProcurementFields();
  const query = db.getQueryInterface();
  const itemColumns = await query.describeTable('order_items');
  if (!itemColumns.currency)
    await query.addColumn('order_items', 'currency', {
      type: DataTypes.STRING(255),
      allowNull: true,
    });
  if (!itemColumns.walmartSku) {
    await query.addColumn('order_items', 'walmartSku', {
      type: DataTypes.STRING(191),
      allowNull: true,
    });
    await OrderItem.update(
      { walmartSku: col('sku') },
      { where: { sku: { [Op.ne]: null } }, silent: true },
    );
  }
  const purchaseColumns = await query.describeTable('purchases');
  if (!purchaseColumns.settlementFx)
    await query.addColumn('purchases', 'settlementFx', { type: DataTypes.JSON, allowNull: true });
  if (!purchaseColumns.purchaseSku)
    await query.addColumn('purchases', 'purchaseSku', {
      type: DataTypes.STRING(191),
      allowNull: true,
    });
  const templates = await ImportTemplate.findAll();
  for (const template of templates) {
    if (!template.mappings.some((mapping) => mapping.field === 'sku')) continue;
    await template.update({
      mappings: template.mappings.map((mapping) =>
        mapping.field === 'sku' ? { ...mapping, field: 'walmartSku' } : mapping,
      ),
    });
  }
  for (const table of ['order_items', 'purchases']) {
    const columns = await query.describeTable(table);
    if (table === 'order_items' && !columns.platformTrackingNumber)
      await query.addColumn(table, 'platformTrackingNumber', {
        type: DataTypes.STRING(255),
        allowNull: true,
      });
    if (table === 'order_items' && !columns.sku.allowNull)
      await query.changeColumn(table, 'sku', { type: DataTypes.STRING(191), allowNull: true });
    const decimalFields = fields.filter(
      (field) =>
        !field.computed &&
        field.key !== 'disputeSuccessAmount' &&
        ['money', 'decimal'].includes(field.type) &&
        (field.group === 'purchase') === (table === 'purchases'),
    );
    for (const field of decimalFields) {
      if (columns[field.key].type.toUpperCase() !== 'DECIMAL(36,20)')
        await query.changeColumn(table, field.key, {
          type: DataTypes.DECIMAL(36, 20),
          allowNull: true,
        });
    }
    if (table === 'purchases' && columns.purchaseChannel.type.toUpperCase() !== 'TEXT')
      await query.changeColumn(table, 'purchaseChannel', { type: DataTypes.TEXT, allowNull: true });
    if (table === 'purchases') {
      // 原数字直接转换为文本，保留现有值；之后允许金额备注和非数字系数。
      for (const key of ['purchaseAmount', 'priceFactor'])
        if (columns[key].type.toUpperCase() !== 'VARCHAR(255)')
          await query.changeColumn(table, key, { type: DataTypes.STRING(255), allowNull: true });
    }
  }
  await migrateOrderIdentity();
  await migratePurchaseConfirmation();
}
