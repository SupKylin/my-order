import { Op, literal } from 'sequelize';
import { db, StoreOperator, Store, Purchase, DictionaryOption, User } from './models.js';
import { assert } from './errors.js';

const common = [
  'home',
  'external-purchase-orders',
  'orders',
  'imports',
  'templates',
  'audit-logs',
  'purchase-after-sales',
  'channel-change-tickets',
  'purchase-statistics',
];
export const rolePermissions = {
  admin: ['*'],
  externalPurchasing: ['external-purchase-orders'],
  supervisor: [
    ...common,
    'stores',
    'purchasePlatform',
    'risk-addresses',
    'orderStatus',
    'procurement',
    'close-orders',
  ],
  purchasing: [
    ...common,
    'purchaseChannel',
    'purchasePlatform',
    'purchaseStatus',
    'procurement',
    'assign-channel',
    'purchase-notes',
    'close-orders',
  ],
  operations: [...common, 'risk-addresses', 'orderStatus', 'close-orders'],
};
/** 全部账号的日志/导入结果读取，与账号管理权限分离。 */
export function canViewAllActivity(user) {
  return ['admin', 'supervisor'].includes(user?.role);
}
export function requirePermission(user, permission) {
  assert(
    user &&
      (rolePermissions[user.role]?.includes('*') ||
        rolePermissions[user.role]?.includes(permission)),
    '当前账号没有此功能权限',
    403,
  );
}
export function managementPermission(resource, kind) {
  return resource === 'dictionaries' ? kind : resource;
}

/** 数据权限作为额外 AND 条件，绝不允许客户端筛选覆盖它。 */
export function storeScope(user, association = '') {
  if (user?.role !== 'operations') return {};
  const field = (name) => (association ? '$' + association + '.' + name + '$' : name);
  return {
    [Op.or]: [
      { [field('ownerId')]: user.id },
      {
        [field('id')]: {
          [Op.in]: literal(
            '(SELECT storeId FROM store_operators WHERE userId = ' + db.escape(user.id) + ')',
          ),
        },
      },
    ],
  };
}
export const orderScope = (user) => storeScope(user, 'store');
export async function allowedStoreNames(user, transaction) {
  if (user?.role !== 'operations') return null;
  const stores = await Store.findAll({
    where: storeScope(user),
    attributes: ['systemStoreName'],
    order: [['id', 'ASC']],
    transaction,
    ...(transaction ? { lock: transaction.LOCK.SHARE } : {}),
  });
  return new Set(stores.map((store) => store.systemStoreName));
}
export const NO_STORE_PERMISSION = '无该店铺订单权限，已跳过';
export async function externalChannel(user, transaction) {
  // 不信任浏览器或旧会话中的渠道绑定。停用/删除渠道后立即停止授权。
  const current = await User.findByPk(user.id, { transaction });
  assert(
    current?.active && current.role === 'externalPurchasing',
    '账号权限已变化，请刷新后重试',
    403,
  );
  const channel =
    current.purchaseChannelId &&
    (await DictionaryOption.findOne({
      where: { id: current.purchaseChannelId, kind: 'purchaseChannel', active: true },
      transaction,
    }));
  assert(channel, '关联采购渠道未配置或已停用，请联系管理员', 403);
  return channel.value;
}
export async function assertItemAccess(item, user, transaction) {
  if (user?.role === 'externalPurchasing') {
    const channel = await externalChannel(user, transaction);
    const purchase = await Purchase.findOne({ where: { itemId: item.id }, transaction });
    assert(purchase?.purchaseChannel?.includes(channel), '无权访问该渠道订单', 403);
    return;
  }
  if (user?.role !== 'operations') return;
  const store = await Store.findOne({
    where: { systemStoreName: item.shopName },
    attributes: ['id', 'ownerId'],
    transaction,
    ...(transaction ? { lock: transaction.LOCK.SHARE } : {}),
  });
  if (store?.ownerId === user.id) return;
  const grant =
    store &&
    (await StoreOperator.findOne({
      where: { storeId: store.id, userId: user.id },
      transaction,
      ...(transaction ? { lock: transaction.LOCK.SHARE } : {}),
    }));
  assert(grant, '无权操作该店铺订单', 403);
}

/** 白名单覆盖旧接口及通用维护接口；下拉数据另走不包含账号/店铺密钥的只读接口。 */
export function authorizeApi(req, res, next) {
  const path = req.path;
  if (req.user.role === 'externalPurchasing') {
    assert(
      (req.method === 'GET' && path === '/meta') ||
        (req.method === 'POST' && path === '/uploads/image') ||
        /^\/external-purchase-orders(?:\/|$)/.test(path),
      '当前账号仅可访问外部人员待采购订单',
      403,
    );
    return next();
  }
  if (['/meta', '/dashboard', '/order-owners'].includes(path) && req.method === 'GET')
    return next();
  let permission;
  const parts = path.split('/').filter(Boolean);
  if (parts[0] === 'management') {
    // 与实际处理函数读取同一参数源，防止 query.kind 掩盖写请求的 body.kind。
    permission = managementPermission(
      parts[1],
      req.method === 'GET' ? req.query.kind : req.body?.kind,
    );
    if (['imports', 'audit-logs'].includes(parts[1]))
      assert(req.method === 'GET', '操作日志和导入记录仅允许查看', 403);
  } else if (parts[0] === 'dictionaries') permission = parts[1];
  else if (['orders', 'assignments'].includes(parts[0])) permission = 'orders';
  else if (parts[0] === 'uploads') permission = 'imports';
  else permission = parts[0];
  if (path === '/ticket-unread-events' && req.method === 'GET') permission = 'purchase-after-sales';
  if (permission === 'audit-logs') assert(req.method === 'GET', '操作日志仅允许查看', 403);
  requirePermission(req.user, permission);
  next();
}

export const canAssignChannel = (user) => ['admin', 'purchasing'].includes(user?.role);
export const canEditPurchaseNotes = canAssignChannel;
