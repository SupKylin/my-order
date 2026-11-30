import { Op } from 'sequelize';
import { randomUUID } from 'node:crypto';
import {
  db,
  OrderItem,
  Purchase,
  ProcurementConversation as Ticket,
  ProcurementConversationRecord as Record,
  AuditLog,
} from '../models.js';
import { assertItemAccess, requirePermission } from '../permissions.js';
import { assert } from '../errors.js';
import { assertOrderEditable, isWfsOrder } from '../lib/order-write-policy.js';
import { messageInput } from './purchase-after-sales.js';

export function assertAssigned(channels) {
  assert(
    Array.isArray(channels) &&
      channels.some(
        (value) =>
          typeof value === 'string' && value.trim() && !['null', '[]', '""'].includes(value.trim()),
      ),
    '未分配采购渠道的订单不在此页面展示',
    403,
  );
}
function positiveId(value) {
  const id = Number(value);
  assert(Number.isSafeInteger(id) && id > 0, '编号无效');
  return id;
}
async function access(itemId, user, transaction, write = false) {
  requirePermission(user, 'external-purchase-orders');
  const item = await OrderItem.findByPk(positiveId(itemId), {
    transaction,
    ...(write ? { lock: transaction.LOCK.UPDATE } : {}),
  });
  assert(item, '商品明细不存在', 404);
  await assertItemAccess(item, user, transaction);
  const purchase = await Purchase.findOne({ where: { itemId: item.id }, transaction });
  assertAssigned(purchase?.purchaseChannel);
  if (write) assertOrderEditable(item);
  return item;
}
async function append(ticket, user, data, transaction) {
  const record = await Record.create(
    {
      ticketId: ticket.id,
      actorId: user.id,
      actorName: user.displayName,
      actorRole: user.role,
      ...data,
    },
    { transaction },
  );
  await AuditLog.create(
    {
      userId: user.id,
      action: 'procurement_conversation',
      entityId: String(ticket.id),
      details: {
        itemId: ticket.itemId,
        recordId: record.id,
        kind: record.kind,
        content: record.content,
        images: record.images,
      },
    },
    { transaction },
  );
  return record;
}
export async function readConversation(itemId, query, user) {
  const item = await access(itemId, user);
  const ticket = await Ticket.findOne({ where: { itemId: item.id } });
  const manualEditable = !item.isManuallyClosed && !isWfsOrder(item);
  if (!ticket) return { ticket: null, records: [], hasMore: false, before: null, manualEditable };
  const where = { ticketId: ticket.id };
  if (query.before) where.id = { [Op.lt]: positiveId(query.before) };
  const records = await Record.findAll({ where, order: [['id', 'DESC']], limit: 51 });
  const visible = records.slice(0, 50).reverse();
  // 防止加载记录期间渠道或店铺归属变化仍返回历史内容。
  await access(itemId, user);
  return {
    ticket: {
      id: ticket.id,
      status: ticket.status,
      version: ticket.version,
      createdAt: ticket.createdAt,
    },
    records: visible,
    hasMore: records.length > 50,
    before: visible[0]?.id ?? null,
    manualEditable,
  };
}
export async function sendConversation(itemId, input, user) {
  return db.transaction(async (transaction) => {
    const item = await access(itemId, user, transaction, true);
    const data = await messageInput(input, user, transaction, '催单/售后');
    let ticket = await Ticket.findOne({
      where: { itemId: item.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    assert(typeof input.create === 'boolean', '请明确创建或回复工单');
    if (ticket) {
      const previous = await Record.findOne({
        where: { ticketId: ticket.id, requestId: data.requestId },
        transaction,
      });
      if (previous) {
        assert(
          previous.actorId === user.id &&
            previous.kind === 'message' &&
            previous.content === data.content &&
            JSON.stringify(previous.images) === JSON.stringify(data.images),
          '提交标识已用于其他内容，请刷新后重试',
          409,
        );
        return { id: ticket.id };
      }
      assert(!input.create, '该商品已有催单/售后工单，请刷新后追加记录', 409);
      assert(ticket.status === 'open', '工单已关闭，请先重新打开', 409);
    } else {
      assert(input.create, '工单不存在，请刷新后创建', 404);
      ticket = await Ticket.create(
        { itemId: item.id, createdBy: user.id, lastActivityAt: new Date() },
        { transaction },
      );
    }
    await append(ticket, user, { kind: 'message', ...data }, transaction);
    await ticket.update(
      { version: ticket.version + 1, lastActivityAt: new Date() },
      { transaction },
    );
    return { id: ticket.id };
  });
}
export async function changeConversationStatus(itemId, input, user) {
  assert(['open', 'completed'].includes(input?.status), '工单状态无效');
  return db.transaction(async (transaction) => {
    const item = await access(itemId, user, transaction, true);
    const ticket = await Ticket.findOne({
      where: { itemId: item.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    assert(ticket, '工单不存在', 404);
    assert(
      Number.isSafeInteger(input.version) && input.version === ticket.version,
      '工单已有新记录或状态变化，请刷新后再操作',
      409,
    );
    assert(ticket.status !== input.status, '工单状态未发生变化', 409);
    await ticket.update(
      { status: input.status, version: ticket.version + 1, lastActivityAt: new Date() },
      { transaction },
    );
    await append(
      ticket,
      user,
      {
        kind: input.status === 'open' ? 'reopened' : 'completed',
        content: input.status === 'open' ? '重新打开工单' : '关闭工单',
        images: [],
        requestId: randomUUID(),
      },
      transaction,
    );
    return { id: ticket.id, status: ticket.status };
  });
}
