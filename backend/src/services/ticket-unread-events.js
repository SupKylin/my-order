import { QueryTypes } from 'sequelize';
import { db } from '../models.js';
import { rolePermissions } from '../permissions.js';

const clients = new Set();

export function openTicketUnreadStream(req, res) {
  const client = { sid: req.sessionID, res };
  const expiresAt = req.session.authExpiresAt;
  // 长连接结束时不要用打开连接时的旧会话覆盖登出或角色修改。
  req.session = null;
  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  clients.add(client);
  const heartbeat = setInterval(() => {
    if (!res.write(': heartbeat\n\n')) res.destroy();
  }, 15000);
  const expiry = setTimeout(() => res.end(), Math.max(0, expiresAt - Date.now()));
  res.on('close', () => {
    clients.delete(client);
    clearInterval(heartbeat);
    clearTimeout(expiry);
  });
}

export function closeTicketUnreadStreams() {
  for (const { res } of clients) res.end();
}

async function notify(kind, itemId, actorId, read) {
  const connected = [...clients];
  if (!connected.length) return;
  // 使用当前有效会话、角色和店铺归属确定接收人；事件只携带需刷新的菜单名。
  const rows = await db.query(
    `SELECT s.sid, u.role FROM sessions s
     JOIN users u ON u.id=CAST(JSON_UNQUOTE(JSON_EXTRACT(s.data,'$.userId')) AS UNSIGNED)
     WHERE s.sid IN (:sids) AND s.expiresAt>NOW() AND u.active=1
       AND u.sessionVersion=CAST(JSON_UNQUOTE(JSON_EXTRACT(s.data,'$.sessionVersion')) AS UNSIGNED)
       AND u.id ${read ? '=' : '<>'} :actorId
       AND (u.role <> 'operations' OR EXISTS
         (SELECT 1 FROM order_items i JOIN stores shop ON shop.systemStoreName=i.shopName
          WHERE i.id=:itemId AND (shop.ownerId=u.id OR EXISTS
            (SELECT 1 FROM store_operators so WHERE so.storeId=shop.id AND so.userId=u.id))))`,
    {
      replacements: { sids: [...new Set(connected.map((c) => c.sid))], itemId, actorId },
      type: QueryTypes.SELECT,
    },
  );
  const allowed = new Set(
    rows
      .filter(({ role }) =>
        rolePermissions[role]?.some((permission) => permission === '*' || permission === kind),
      )
      .map((row) => row.sid),
  );
  for (const client of connected) {
    if (
      clients.has(client) &&
      allowed.has(client.sid) &&
      !client.res.write('data: ' + kind + '\n\n')
    )
      client.res.destroy();
  }
}

export function notifyUnreadAfterCommit(transaction, kind, itemId, actorId, read = false) {
  transaction.afterCommit(() => {
    // 通知失败时客户端仍可补查；业务事务已经提交。
    void notify(kind, itemId, actorId, read).catch(() => console.error('工单未读事件投递失败'));
  });
}
