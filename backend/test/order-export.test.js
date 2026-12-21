import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { finished } from 'node:stream/promises';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { embeddedImages } from '../src/lib/excel/images.js';
import sharp from 'sharp';
import { Op } from 'sequelize';
import { DictionaryOption, OrderItem, ChannelChangeTicket } from '../src/models.js';
import { exportOrders, purchaseTemplateColumns } from '../src/services/order-export.js';
import { createThumbnailCache } from '../src/lib/excel/thumbnail-cache.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { config } from '../src/config.js';

beforeEach((t) => t.mock.method(ChannelChangeTicket, 'findAll', async () => []));

test('两类导出均保留平台到货日期范围，不受当前分页影响', async (t) => {
  const queries = [];
  t.mock.method(OrderItem, 'count', async (query) => {
    queries.push(query);
    return 1;
  });
  t.mock.method(OrderItem, 'findAll', async (query) => {
    queries.push(query);
    return [{ id: 1, order: { orderNumber: 'DELIVERY-DATE' }, purchase: {} }];
  });
  t.mock.method(DictionaryOption, 'findAll', async () => []);
  for (const purchaseTemplate of [false, true]) {
    const response = new PassThrough();
    response.setHeader = () => {};
    response.resume();
    const complete = finished(response);
    await exportOrders(
      {
        filters: { deliveryStartDate: '2026-11-01', deliveryEndDate: '2026-11-16', page: 3 },
        exportFields: ['orderNumber'],
      },
      response,
      purchaseTemplate,
    );
    await complete;
  }
  assert.equal(queries.length, 4);
  for (const query of queries) {
    assert.deepEqual(query.where.platformDeliveryDate, {
      [Op.gte]: '2026-11-01',
      [Op.lte]: '2026-11-16',
    });
    assert.equal(query.offset, undefined);
  }
});

test('订单导出嵌入官方图片缩略图，相同图片仅下载一次，下载失败保留原图链接', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'export-images-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const cache = createThumbnailCache({
    directory,
    originalDirectory: path.join(directory, 'originals'),
    sleep: async () => {},
  });
  const originals = { count: OrderItem.count, findAll: OrderItem.findAll, fetch: globalThis.fetch };
  const url = 'https://i5.walmartimages.com/product.png';
  const failedUrl = 'https://i5.walmartimages.com/failed.png';
  const calls = [];
  const source = await sharp({
    create: { width: 150, height: 80, channels: 3, background: '#00aa88' },
  })
    .png()
    .toBuffer();
  try {
    OrderItem.count = async () => 4;
    OrderItem.findAll = async () =>
      [url, url, failedUrl, null].map((productImage, index) => ({
        id: 4 - index,
        productImage,
        order: { orderNumber: `IMAGE-${index}` },
        purchase: {},
      }));
    globalThis.fetch = async (requested, options) => {
      calls.push(requested);
      assert.equal(options.redirect, 'error');
      if (requested === failedUrl) throw new Error('timeout');
      return new Response(source, { headers: { 'content-type': 'image/png' } });
    };
    const response = new PassThrough();
    response.setHeader = () => {};
    const chunks = [];
    response.on('data', (chunk) => chunks.push(chunk));
    const complete = finished(response);
    const progress = [];
    await exportOrders({ filters: {} }, response, false, {
      cache,
      progress: (state) => progress.push(state),
    });
    await complete;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.concat(chunks));
    const sheet = workbook.getWorksheet('订单明细');
    const column = sheet.getRow(1).values.indexOf('商品图片');
    const archive = await JSZip.loadAsync(Buffer.concat(chunks));
    const cellImages = await archive.file('xl/cellimages.xml').async('string');
    const sheetXml = await archive.file('xl/worksheets/sheet1.xml').async('string');
    assert.equal((cellImages.match(/<etc:cellImage>/g) || []).length, 2);
    assert.match(sheetXml, /_xlfn\.DISPIMG\("ID_/);
    assert.equal(
      Object.keys(archive.files).filter((name) => /xl\/media\/wps-image-[a-f0-9]+\.png/.test(name))
        .length,
      1,
    );
    const mediaEntry = Object.values(archive.files).find((entry) =>
      /xl\/media\/wps-image-[a-f0-9]+\.png/.test(entry.name),
    );
    assert.equal(mediaEntry._data.compression.magic, '\0\0');
    const parsedImages = await embeddedImages({ workbook, zip: archive }, sheet);
    assert.equal(parsedImages.images.get(`2:${column}`).length, 1);
    assert.equal(parsedImages.images.get(`3:${column}`).length, 1);
    for (const index of [0, 1]) {
      assert.equal(sheet.getRow(index + 2).height, 140);
      assert.equal(sheet.getCell(index + 2, column).note, url);
    }
    const mediaPath = Object.keys(archive.files).find((name) =>
      /xl\/media\/wps-image-[a-f0-9]+\.png/.test(name),
    );
    const metadata = await sharp(await archive.file(mediaPath).async('nodebuffer')).metadata();
    assert.equal(metadata.width, 150);
    assert.equal(metadata.height, 80);
    assert.equal(sheet.getCell(4, column).value.hyperlink, failedUrl);
    assert.equal(sheet.getCell(5, column).value ?? '', '');
    assert.deepEqual(calls.sort(), [url, failedUrl, failedUrl, failedUrl].sort());
    assert.ok(progress.some((state) => state.stage === 'images' && state.completedImages === 2));
    assert.equal(progress.at(-1).stage, 'done');
  } finally {
    OrderItem.count = originals.count;
    OrderItem.findAll = originals.findAll;
    globalThis.fetch = originals.fetch;
  }
});

test('导出工作簿包含完整字段且按筛选导出，勾选 ID 不覆盖筛选', async () => {
  const originals = { count: OrderItem.count, findAll: OrderItem.findAll };
  const items = [
    {
      id: 2,
      order: { orderNumber: 'TEST-2' },
      platformTrackingNumber: 'PLATFORM-TRACK-2',
      walmartSku: 'SKU-002',
      quantity: 3,
      purchase: {
        purchaseQuantity: 5,
        purchaseSku: 'BUY-002',
        purchaseChannel: ['渠道A', '渠道B'],
        assignee: { displayName: '采购员甲' },
      },
    },
    { id: 1, order: { orderNumber: 'TEST-1' }, walmartSku: 'SKU-001', purchase: {} },
  ];
  try {
    OrderItem.count = async () => items.length;
    OrderItem.findAll = async (options) => {
      assert.equal(options.where.shopName, '测试店铺');
      assert.equal(options.where.id, undefined);
      return items;
    };
    const response = new PassThrough();
    response.setHeader = () => {};
    const chunks = [];
    response.on('data', (chunk) => chunks.push(chunk));
    const complete = finished(response);
    await exportOrders({ ids: [999], filters: { shopName: '测试店铺' } }, response);
    await complete;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.concat(chunks));
    const sheet = workbook.getWorksheet('订单明细');
    const headers = sheet.getRow(1).values;
    assert.equal(sheet.rowCount, 3);
    assert.equal(sheet.getRow(2).getCell(headers.indexOf('订单号')).value, 'TEST-2');
    assert.equal(sheet.getRow(2).getCell(headers.indexOf('WalmartSku')).value, 'SKU-002');
    assert.equal(sheet.getRow(2).getCell(headers.indexOf('采购Sku')).value, 'BUY-002');
    assert.equal(sheet.getRow(2).getCell(headers.indexOf('商品数量')).value, 3);
    assert.equal(sheet.getRow(2).getCell(headers.indexOf('采购数量')).value, 5);
    assert.equal(
      sheet.getRow(2).getCell(headers.indexOf('平台发货物流单号')).value,
      'PLATFORM-TRACK-2',
    );
    assert.equal(sheet.getRow(2).getCell(headers.indexOf('采购渠道')).value, '渠道A、渠道B');
    assert.equal(sheet.getRow(2).getCell(headers.indexOf('采购人员')).value, '采购员甲');
  } finally {
    OrderItem.count = originals.count;
    OrderItem.findAll = originals.findAll;
  }
});

test('订单导出按所选字段及拖动后的顺序生成，同时保留渠道变更历史工作表', async () => {
  const originals = { count: OrderItem.count, findAll: OrderItem.findAll };
  try {
    OrderItem.count = async () => 1;
    OrderItem.findAll = async () => [
      {
        id: 1,
        order: { orderNumber: 'SELECTED-EXPORT' },
        walmartSku: 'SKU-1',
        quantity: 2,
        purchase: {},
      },
    ];
    const response = new PassThrough();
    response.setHeader = () => {};
    const chunks = [];
    response.on('data', (chunk) => chunks.push(chunk));
    const complete = finished(response);
    await exportOrders(
      {
        filters: {},
        exportFields: ['walmartSku', 'orderNumber'],
      },
      response,
    );
    await complete;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.concat(chunks));
    const sheet = workbook.getWorksheet('订单明细');
    assert.deepEqual(sheet.getRow(1).values.slice(1), ['WalmartSku', '订单号']);
    assert.deepEqual(sheet.getRow(2).values.slice(1), ['SKU-1', 'SELECTED-EXPORT']);
    assert.ok(workbook.getWorksheet('渠道变更历史'));
  } finally {
    OrderItem.count = originals.count;
    OrderItem.findAll = originals.findAll;
  }
});

test('有商品图片但未选择图片字段时，仅导出选中列且不读取图片', async (t) => {
  t.mock.method(OrderItem, 'count', async () => 1);
  t.mock.method(OrderItem, 'findAll', async () => [
    {
      id: 1,
      productImage: 'https://i5.walmartimages.com/product.png',
      order: { orderNumber: 'NO-IMAGE-COLUMN' },
      purchase: {},
    },
  ]);
  const response = new PassThrough();
  response.setHeader = () => {};
  const chunks = [];
  response.on('data', (chunk) => chunks.push(chunk));
  const complete = finished(response);
  const get = t.mock.fn(async () => null);
  await exportOrders({ filters: {}, exportFields: ['orderNumber'] }, response, false, {
    cache: { get },
  });
  await complete;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.concat(chunks));
  const sheet = workbook.getWorksheet('订单明细');
  assert.deepEqual(sheet.getRow(1).values.slice(1), ['订单号']);
  assert.deepEqual(sheet.getRow(2).values.slice(1), ['NO-IMAGE-COLUMN']);
  assert.equal(sheet.getImages().length, 0);
  assert.equal(get.mock.callCount(), 0);
});

test('图片字段排序到首列或末列时，图片嵌入选中的实际列', async (t) => {
  const url = 'https://i5.walmartimages.com/product.png';
  t.mock.method(OrderItem, 'count', async () => 1);
  t.mock.method(OrderItem, 'findAll', async () => [
    {
      id: 1,
      orderNumber: 'SORTED-IMAGE',
      productImage: url,
      order: { orderNumber: 'SORTED-IMAGE' },
      purchase: {},
    },
  ]);
  const buffer = await sharp({
    create: { width: 96, height: 96, channels: 3, background: '#00aa88' },
  })
    .png()
    .toBuffer();
  for (const exportFields of [
    ['productImage', 'orderNumber'],
    ['orderNumber', 'productImage'],
  ]) {
    const response = new PassThrough();
    response.setHeader = () => {};
    const chunks = [];
    response.on('data', (chunk) => chunks.push(chunk));
    const complete = finished(response);
    await exportOrders({ filters: {}, exportFields }, response, false, {
      cache: { get: async () => buffer },
    });
    await complete;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.concat(chunks));
    const sheet = workbook.getWorksheet('订单明细');
    const column = exportFields.indexOf('productImage') + 1;
    assert.deepEqual(
      sheet.getRow(1).values.slice(1),
      exportFields.map((key) => (key === 'productImage' ? '商品图片' : '订单号')),
    );
    const archive = await JSZip.loadAsync(Buffer.concat(chunks));
    const cellImages = await archive.file('xl/cellimages.xml').async('string');
    const imageFormula = new RegExp(`<c r="${column === 1 ? 'A' : 'B'}2"[^>]*><f>_xlfn\\.DISPIMG`);
    assert.equal((cellImages.match(/<etc:cellImage>/g) || []).length, 1);
    assert.match(await archive.file('xl/worksheets/sheet1.xml').async('string'), imageFormula);
    assert.equal(sheet.getCell(2, column).note, url);
  }
});

test('商品图、采购商品图片、采购订单截图和多张物流截图均嵌入各自字段单元格', async (t) => {
  const imageDirectory = path.join(config.storage, 'images');
  await fs.mkdir(imageDirectory, { recursive: true });
  const filenames = [
    'export-test-purchase.png',
    'export-test-tracking.png',
    'export-test-tracking-2.png',
  ];
  const imageBuffer = await sharp({
    create: { width: 1200, height: 800, channels: 3, background: '#336699' },
  })
    .png()
    .toBuffer();
  await Promise.all(
    filenames.map((filename) => fs.writeFile(path.join(imageDirectory, filename), imageBuffer)),
  );
  t.after(() =>
    Promise.all(
      filenames.map((filename) => fs.rm(path.join(imageDirectory, filename), { force: true })),
    ),
  );

  t.mock.method(OrderItem, 'count', async () => 1);
  t.mock.method(OrderItem, 'findAll', async () => [
    {
      id: 1,
      productImage: 'https://i5.walmartimages.com/product.png',
      order: { orderNumber: 'ALL-IMAGE-FIELDS' },
      purchase: {
        purchaseImage: JSON.stringify(['/uploads/images/export-test-purchase.png']),
        purchaseScreenshot: '/uploads/images/export-test-purchase.png',
        trackingScreenshot: JSON.stringify([
          '/uploads/images/export-test-tracking.png',
          '/uploads/images/export-test-tracking-2.png',
        ]),
      },
    },
  ]);
  const exportFields = [
    'productImage',
    'purchaseImage',
    'purchaseScreenshot',
    'trackingScreenshot',
  ];
  const response = new PassThrough();
  response.setHeader = () => {};
  const chunks = [];
  response.on('data', (chunk) => chunks.push(chunk));
  const complete = finished(response);
  await exportOrders({ filters: {}, exportFields }, response, false, {
    cache: { get: async () => imageBuffer },
  });
  await complete;

  const output = Buffer.concat(chunks);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(output);
  const archive = await JSZip.loadAsync(output);
  const sheetXml = await archive.file('xl/worksheets/sheet1.xml').async('string');
  const cells = ['A2', 'B2', 'C2', 'D2', 'E2'];
  for (const address of cells)
    assert.match(sheetXml, new RegExp(`<c r="${address}"[^>]*><f>_xlfn\\.DISPIMG`));
  const cellImages = await archive.file('xl/cellimages.xml').async('string');
  assert.equal((cellImages.match(/<etc:cellImage>/g) || []).length, 5);
  assert.equal(
    Object.keys(archive.files).filter((name) => /xl\/media\/wps-image-[a-f0-9]+\.png/.test(name))
      .length,
    1,
  );
  const sheet = workbook.getWorksheet('订单明细');
  assert.equal(sheet.getCell('B2').note, '/uploads/images/export-test-purchase.png');
  assert.deepEqual(sheet.getRow(1).values.slice(1), [
    '商品图片',
    '采购商品图片',
    '采购订单截图',
    '物流截图 1',
    '物流截图 2',
  ]);
  assert.equal(sheet.getCell('D2').note, '/uploads/images/export-test-tracking.png');
  assert.equal(sheet.getCell('E2').note, '/uploads/images/export-test-tracking-2.png');
  const mediaPath = Object.keys(archive.files).find((name) =>
    /xl\/media\/wps-image-[a-f0-9]+\.png/.test(name),
  );
  const embeddedMetadata = await sharp(
    await archive.file(mediaPath).async('nodebuffer'),
  ).metadata();
  assert.equal(embeddedMetadata.width, 1200);
  assert.equal(embeddedMetadata.height, 800);
});

test('未勾选时导出全部匹配行，忽略页面分页并连续读取下一批', async () => {
  const originals = { count: OrderItem.count, findAll: OrderItem.findAll };
  const items = Array.from({ length: 501 }, (_, index) => ({
    id: 501 - index,
    order: { orderNumber: `BATCH-${501 - index}` },
    purchase: {},
  }));
  let requests = 0;
  try {
    OrderItem.count = async () => items.length;
    OrderItem.findAll = async (options) => {
      requests += 1;
      assert.equal(options.limit, 500);
      assert.ok(options.where[Op.and] || options.where[Op.or]);
      if (requests === 1) return items.slice(0, 500);
      assert.equal(options.where[Op.and][1].id[Op.lt], 2);
      return items.slice(500);
    };
    const response = new PassThrough();
    response.setHeader = () => {};
    const chunks = [];
    response.on('data', (chunk) => chunks.push(chunk));
    const complete = finished(response);
    await exportOrders(
      { filters: { q: 'BATCH', page: 1, pageSize: 1 }, exportFields: ['orderNumber'] },
      response,
    );
    await complete;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.concat(chunks));
    assert.equal(requests, 2);
    assert.equal(workbook.getWorksheet('订单明细').rowCount, 502);
  } finally {
    OrderItem.count = originals.count;
    OrderItem.findAll = originals.findAll;
  }
});

async function exportPurchaseTemplate() {
  const response = new PassThrough();
  response.setHeader = () => {};
  const chunks = [];
  response.on('data', (chunk) => chunks.push(chunk));
  const complete = finished(response);
  await exportOrders({ filters: {} }, response, true);
  await complete;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.concat(chunks));
  return workbook;
}

test('采购模板下拉复用当前启用选项，支持长名称及逗号，保留历史值和空值', async () => {
  const originals = {
    count: OrderItem.count,
    findAll: OrderItem.findAll,
    options: DictionaryOption.findAll,
  };
  let choices = ['Amazon', 'Ebay', '自定义,平台"名称', '长'.repeat(255)];
  try {
    OrderItem.count = async () => 2;
    OrderItem.findAll = async () => [
      {
        id: 2,
        order: { orderNumber: 'HISTORICAL' },
        operationsNote: '优先处理',
        quantity: 3,
        purchase: {
          purchaseQuantity: 5,
          purchasePlatform: '停用的旧平台',
          shippingMode: 'FBA',
          allocatable: '是',
        },
      },
      { id: 1, order: { orderNumber: 'EMPTY' }, purchase: {} },
    ];
    DictionaryOption.findAll = async ({ where }) => {
      assert.deepEqual(where, { active: true });
      return choices.map((value) => ({ kind: 'purchasePlatform', value }));
    };
    const workbook = await exportPurchaseTemplate();
    const sheet = workbook.worksheets[0];
    const options = workbook.getWorksheet('_purchase_options');
    assert.equal(sheet.name, '采购信息');
    assert.equal(sheet.columnCount, 14);
    assert.equal(sheet.getCell('N1').value, '运营备注');
    assert.equal(sheet.getCell('N2').value, '优先处理');
    assert.equal(sheet.getCell('D1').value, '商品数量');
    assert.equal(sheet.getCell('E1').value, '采购数量');
    assert.equal(sheet.getCell('D2').value, 3);
    assert.equal(sheet.getCell('E2').value, 5);
    assert.equal(sheet.getCell('E3').value ?? '', '');
    assert.equal(sheet.rowCount, 3);
    assert.deepEqual(
      sheet.getRow(1).values.slice(1),
      purchaseTemplateColumns.map((c) => c.header),
    );
    assert.equal(options.state, 'veryHidden');
    assert.deepEqual(
      choices.map((_, index) => options.getCell(index + 2, 1).value),
      choices,
    );
    assert.equal(sheet.getCell('I2').value, '停用的旧平台');
    assert.ok(!choices.includes(sheet.getCell('I2').value));
    assert.equal(sheet.getCell('I3').value ?? '', '');
    for (const [column, key, expected] of [
      ['I', 'purchasePlatform', choices],
      ['J', 'shippingMode', ['FBM', 'FBA']],
      ['L', 'allocatable', ['是', '否']],
    ]) {
      const sourceColumn = { I: 'A', J: 'B', L: 'C' }[column];
      const name = `purchase_options_${key}`;
      assert.deepEqual(workbook.definedNames.getRanges(name).ranges, [
        `'_purchase_options'!$${sourceColumn}$2:$${sourceColumn}$${expected.length + 1}`,
      ]);
      assert.deepEqual(
        expected.map((_, index) => options.getCell(`${sourceColumn}${index + 2}`).value),
        expected,
      );
      for (const row of [2, 3]) {
        const validation = sheet.getCell(`${column}${row}`).dataValidation;
        assert.equal(validation.type, 'list');
        assert.equal(validation.allowBlank, true);
        assert.equal(validation.showErrorMessage, true);
        assert.equal(validation.errorStyle, 'stop');
        assert.deepEqual(validation.formulae, [name]);
      }
    }
    assert.equal(sheet.getCell('G2').dataValidation?.type, undefined);
    assert.equal(sheet.getCell('I1').dataValidation?.type, undefined);

    // 下一次导出必须重新读取维护后的选项，旧下载文件保留当时的快照。
    choices = ['平台新名称'];
    const updated = await exportPurchaseTemplate();
    assert.equal(updated.getWorksheet('_purchase_options').getCell('A2').value, '平台新名称');
    assert.deepEqual(updated.definedNames.getRanges('purchase_options_purchasePlatform').ranges, [
      "'_purchase_options'!$A$2",
    ]);
    assert.equal(options.getCell('A2').value, 'Amazon');

    choices = [];
    const empty = await exportPurchaseTemplate();
    assert.equal(empty.getWorksheet('_purchase_options').getCell('A2').value ?? '', '');
    assert.equal(empty.worksheets[0].getCell('I2').value, '停用的旧平台');
    assert.equal(empty.worksheets[0].getCell('I3').dataValidation.allowBlank, true);
  } finally {
    OrderItem.count = originals.count;
    OrderItem.findAll = originals.findAll;
    DictionaryOption.findAll = originals.options;
  }
});

test('原图三次失败后嵌入同URL缓存缩略图，保持DISPIMG格式及原图链接批注', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'export-fallback-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const source = await sharp({ create: { width: 96, height: 96, channels: 3, background: '#f00' } })
    .png()
    .toBuffer();
  const url = 'https://i5.walmartimages.com/fallback.png';
  let calls = 0;
  const cache = createThumbnailCache({
    directory,
    originalDirectory: path.join(directory, 'originals'),
    sleep: async () => {},
    report: () => {},
    download: async () => source,
    downloadOriginal: async () => {
      calls++;
      throw Object.assign(new Error('network'), { code: 'ETIMEDOUT' });
    },
  });
  await cache.get(url);
  t.mock.method(OrderItem, 'count', async () => 1);
  t.mock.method(OrderItem, 'findAll', async () => [
    { id: 1, productImage: url, order: { orderNumber: 'FALLBACK-1' }, purchase: {} },
  ]);
  const response = new PassThrough();
  response.setHeader = () => {};
  const chunks = [];
  response.on('data', (chunk) => chunks.push(chunk));
  const complete = finished(response);
  await exportOrders(
    { filters: {}, exportFields: ['orderNumber', 'productImage'] },
    response,
    false,
    { cache },
  );
  await complete;
  assert.equal(calls, 3);
  const zip = await JSZip.loadAsync(Buffer.concat(chunks));
  const xml = await zip.file('xl/worksheets/sheet1.xml').async('string');
  assert.match(xml, /_xlfn\.DISPIMG/);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.concat(chunks));
  const sheet = workbook.getWorksheet('订单明细');
  assert.equal(sheet.getCell('B2').note, url);
  const parsed = await embeddedImages({ workbook, zip }, sheet);
  assert.equal(parsed.images.get('2:2').length, 1);
  const media = Object.values(zip.files).find((entry) =>
    /xl\/media\/wps-image-.*\.png/.test(entry.name),
  );
  assert.deepEqual(await media.async('nodebuffer'), source);
});
