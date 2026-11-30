import ExcelJS from 'exceljs';
import { col, fn, Op, where as sqlWhere } from 'sequelize';
import { OrderItem, ProcurementConversation, serializeItem } from '../models.js';
import { assertAssigned } from './procurement-conversations.js';
import { assert } from '../errors.js';
import { externalChannel } from '../permissions.js';
import {
  EXTERNAL_ROLE,
  externalFields,
  externalOrder,
  externalEditableKeys,
} from '../lib/external-purchasing.js';
import { buildFilters, getItem, editItem } from './orders.js';
import { getFieldDefinitions } from './dictionaries.js';

const filterKeys = [
  'q',
  'shopNames',
  'purchaseStatus',
  'purchaseStatusEmpty',
  'hasConversation',
  'page',
  'pageSize',
];
async function scopedFilters(query = {}, user) {
  assert(
    Object.keys(query).every((key) => filterKeys.includes(key)),
    '不支持的筛选条件',
  );
  assert(!query.q || (typeof query.q === 'string' && query.q.length <= 255), '关键词最多255字');
  const filters = { ...query };
  if (user.role === EXTERNAL_ROLE) filters.purchaseChannel = [await externalChannel(user)];
  const result = await buildFilters(filters, Date.now(), user);
  const purchase = result.include.find((relation) => relation.as === 'purchase');
  // 兼容旧单选文本和JSON数组；未分配条件作为AND，不能被状态/关键词的OR覆盖。
  let channelText = col('purchase.purchaseChannel');
  for (const char of ['[', ']', '"', ',']) channelText = fn('REPLACE', channelText, char, '');
  purchase.required = true;
  purchase.where = {
    [Op.and]: [
      purchase.where || {},
      sqlWhere(fn('TRIM', channelText), { [Op.ne]: 'null' }),
      sqlWhere(channelText, { [Op.regexp]: '[^[:space:]]' }),
    ],
  };
  result.include.push({
    model: ProcurementConversation,
    as: 'procurementConversation',
    attributes: ['id', 'status'],
    required: false,
  });
  if (query.hasConversation != null && query.hasConversation !== '') {
    assert(['yes', 'no'].includes(query.hasConversation), '是否催单/售后筛选无效');
    result.where = {
      [Op.and]: [
        result.where || {},
        sqlWhere(
          col('procurementConversation.id'),
          query.hasConversation === 'yes' ? { [Op.ne]: null } : { [Op.eq]: null },
        ),
      ],
    };
  }
  return result;
}
function visibleItem(item) {
  const ticket = item.procurementConversation;
  return {
    ...externalOrder(serializeItem(item)),
    conversation: ticket ? { id: ticket.id, status: ticket.status } : null,
  };
}
export async function externalMetadata(user) {
  const filters = await scopedFilters({}, user);
  const shops = await OrderItem.findAll({
    ...filters,
    include: filters.include.map((relation) => ({ ...relation, attributes: [], include: [] })),
    attributes: ['shopName'],
    group: [col('OrderItem.shopName')],
    order: [['shopName', 'ASC']],
    raw: true,
  });
  return {
    fields: externalFields(await getFieldDefinitions()),
    shops: shops.map((row) => row.shopName),
  };
}
export async function listExternalOrders(query, user) {
  const page = Number(query.page || 1),
    pageSize = Number(query.pageSize || 20);
  assert(Number.isSafeInteger(page) && page > 0 && page <= 1000000, '页码无效');
  assert([20, 50, 100].includes(pageSize), '每页条数无效');
  const result = await OrderItem.findAndCountAll({
    ...(await scopedFilters(query, user)),
    limit: pageSize,
    offset: (page - 1) * pageSize,
    order: [
      ['orderDate', 'DESC'],
      ['id', 'DESC'],
    ],
    distinct: true,
    subQuery: false,
  });
  return {
    rows: result.rows.map(visibleItem),
    total: result.count,
    page,
    pageSize,
  };
}
export async function readExternalOrder(id, user) {
  const row = await getItem(id, user);
  assertAssigned(row.purchaseChannel);
  const ticket = await ProcurementConversation.findOne({
    where: { itemId: row.id },
    attributes: ['id', 'status'],
  });
  return { ...externalOrder(row), conversation: ticket ? ticket.toJSON() : null };
}
export async function updateExternalOrder(id, input, user) {
  assert(
    input.fields && typeof input.fields === 'object' && !Array.isArray(input.fields),
    '字段格式错误',
  );
  assert(
    Object.keys(input.fields).every((key) => externalEditableKeys.includes(key)),
    '此页面仅允许修改采购办理字段',
    403,
  );
  assert(!Object.hasOwn(input, 'baseFields'), '请使用当前数据版本提交');
  if (user.role === EXTERNAL_ROLE) return externalOrder(await editItem(id, input, user));
  const row = await readExternalOrder(id, user);
  assert(row.version === input.version, '该商品已被其他人修改，请刷新后再编辑', 409);
  // 内部角色继续沿用原采购状态、备注权限和字段级并发检查。
  const baseFields = Object.fromEntries(Object.keys(input.fields).map((key) => [key, row[key]]));
  return externalOrder(await editItem(id, { ...input, baseFields }, user));
}
export async function exportExternalOrders(query, user) {
  const fields = externalFields(await getFieldDefinitions());
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('外部人员待采购订单');
  sheet.columns = [
    ...fields.map((field) => ({ header: field.label, key: field.key, width: 22 })),
    { header: '是否催单/售后', key: 'hasConversation', width: 20 },
  ];
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.getRow(1).font = { bold: true };
  let offset = 0;
  while (true) {
    // 每批重新检查渠道绑定，且永远不接受财务筛选或任意导出列。
    const rows = await OrderItem.findAll({
      ...(await scopedFilters(query, user)),
      limit: 500,
      offset,
      order: [
        ['orderDate', 'DESC'],
        ['id', 'DESC'],
      ],
      subQuery: false,
    });
    for (const item of rows) {
      const row = externalOrder(serializeItem(item));
      sheet.addRow([
        ...fields.map((field) => {
          const value = row[field.key];
          if (value == null) return '';
          if (Array.isArray(value)) return value.join(' / ');
          if (value instanceof Date)
            return new Intl.DateTimeFormat('sv-SE', {
              timeZone: 'Asia/Shanghai',
              year: 'numeric',
              month: '2-digit',
              day: '2-digit',
              ...(field.type === 'datetime'
                ? { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }
                : {}),
            }).format(value);
          // 纯文本写入，不把用户内容识别成 Excel 公式或链接对象。
          return String(value);
        }),
        item.procurementConversation ? '是' : '否',
      ]);
    }
    offset += rows.length;
    assert(offset < 1048576, '导出数据超过Excel单表上限，请缩小筛选范围');
    if (rows.length < 500) break;
  }
  return workbook.xlsx.writeBuffer();
}
