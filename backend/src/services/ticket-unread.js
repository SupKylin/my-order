import { notifyUnreadAfterCommit } from './ticket-unread-events.js';
import { Op, QueryTypes } from 'sequelize';
import {
  db,
  OrderItem,
  PurchaseAfterSale,
  PurchaseAfterSaleRecord,
  ChannelChangeTicket,
  ChannelChangeRecord,
  TicketReadPosition,
  TicketReadMessage,
} from '../models.js';
import { assert } from '../errors.js';
import { assertItemAccess, requirePermission } from '../permissions.js';

const conversations = {
  'purchase-after-sales': [PurchaseAfterSale, PurchaseAfterSaleRecord],
  'channel-change-tickets': [ChannelChangeTicket, ChannelChangeRecord],
};

export async function migrateTicketReadPositions(kind) {
  await TicketReadPosition.sync();
  await TicketReadMessage.sync();
  const [, Record] = conversations[kind];
  // 0/0 行记下该模块首次启用时的起点，重复迁移保留原起点。
  await db.query(
    `INSERT INTO ticket_read_positions (kind, userId, ticketId, lastRecordId)
    SELECT :kind, 0, 0, COALESCE(MAX(id), 0) FROM ${Record.tableName}
    ON DUPLICATE KEY UPDATE lastRecordId = ticket_read_positions.lastRecordId`,
    { replacements: { kind } },
  );
}

function unreadRows(kind, user) {
  requirePermission(user, kind);
  const [Ticket, Record] = conversations[kind];
  const scope =
    user.role === 'operations'
      ? 'JOIN order_items i ON i.id=t.itemId JOIN stores s ON s.systemStoreName=i.shopName AND (s.ownerId=:userId OR EXISTS (SELECT 1 FROM store_operators so WHERE so.storeId=s.id AND so.userId=:userId))'
      : '';
  return `FROM ${Record.tableName} r JOIN ${Ticket.tableName} t ON t.id=r.ticketId
    ${scope}
    LEFT JOIN ticket_read_positions p ON p.kind=:kind AND p.ticketId=t.id AND p.userId=:userId
    WHERE r.kind='message' AND r.actorId<>:userId
      AND r.id > (SELECT lastRecordId FROM ticket_read_positions WHERE kind=:kind AND userId=0 AND ticketId=0)
      AND r.id > COALESCE(p.lastRecordId, 0)
      AND NOT EXISTS (SELECT 1 FROM ticket_read_messages m
        WHERE m.kind=:kind AND m.userId=:userId AND m.ticketId=t.id AND m.recordId=r.id)`;
}

export async function nextUnread(kind, user, ticketId) {
  if (ticketId !== undefined) assert(/^\d+$/.test(ticketId) && Number(ticketId) > 0, '无效的工单');
  const [row] = await db.query(
    `SELECT r.ticketId, r.id AS recordId ${unreadRows(kind, user)}
     ${ticketId === undefined ? '' : 'AND r.ticketId=:ticketId'} ORDER BY r.createdAt DESC, r.id DESC LIMIT 1`,
    { replacements: { kind, userId: user.id, ticketId }, type: QueryTypes.SELECT },
  );
  return row ?? null;
}

export async function unreadByTicket(kind, user) {
  const result = await db.query(
    `SELECT r.ticketId, COUNT(*) AS unread ${unreadRows(kind, user)} GROUP BY r.ticketId`,
    { replacements: { kind, userId: user.id }, type: QueryTypes.SELECT },
  );
  return Object.fromEntries(result.map((row) => [row.ticketId, Number(row.unread)]));
}

export async function markTicketRead(kind, ticketId, recordId, user, single = false) {
  requirePermission(user, kind);
  assert(Number.isSafeInteger(recordId) && recordId > 0, '无效的工单记录');
  const [Ticket, Record] = conversations[kind];
  return db.transaction(async (transaction) => {
    const ticket = await Ticket.findByPk(ticketId, {
      transaction,
      include: [{ model: OrderItem, as: 'item', required: true }],
    });
    assert(ticket, '工单不存在', 404);
    await assertItemAccess(ticket.item, user, transaction);
    assert(
      await Record.count({ where: { ticketId: ticket.id, id: recordId }, transaction }),
      '记录不属于该工单',
      400,
    );
    if (single) {
      const target = await Record.findOne({
        where: {
          ticketId: ticket.id,
          id: recordId,
          kind: 'message',
          actorId: { [Op.ne]: user.id },
        },
        transaction,
      });
      assert(target, '只能单独确认他人发送的未读消息', 400);
      const position = await TicketReadPosition.findOne({
        where: { kind, userId: user.id, ticketId: ticket.id },
        transaction,
      });
      const baseline = await TicketReadPosition.findOne({
        where: { kind, userId: 0, ticketId: 0 },
        transaction,
      });
      assert(
        recordId > (position?.lastRecordId ?? 0) && recordId > (baseline?.lastRecordId ?? 0),
        '这条消息不在未读范围内',
        400,
      );
      await TicketReadMessage.upsert(
        { kind, userId: user.id, ticketId: ticket.id, recordId },
        { transaction },
      );
    } else {
      await db.query(
        `INSERT INTO ticket_read_positions (kind,userId,ticketId,lastRecordId)
      VALUES (:kind,:userId,:ticketId,:recordId)
      ON DUPLICATE KEY UPDATE lastRecordId=GREATEST(lastRecordId,:recordId)`,
        { transaction, replacements: { kind, userId: user.id, ticketId: ticket.id, recordId } },
      );
      await db.query(
        'DELETE FROM ticket_read_messages WHERE kind=:kind AND userId=:userId AND ticketId=:ticketId AND recordId<=:recordId',
        { transaction, replacements: { kind, userId: user.id, ticketId: ticket.id, recordId } },
      );
    }
    notifyUnreadAfterCommit(transaction, kind, ticket.itemId, user.id, true);
  });
}
