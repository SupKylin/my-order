import { enrichSellerRefunds } from './seller-refund.js';
import ExcelJS from 'exceljs';
import { Op } from 'sequelize';
import { fields } from '../fields.js';
import { orderExportColumns, selectOrderExportColumns } from '../lib/order-export-columns.js';
import { OrderItem, ChannelChangeTicket, serializeItem } from '../models.js';
import { assert } from '../errors.js';
import { applyTrackingFilters } from './order-tracking-filter.js';
import { buildFilters } from './orders.js';
import { getFieldDefinitions } from './dictionaries.js';
import { createProductThumbnails } from '../lib/excel/product-thumbnails.js';
import { addWpsCellImages } from '../lib/excel/wps-cell-images.js';

const batchSize = 500;
const maxRows = 1_048_575;
const columns = orderExportColumns;
export const purchaseTemplateColumns = [
  ['shopName', '店铺名'],
  ['orderNumber', '订单号'],
  ['walmartSku', 'WalmartSku'],
  ['quantity', '商品数量'],
  ['purchaseQuantity', '采购数量'],
  ['purchaseUrl', '采购商品链接'],
  ['purchaseSku', '采购Sku'],
  ['purchaseLinkAmount', '采购商品链接金额'],
  ['purchasePlatform', '采购平台'],
  ['shippingMode', '发货方式（FBA/FBM）'],
  ['merchantName', '采购商家名'],
  ['allocatable', '是否可分配'],
  ['unallocatableReason', '不可分配原因'],
  ['operationsNote', '运营备注'],
].map(([key, header]) => ({ key, header }));

export function exportRow(item, selectedColumns = columns) {
  const row = serializeItem(item);
  return selectedColumns.map(({ key, imageField, imageIndex }) => {
    if (imageField) return imageValues(row[imageField])[imageIndex] ?? '';
    if (key === 'addressRisk') return row.addressRisk ? '风险地址' : '';
    if (key === 'reviewStatus') return row.reviewStatus || '未审核';
    if (key === 'supplierAssignmentStatus') return row.supplierAssignmentStatus || '未分配';
    const value =
      key === 'assigneeName' ? row.assignee?.displayName || row.assignee?.username : row[key];
    if (Array.isArray(value)) return value.join('、');
    if (value && ['purchaseConfirmedAt', 'purchaseAssignedAt'].includes(key))
      return new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(value));
    if (value instanceof Date)
      return new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      }).format(value);
    return value ?? '';
  });
}

function imageValues(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value) return value ? [value] : [];
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed;
  } catch {}
  return [value];
}

/** 使用命名区域承载选项，避免内联列表的长度限制及名称中逗号被拆分。 */
function createDropdownSources(workbook, selectedColumns, definitions) {
  const dropdowns = selectedColumns.flatMap(({ key }, index) => {
    const field = definitions.find((definition) => definition.key === key);
    return field?.type === 'select'
      ? [{ column: index + 1, key, choices: field.options || [] }]
      : [];
  });
  if (!dropdowns.length) return [];
  const optionsSheet = workbook.addWorksheet('_purchase_options', { state: 'veryHidden' });
  optionsSheet.addRow(dropdowns.map(({ key }) => key)).commit();
  const optionCount = Math.max(1, ...dropdowns.map(({ choices }) => choices.length));
  for (let index = 0; index < optionCount; index += 1) {
    optionsSheet.addRow(dropdowns.map(({ choices }) => choices[index] ?? '')).commit();
  }
  const validations = dropdowns.map(({ column, key, choices }, index) => {
    const letter = optionsSheet.getColumn(index + 1).letter;
    const name = `purchase_options_${key}`;
    // 无启用选项时仍指向一个空单元格，仅允许留空。
    workbook.definedNames.add(
      `'${optionsSheet.name}'!$${letter}$2:$${letter}$${Math.max(1, choices.length) + 1}`,
      name,
    );
    return {
      column,
      validation: {
        type: 'list',
        allowBlank: true,
        formulae: [name],
        showErrorMessage: true,
        errorStyle: 'stop',
        errorTitle: '选项无效',
        error: '请从下拉列表中选择，或留空。',
      },
    };
  });
  optionsSheet.commit();
  return validations;
}

export async function exportOrders(
  input,
  res,
  purchaseTemplate = false,
  { progress = () => {}, cache, user, itemIds } = {},
) {
  // 两类导出均复用列表筛选条件；勾选状态、分页参数不能缩小或绕过筛选范围。
  const now = Date.now();
  const filters = await applyTrackingFilters(
    buildFilters(input.filters || {}, now, user),
    input.filters || {},
    now,
  );
  if (itemIds) filters.where = { [Op.and]: [filters.where, { id: { [Op.in]: itemIds } }] };
  const selectedColumns = purchaseTemplate
    ? purchaseTemplateColumns
    : selectOrderExportColumns(input.exportFields);
  const fetchBatch = (lastId = null) =>
    OrderItem.findAll({
      ...filters,
      where: lastId ? { [Op.and]: [filters.where, { id: { [Op.lt]: lastId } }] } : filters.where,
      order: [['id', 'DESC']],
      limit: batchSize,
      subQuery: false,
    });
  const count = await OrderItem.count({
    ...filters,
    distinct: true,
    col: 'id',
  });
  assert(count <= maxRows, '导出超过 Excel 单表行数上限，请缩小筛选范围');
  if (res.locals) res.locals.auditTotal = count;
  let batch = await fetchBatch();
  assert(batch.length, '没有可导出的订单');
  const definitions = purchaseTemplate ? await getFieldDefinitions() : [];

  const imageFields = purchaseTemplate
    ? []
    : selectedColumns
        .filter(({ key }) => fields.find((field) => field.key === key)?.type === 'image')
        .map(({ key }) => key);
  const imageCounts = new Map(imageFields.map((key) => [key, 1]));
  if (imageFields.length) {
    let cursor = null;
    let scanned = batch;
    while (scanned.length) {
      for (const item of scanned) {
        const values = serializeItem(item);
        for (const key of imageFields)
          imageCounts.set(key, Math.max(imageCounts.get(key), imageValues(values[key]).length));
      }
      cursor = scanned.at(-1).id;
      if (scanned.length < batchSize) break;
      scanned = await fetchBatch(cursor);
    }
    batch = await fetchBatch();
  }
  const exportColumns = selectedColumns.flatMap((column) => {
    if (!imageFields.includes(column.key)) return [column];
    const count = imageCounts.get(column.key) || 1;
    return Array.from({ length: count }, (_, index) => ({
      ...column,
      header: count > 1 ? `${column.header} ${index + 1}` : column.header,
      imageField: column.key,
      imageIndex: index,
    }));
  });

  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${purchaseTemplate ? 'purchase-template' : 'orders'}.xlsx"`,
  );
  // ExcelJS 流式工作表不支持单元格嵌入图片，完整订单导出使用普通工作簿。
  const workbook = purchaseTemplate
    ? new ExcelJS.stream.xlsx.WorkbookWriter({ stream: res, useStyles: true })
    : new ExcelJS.Workbook();
  const imageColumns = exportColumns
    .map(({ imageField, imageIndex }, index) => ({ key: imageField, imageIndex, column: index + 1 }))
    .filter(({ key }) => key);
  const thumbnails = !purchaseTemplate && imageFields.length ? createProductThumbnails(workbook, cache) : null;
  const sheet = workbook.addWorksheet(purchaseTemplate ? '采购信息' : '订单明细', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  const history = purchaseTemplate
    ? null
    : workbook.addWorksheet('渠道变更历史', { views: [{ state: 'frozen', ySplit: 1 }] });
  const historyFields = fields.filter((field) => field.group === 'purchase');
  if (history) {
    history.columns = [
      ['ticketId', '工单号'],
      ['shopName', '店铺名'],
      ['orderNumber', '订单号'],
      ['walmartSku', 'WalmartSku'],
      ['appliedByName', '执行人'],
      ['appliedAt', '确认时间（北京）'],
      ['snapshotNote', '历史数据说明'],
      ...historyFields.flatMap((field) => [
        [`before_${field.key}`, `变更前·${field.label}`],
        [`after_${field.key}`, `变更后·${field.label}`],
      ]),
    ].map(([key, header]) => ({ key, header, width: 24, style: { numFmt: '@' } }));
    history.getRow(1).font = { bold: true };
  }
  let historyCount = 0;
  let completedRows = 0;
  sheet.columns = exportColumns.map(({ key, header, imageField }) => ({
    header,
    width: imageField ? 38 : key === 'purchaseUrl' ? 40 : 22,
    style: { numFmt: ['quantity', 'purchaseQuantity'].includes(key) ? '0' : '@' },
  }));
  sheet.autoFilter = { from: 'A1', to: { row: 1, column: exportColumns.length } };
  sheet.getRow(1).font = { bold: true };
  sheet.getRow(1).commit();
  const dropdowns = createDropdownSources(workbook, selectedColumns, definitions);
  do {
    if (!purchaseTemplate) await enrichSellerRefunds(batch);
    if (history) {
      const identities = new Map(batch.map((item) => [item.id, serializeItem(item)]));
      const changes = await ChannelChangeTicket.findAll({
        where: { itemId: { [Op.in]: batch.map((item) => item.id) }, appliedAt: { [Op.ne]: null } },
        order: [
          ['itemId', 'ASC'],
          ['appliedAt', 'ASC'],
          ['id', 'ASC'],
        ],
      });
      assert(
        historyCount + changes.length <= maxRows,
        '渠道变更历史超过Excel单表上限，请缩小筛选范围',
      );
      for (const change of changes) {
        const identity = identities.get(change.itemId);
        const cell = (value) => (Array.isArray(value) ? value.join('、') : (value ?? ''));
        const row = {
          ticketId: change.id,
          shopName: identity.shopName,
          orderNumber: identity.orderNumber,
          walmartSku: identity.walmartSku,
          appliedByName: change.appliedByName,
          appliedAt: new Intl.DateTimeFormat('sv-SE', {
            timeZone: 'Asia/Shanghai',
            dateStyle: 'short',
            timeStyle: 'medium',
          }).format(change.appliedAt),
          snapshotNote:
            change.executedBefore && change.executedAfter
              ? ''
              : '旧工单未记录完整执行快照，不推测历史值',
        };
        for (const field of historyFields) {
          row[`before_${field.key}`] = cell(
            change.executedBefore?.[field.key] ??
              (field.key === 'purchaseChannel' ? change.beforeChannels : null),
          );
          row[`after_${field.key}`] = cell(
            change.executedAfter?.[field.key] ??
              (field.key === 'purchaseChannel' ? change.targetChannels : null),
          );
        }
        history.addRow(row);
        historyCount++;
      }
    }
    if (thumbnails) {
      const imageRows = batch.map((item) => {
        const values = serializeItem(item);
        return Object.fromEntries(imageColumns.map(({ key }) => [key, values[key]]));
      });
      await thumbnails.prepare(imageRows, imageFields, (completedImages, imageCount) => {
        progress({ stage: 'images', completedRows, totalRows: count, completedImages, imageCount });
      });
    }
    for (const item of batch) {
      const row = sheet.addRow(exportRow(item, exportColumns));
      for (const { column, validation } of dropdowns) {
        row.getCell(column).dataValidation = validation;
      }
      if (thumbnails) {
        const values = serializeItem(item);
        for (const { key, imageIndex, column } of imageColumns)
          await thumbnails.add(sheet, row, column, imageValues(values[key])[imageIndex]);
      }
      row.commit();
      completedRows += 1;
    }
    if (batch.length < batchSize) break;
    batch = await fetchBatch(batch.at(-1).id);
  } while (batch.length);
  progress({ stage: 'packing', completedRows, totalRows: count });
  if (purchaseTemplate) {
    sheet.commit();
    await workbook.commit();
  } else {
    let output = await workbook.xlsx.writeBuffer();
    if (thumbnails) output = await addWpsCellImages(output, thumbnails.embedded);
    res.write(output);
    res.end();
  }
  progress({ stage: 'done', completedRows, totalRows: count });
}
