import { db, Store, User, StoreOperator, AuditLog } from '../models.js';
import { assert } from '../errors.js';
import { requirePermission } from '../permissions.js';

const profile = ['id', 'username', 'displayName', 'active'];

export async function storeOperatorSettings(id, actor) {
  requirePermission(actor, 'stores');
  return db.transaction(async (transaction) => {
    const store = await Store.findByPk(id, { attributes: ['id', 'ownerId'], transaction });
    assert(store, '店铺不存在', 404);
    const assigned = await StoreOperator.findAll({ where: { storeId: id }, transaction });
    const accounts = await User.findAll({
      where: { role: 'operations' },
      attributes: profile,
      order: [
        ['displayName', 'ASC'],
        ['id', 'ASC'],
      ],
      transaction,
    });
    return { ownerId: store.ownerId, operatorIds: assigned.map((row) => row.userId), accounts };
  });
}

export async function saveStoreOperators(id, input, actor) {
  requirePermission(actor, 'stores');
  const valid = (ids) =>
    Array.isArray(ids) &&
    ids.every((v) => Number.isSafeInteger(v) && v > 0) &&
    new Set(ids).size === ids.length;
  assert(valid(input?.operatorIds) && valid(input?.previousIds), '运营账号列表格式无效');
  return db.transaction(async (transaction) => {
    const store = await Store.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    assert(store, '店铺不存在', 404);
    const grants = await StoreOperator.findAll({
      where: { storeId: store.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const current = grants.map((grant) => grant.userId);
    const selected = input.operatorIds;
    assert(
      current.length === input.previousIds.length &&
        current.every((v) => input.previousIds.includes(v)),
      '可视运营已被修改，请重新打开后再保存',
      409,
    );
    const add = selected.filter((v) => !current.includes(v));
    const remove = current.filter((v) => !selected.includes(v));
    if (add.length) {
      const accounts = await User.findAll({
        attributes: ['id'],
        where: { id: add, role: 'operations', active: true },
        transaction,
        lock: transaction.LOCK.SHARE,
      });
      assert(
        accounts.length === add.length && !add.includes(store.ownerId),
        '请选择已启用的其他运营账号',
      );
      await StoreOperator.bulkCreate(
        add.map((userId) => ({ storeId: store.id, userId })),
        { transaction },
      );
    }
    if (remove.length)
      await StoreOperator.destroy({ where: { storeId: store.id, userId: remove }, transaction });
    if (add.length || remove.length)
      await AuditLog.create(
        {
          userId: actor.id,
          action: 'set_store_operators',
          entityId: String(store.id),
          details: { addedUserIds: add, removedUserIds: remove },
        },
        { transaction },
      );
    return { operatorIds: selected };
  });
}
