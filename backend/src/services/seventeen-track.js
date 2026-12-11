import { setTimeout as wait } from 'node:timers/promises';
import { applyTrackingFilters } from './order-tracking-filter.js';
import { scanEvidence, trackingSummary } from '../lib/custom-tracking.js';
import { config } from '../config.js';
import { AppError, assert } from '../errors.js';
import { storeScope } from '../permissions.js';
import { getItem } from './orders.js';
import { QueryTypes, Op, col, fn, where as sqlWhere } from 'sequelize';
import { deliverySnapshot, deliveryDisplay } from '../lib/tracking-delivery.js';
import { createRequire } from 'node:module';
import { db, Order, OrderItem, Purchase, Store, TrackingCarrier } from '../models.js';

const require = createRequire(import.meta.url);
const carrierNames = require('../assets/seventeen-track-carriers.json');
const carrierAliases = require('../assets/seventeen-track-carrier-aliases.json');
export const trackingCarriers = Object.entries(carrierNames).map(([code, name]) => ({
  value: Number(code),
  label: [name, carrierAliases[code], code].filter(Boolean).join(' · '),
}));

const fedex = 100003;
function defaultCarrier(trackNo) {
  return /^[0-9]{12}$/.test(trackNo) ? fedex : null;
}

function queryCarrier(trackNo, record) {
  if (record?.pairedCode) return record.pairedCode;
  if (!defaultCarrier(trackNo)) return null;
  return (
    record?.registeredCode ||
    record?.deliveryCarrier ||
    (record?.providers?.length === 1 ? record.providers[0].code : null) ||
    (record?.providers?.length ? null : fedex)
  );
}

function trackingPayload(trackNo, carrier) {
  return [{ number: trackNo, ...(carrier ? { carrier } : {}) }];
}

const pairingErrors = new Set([-18019903, -18019910, -18019911]);

function carrierLabel(record, trackNo) {
  const fallback = defaultCarrier(trackNo) ? carrierNames[fedex] + '（默认）' : null;
  if (!record) return fallback;
  const carriers = record.providers?.length
    ? record.providers
    : record.registeredCode
      ? [{ code: record.registeredCode }]
      : [];
  const names = carriers.map(({ code, name }) => {
    const label = carrierNames[code] || name || `承运商编码 ${code}`;
    return record.estimated && code === record.registeredCode ? `${label}（推测）` : label;
  });
  return [...new Set(names)].join(' / ') || fallback;
}

function carrierForHistory(record, trackNo) {
  return (
    record?.deliveryCarrier ||
    record?.registeredCode ||
    (record?.providers?.length === 1 ? record.providers[0].code : null) ||
    queryCarrier(trackNo, record)
  );
}

async function carrierHistory(carriers) {
  const codes = [...new Set(carriers.filter(Boolean))];
  if (!codes.length) return new Map();
  const rows = await TrackingCarrier.findAll({
    attributes: [
      'deliveryCarrier',
      [fn('AVG', col('transitDays')), 'mean'],
      [fn('STDDEV_POP', col('transitDays')), 'deviation'],
      [fn('COUNT', col('transitDays')), 'samples'],
    ],
    where: { deliveryCarrier: codes, transitDays: { [Op.ne]: null } },
    group: ['deliveryCarrier'],
    raw: true,
  });
  return new Map(rows.map((row) => [row.deliveryCarrier, row]));
}

async function updateCarrier(trackNo, changesFor) {
  await TrackingCarrier.findOrCreate({ where: { trackingNumber: trackNo } });
  return db.transaction(async (transaction) => {
    const record = await TrackingCarrier.findByPk(trackNo, { transaction, lock: true });
    return record.update(changesFor(record), { transaction });
  });
}

const baseUrl = 'https://api.17track.net/track/v2.4';
const text = (value) => (typeof value === 'string' ? value.slice(0, 1000) : null);
const errorMessages = {
  '-18010001': '请在 17TRACK 控制台的 IP 白名单中允许服务器 IP',
  '-18010002': '17TRACK API Key 无效，请检查服务器配置',
  '-18010004': '17TRACK 账号已停用',
  '-18010005': '17TRACK 账号没有接口访问权限',
  '-18010012': '物流单号格式无效',
  '-18010018': '该承运商需要目的地国家和邮编，请在 17TRACK 控制台补充',
  '-18010019': '该承运商需要邮编，请在 17TRACK 控制台补充',
  '-18010020': '该承运商需要电话信息，请在 17TRACK 控制台补充',
  '-18010022': '该承运商需要附加信息，请在 17TRACK 控制台补充',
  '-18019901': '运单已注册，可刷新查询',
  '-18019902': '运单尚未注册，请先注册追踪',
  '-18019903': '无法自动识别承运商，请搜索并选择物流公司',
  '-18019907': '已达到 17TRACK 每日追踪上限',
  '-18019908': '17TRACK 追踪额度已用完',
  '-18019909': '运单暂无轨迹，请稍后刷新',
  '-18019910': '承运商匹配失败，请重新选择物流公司',
  '-18019911': '该承运商暂不支持此运单，请核对物流公司',
};

// 不转发供应商错误原文，避免其中包含关联的客户信息或凭据。
export function trackingError(error) {
  const code = Number.isInteger(error?.code) ? error.code : null;
  return { code, message: errorMessages[code] || `17TRACK 请求未成功（${code ?? '未知错误'}）` };
}

function eventTime(event) {
  return (
    text(event?.time_iso) ||
    text(event?.time_utc) ||
    [text(event?.time_raw?.date), text(event?.time_raw?.time)].filter(Boolean).join(' ') ||
    null
  );
}

export function publicShipment(shipment) {
  const info = shipment.track_info || {};
  const providers = Array.isArray(info.tracking?.providers)
    ? info.tracking.providers.filter(Boolean)
    : [];
  const events = providers.flatMap((entry) =>
    (Array.isArray(entry.events) ? entry.events : []).filter(Boolean).map((event) => ({
      eventTime: eventTime(event),
      eventDetail: text(event.description_translation?.description) || text(event.description),
      address: text(event.location),
      transitSubStatus: text(event.sub_status) || text(event.stage),
      courierName: text(entry.provider?.name),
    })),
  );
  if (!events.length && info.latest_event) {
    events.push({
      eventTime: eventTime(info.latest_event),
      eventDetail: text(info.latest_event.description),
      address: text(info.latest_event.location),
      transitSubStatus: text(info.latest_event.sub_status),
      courierName: null,
    });
  }
  events.sort((a, b) => (Date.parse(b.eventTime) || 0) - (Date.parse(a.eventTime) || 0));
  return {
    trackNo: text(shipment.number),
    transitStatus: text(info.latest_status?.status),
    lastTrackingTime: eventTime(info.latest_event) || events[0]?.eventTime || null,
    localLogisticsInfo: {
      courierCode: Number.isInteger(shipment.carrier) ? String(shipment.carrier) : null,
      courierNameEN:
        providers
          .map((entry) => text(entry.provider?.name))
          .filter(Boolean)
          .join(' / ') || null,
      trackingDetails: events.slice(0, 200),
    },
  };
}

export async function seventeenTrackRequest(
  path,
  body,
  { secret = config.seventeenTrack.apiKey, transport = fetch } = {},
) {
  assert(['register', 'gettrackinfo'].includes(path), '不支持的物流接口');
  assert(
    secret,
    config.environment.staging
      ? '请先配置测试环境专用 17TRACK API Key'
      : '请先配置 17TRACK API Key',
    424,
  );
  let response;
  try {
    response = await transport(`${baseUrl}/${path}`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        '17token': secret,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new AppError(502, '17TRACK 暂时无法连接，请稍后重试');
  }
  if (!response.ok) throw new AppError(502, `17TRACK 请求失败（HTTP ${response.status}）`);
  let result;
  try {
    result = await response.json();
  } catch {
    throw new AppError(502, '17TRACK 返回了无效数据');
  }
  assert(result?.code === 0, trackingError(result).message, 502);
  // 17TRACK 也可能在 code=0 时用 data.errors 表示请求失败。
  const data = result.data;
  if (Array.isArray(data?.errors) && data.errors.length)
    throw new AppError(502, trackingError(data.errors[0]).message);
  assert(
    Array.isArray(data?.accepted) && Array.isArray(data?.rejected),
    '17TRACK 返回了无效数据',
    502,
  );
  return data;
}

async function currentShipment(itemId, user) {
  const item = await getItem(itemId, user);
  const trackNo = String(item.trackingNumber || '').trim();
  assert(trackNo, '该商品明细尚未填写内部物流单号');
  assert(
    /^[A-Za-z0-9-]{5,50}$/.test(trackNo),
    '17TRACK 单号需要 5 至 50 位字母、数字或连字符，请检查内部物流单号',
  );
  return { trackNo, purchaseShipDate: item.purchaseShipDate, item };
}

// 17TRACK 会把部分含字母的单号转为大写；保留采购原值及前导零，仅规范化响应比对。
function matchesNumber(entry, number) {
  return typeof entry?.number === 'string' && entry.number.toUpperCase() === number.toUpperCase();
}

function scanResult(number, data, carrier) {
  const candidates = data.accepted.filter((e) => matchesNumber(e, number));
  const matched = carrier ? candidates.find((e) => e.carrier === carrier) : null;
  const entry = matched || (candidates.length === 1 ? candidates[0] : null);
  if (entry) return scanEvidence(entry);
  if (candidates.length) return { state: 'ambiguous' };
  const error = data.rejected.find((e) => matchesNumber(e, number))?.error?.code;
  if (error === -18019902) return { state: 'unregistered' };
  if (error === -18019909) return { state: 'checked', count: 0 };
  return { apiError: true };
}

function scanChange(current, evidence, started) {
  return evidence && !(current.scan?.checkedAt > started)
    ? { scan: { ...(evidence.apiError ? current.scan : {}), ...evidence, checkedAt: started } }
    : {};
}

async function lookupTracking(payload, options, started) {
  try {
    return await seventeenTrackRequest('gettrackinfo', payload, options);
  } catch (error) {
    if (error.status === 502) {
      for (const { number, carrier } of payload)
        await updateCarrier(number, (current) =>
          queryCarrier(number, current) === (carrier || null)
            ? scanChange(current, { apiError: true }, started)
            : {},
        );
    }
    throw error;
  }
}

// 定制规则扫描仅查询；正式服自动注册另按单号录入时间处理。使用单号游标，每批最多 40 个不同的单号。
export async function scanTrackingPage(after = '', options) {
  const rows = await Purchase.findAll({
    attributes: ['trackingNumber'],
    where: { trackingNumber: { [Op.gt]: after } },
    group: ['trackingNumber'],
    order: [['trackingNumber', 'ASC']],
    limit: 40,
    raw: true,
  });
  const numbers = [
    ...new Set(
      rows.map((r) => r.trackingNumber.trim()).filter((n) => /^[A-Za-z0-9-]{5,50}$/.test(n)),
    ),
  ];
  if (numbers.length) {
    const records = await TrackingCarrier.findAll({ where: { trackingNumber: numbers } });
    const byNumber = new Map(records.map((r) => [r.trackingNumber, r]));
    const started = Date.now();
    const payload = numbers.flatMap((number) =>
      trackingPayload(number, queryCarrier(number, byNumber.get(number))),
    );
    const data = await lookupTracking(payload, options, started);
    for (const { number, carrier } of payload) {
      const evidence = scanResult(number, data, carrier || byNumber.get(number)?.registeredCode);
      if (evidence)
        await updateCarrier(number, (current) =>
          queryCarrier(number, current) === (carrier || null)
            ? scanChange(current, evidence, started)
            : {},
        );
    }
  }
  return rows.length === 40 ? rows.at(-1).trackingNumber : '';
}

export function startTrackingScanner() {
  if (!config.seventeenTrack.apiKey) return async () => {};
  let cursor = '',
    timer,
    active,
    stopped = false;
  function schedule(delay) {
    if (!stopped)
      timer = setTimeout(() => {
        active = run();
      }, delay).unref();
  }
  async function run() {
    try {
      cursor = await scanTrackingPage(cursor);
      schedule(cursor ? 5000 : 3600000);
    } catch (e) {
      console.error('物流定制扫描失败', e.message);
      schedule(60000);
    }
  }
  schedule(5000);
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await active;
  };
}

export async function getTracking(itemId, user, options) {
  const { trackNo, purchaseShipDate, item } = await currentShipment(itemId, user);
  const previous = await TrackingCarrier.findByPk(trackNo);
  const carrier = queryCarrier(trackNo, previous);
  const started = Date.now();
  const data = await lookupTracking(trackingPayload(trackNo, carrier), options, started);
  const rejected = data.rejected
    .filter((entry) => matchesNumber(entry, trackNo))
    .map((entry) => {
      const error = trackingError(entry.error);
      return { error: { code: error.code, msg: error.message } };
    });
  const accepted = data.accepted.filter((entry) => matchesNumber(entry, trackNo));
  const shipments = accepted.map((entry) => {
    const shipment = publicShipment(entry);
    if (accepted.length > 1) {
      shipment.actualDeliveryAddress = deliverySnapshot(
        entry.track_info || {},
        purchaseShipDate,
      ).delivery.actualAddress;
    }
    return shipment;
  });
  const providers = accepted.flatMap((entry) => {
    const list = entry.track_info?.tracking?.providers;
    const named = (Array.isArray(list) ? list : [])
      .map((p) => ({
        code: Number.isSafeInteger(p?.provider?.key) && p.provider.key > 0 ? p.provider.key : null,
        name: text(p?.provider?.name)?.trim() || null,
      }))
      .filter((p) => p.name || p.code);
    if (!named.length && Number.isSafeInteger(entry.carrier) && entry.carrier > 0)
      return [{ code: entry.carrier }];
    return named;
  });
  assert(shipments.length || rejected.length, '17TRACK 未返回该运单的处理结果，请稍后重试', 502);
  // 同号多家承运商时，只将已配对运单的时效计入样本。
  const shipment =
    accepted.length === 1
      ? accepted[0]
      : accepted.find(
          (entry) => previous?.registeredCode && entry.carrier === previous.registeredCode,
        );
  const info = shipment?.track_info;
  const evidence = scanResult(trackNo, data, carrier || previous?.registeredCode);
  let record = previous;
  if (
    evidence ||
    providers.length ||
    (info && Object.keys(info).length) ||
    (accepted.length > 1 && previous?.delivery?.actualAddress)
  ) {
    record = await updateCarrier(trackNo, (current) => {
      assert(queryCarrier(trackNo, current) === carrier, '此运单的物流公司已更新，请刷新轨迹', 409);
      const changes = {
        ...scanChange(current, evidence, started),
        ...(providers.length ? { providers } : {}),
      };
      if (info && Object.keys(info).length) {
        changes.deliveryCarrier =
          Number.isSafeInteger(shipment.carrier) && shipment.carrier > 0
            ? shipment.carrier
            : carrier ||
              current.registeredCode ||
              (providers.length === 1 ? providers[0].code : null);
        const prior = current.deliveryCarrier === changes.deliveryCarrier ? current : null;
        Object.assign(changes, deliverySnapshot(info, purchaseShipDate, prior));
      }
      if (accepted.length > 1 && !shipment && current.delivery?.actualAddress) {
        changes.delivery = { ...current.delivery, actualAddress: null };
      }
      return changes;
    });
  }
  const historyCode = carrierForHistory(record, trackNo);
  const history = await carrierHistory([historyCode]);
  const needsCarrier =
    rejected.some((entry) => pairingErrors.has(entry.error.code)) ||
    (accepted.length > 0 &&
      !providers.length &&
      !carrier &&
      !record?.registeredCode &&
      !record?.providers?.length);
  return {
    trackNo,
    shipments,
    ...trackingSummary(record, started, item),
    ...deliveryDisplay(record, purchaseShipDate, history.get(historyCode)),
    carrierName: carrierLabel(record, trackNo),
    suggestedCarrier: carrier,
    needsCarrier,
    rejected,
    canRegister:
      needsCarrier ||
      (!shipments.length && rejected.some((entry) => entry.error.code === -18019902)),
  };
}

export async function registerTracking(itemId, user, options = {}) {
  const { trackNo } = await currentShipment(itemId, user);
  const { carrier } = options;
  assert(
    carrier === undefined || (Number.isSafeInteger(carrier) && carrier > 0),
    '承运商编码必须是正整数',
  );
  return withRegistrationLock(trackNo, (record, transaction) =>
    registerNumber(trackNo, record, options, transaction, 'manual'),
  );
}

async function withRegistrationLock(trackNo, work) {
  await TrackingCarrier.findOrCreate({ where: { trackingNumber: trackNo } });
  return db.transaction(async (transaction) => {
    const record = await TrackingCarrier.findByPk(trackNo, { transaction, lock: true });
    return work(record, transaction);
  });
}

async function registerNumber(trackNo, record, options, transaction, source) {
  const selected = options?.carrier || queryCarrier(trackNo, record);
  const data = await seventeenTrackRequest('register', trackingPayload(trackNo, selected), options);
  const rejection = data.rejected.find((entry) => matchesNumber(entry, trackNo));
  const alreadyRegistered = rejection?.error?.code === -18019901;
  const registration = data.accepted.find((entry) => matchesNumber(entry, trackNo));
  const accepted = Boolean(registration) || alreadyRegistered;
  assert(accepted || rejection, '17TRACK 未返回该运单的注册结果，请稍后重试', 502);
  const registered =
    Number.isSafeInteger(registration?.carrier) && registration.carrier > 0
      ? registration.carrier
      : selected;
  if (accepted) {
    const changes = {
      autoRegistration: { status: 'registered', at: Date.now(), source, alreadyRegistered },
    };
    if (registered) {
      changes.registeredCode = registered;
      changes.estimated = !selected && registration?.origin === 3;
      if (selected) changes.pairedCode = registered;
      if (registered !== record.registeredCode) changes.providers = null;
      if (record.deliveryCarrier !== registered)
        Object.assign(changes, { delivery: null, deliveryCarrier: null, transitDays: null });
    }
    if (
      (registered && registered !== record.registeredCode) ||
      record.scan?.state === 'unregistered' ||
      !record.scan
    )
      changes.scan = { state: 'pending', checkedAt: Date.now() };
    await record.update(changes, { transaction });
  }
  return {
    trackNo,
    accepted,
    alreadyRegistered,
    carrierName: carrierLabel(record, trackNo),
    needsCarrier: !accepted && pairingErrors.has(rejection.error.code),
    rejection: accepted ? null : trackingError(rejection.error),
  };
}

// 只选当前采购仍使用的内部单号。北京时间固定起点不会随下一周滚动。
const registrationStart = '2026-11-30 00:00:00';
const eligiblePurchase = `p.trackingNumberEnteredAt >= :start`;
const batchSize = 10;
const minute = 60_000;
const quotaCodes = new Set([-18019907, -18019908]);
const manualCodes = new Set([
  ...pairingErrors,
  -18010012,
  -18010018,
  -18010019,
  -18010020,
  -18010022,
]);

async function autoRegisterNumber(number, options) {
  return withRegistrationLock(number, async (record, transaction) => {
    const prior = record.autoRegistration;
    if (['registered', 'manual'].includes(prior?.status) || prior?.retryAt > Date.now()) return 0;
    const [purchase] = await db.query(
      `SELECT p.id FROM purchases p WHERE ${eligiblePurchase}
      AND TRIM(p.trackingNumber) = :number LIMIT 1`,
      {
        replacements: { start: registrationStart, number },
        type: QueryTypes.SELECT,
        transaction,
      },
    );
    if (!purchase) return 0;
    const carrier = queryCarrier(number, record);
    // 超时或进程中断后，先向供应商核实，再决定是否发送注册请求。
    const started = Date.now();
    let code, evidence;
    try {
      const data = await seventeenTrackRequest(
        'gettrackinfo',
        trackingPayload(number, carrier),
        options,
      );
      evidence = scanResult(number, data, carrier);
      code = data.rejected.find((e) => matchesNumber(e, number))?.error?.code;
      if (data.accepted.some((e) => matchesNumber(e, number)) || code === -18019909) {
        await record.update(
          {
            ...scanChange(record, evidence, started),
            autoRegistration: { status: 'registered', at: Date.now(), source: 'lookup' },
          },
          { transaction },
        );
        return 0;
      }
      if (code === -18019902) {
        const result = await registerNumber(number, record, options, transaction, 'automatic');
        if (result.accepted) return 0;
        code = result.rejection.code;
      }
    } catch (error) {
      if (!(error instanceof AppError) || error.status !== 502) throw error;
      await record.update(
        { autoRegistration: { status: 'retry', retryAt: Date.now() + 5 * minute } },
        { transaction },
      );
      console.error('自动注册请求失败，将先核实供应商状态再重试', error.message);
      return 5 * minute;
    }
    const delay = quotaCodes.has(code) ? 60 * minute : 5 * minute;
    const autoRegistration = manualCodes.has(code)
      ? { status: 'manual', code }
      : { status: 'retry', code, retryAt: Date.now() + delay };
    await record.update(
      { ...scanChange(record, evidence, started), autoRegistration },
      { transaction },
    );
    return quotaCodes.has(code) ? delay : 0;
  });
}

export async function processTrackingRegistrations(options, stopping = () => false) {
  if (config.environment.name !== 'production' || process.env.NODE_ENV !== 'production')
    return minute;
  const rows = await db.query(
    `SELECT TRIM(p.trackingNumber) AS number,
      MIN(COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(c.autoRegistration, '$.retryAt')) AS UNSIGNED),
                   UNIX_TIMESTAMP(p.trackingNumberEnteredAt) * 1000)) AS readyAt
    FROM purchases p LEFT JOIN tracking_carriers c ON c.trackingNumber = TRIM(p.trackingNumber)
    WHERE ${eligiblePurchase} AND TRIM(p.trackingNumber) REGEXP '^[A-Za-z0-9-]{5,50}$'
      AND (c.autoRegistration IS NULL OR (
        JSON_UNQUOTE(JSON_EXTRACT(c.autoRegistration, '$.status')) = 'retry' AND
        CAST(JSON_UNQUOTE(JSON_EXTRACT(c.autoRegistration, '$.retryAt')) AS UNSIGNED) <= :now))
    GROUP BY TRIM(p.trackingNumber)
    ORDER BY readyAt, number LIMIT ${batchSize}`,
    {
      replacements: { start: registrationStart, now: Date.now() },
      type: QueryTypes.SELECT,
    },
  );
  // 供应商限流 3 请求/秒。后台查询与注册合计至多 1 请求/秒，给扫描和人工操作留出余量。
  const transport = options?.transport || fetch;
  const pacedOptions = {
    ...options,
    transport: async (...args) => {
      await wait(1000);
      return transport(...args);
    },
  };
  for (const { number } of rows) {
    if (stopping()) break;
    const pause = await autoRegisterNumber(number, pacedOptions);
    if (pause) return pause;
  }
  return rows.length === batchSize ? 5000 : minute;
}

export function startTrackingRegistration() {
  if (
    config.environment.name !== 'production' ||
    process.env.NODE_ENV !== 'production' ||
    !config.seventeenTrack.apiKey
  )
    return async () => {};
  let stopped = false,
    timer,
    active;
  const schedule = (delay) => {
    if (!stopped)
      timer = setTimeout(() => {
        active = run();
      }, delay).unref();
  };
  async function run() {
    try {
      schedule(await processTrackingRegistrations(undefined, () => stopped));
    } catch (error) {
      console.error('17TRACK 自动注册稍后重试', error.message);
      schedule(5 * minute);
    }
  }
  schedule(5000);
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await active;
  };
}

export async function listTrackingItems(query, user) {
  const page = Math.max(1, Number(query.page) || 1);
  const pageSize = Math.min(50, Math.max(1, Number(query.pageSize) || 20));
  const q = String(query.q || '')
    .trim()
    .slice(0, 100);
  const where = {};
  if (q) {
    const search = `%${q}%`;
    where[Op.or] = [
      { '$purchase.trackingNumber$': { [Op.like]: search } },
      { '$order.orderNumber$': { [Op.like]: search } },
      { shopName: { [Op.like]: search } },
      { walmartSku: { [Op.like]: search } },
    ];
  }
  const include = [
    { model: Order, as: 'order', attributes: ['orderNumber'], required: true },
    {
      model: Purchase,
      as: 'purchase',
      attributes: ['trackingNumber', 'purchaseShipDate'],
      required: true,
      where: {
        trackingNumber: { [Op.ne]: null },
        [Op.and]: sqlWhere(fn('TRIM', col('purchase.trackingNumber')), { [Op.ne]: '' }),
      },
    },
  ];
  if (user.role === 'operations')
    include.push({
      model: Store,
      as: 'store',
      attributes: [],
      required: true,
      where: storeScope(user, 'store'),
    });
  const now = Date.now();
  const filters = await applyTrackingFilters({ where, include }, query, now);
  const result = await OrderItem.findAndCountAll({
    attributes: [
      'id',
      'shopName',
      'walmartSku',
      'productName',
      'orderDate',
      'address1',
      'address2',
      'city',
      'state',
      'postalCode',
    ],
    ...filters,
    limit: pageSize,
    offset: (page - 1) * pageSize,
    order: [
      ['orderDate', 'DESC'],
      ['id', 'DESC'],
    ],
    distinct: true,
    subQuery: false,
  });
  const numbers = [...new Set(result.rows.map((item) => item.purchase.trackingNumber.trim()))];
  const records = numbers.length
    ? await TrackingCarrier.findAll({ where: { trackingNumber: numbers } })
    : [];
  const byNumber = new Map(records.map((record) => [record.trackingNumber, record]));
  const history = await carrierHistory(
    numbers.map((number) => carrierForHistory(byNumber.get(number), number)),
  );
  return {
    rows: result.rows.map((item) => {
      const number = item.purchase.trackingNumber.trim();
      const record = byNumber.get(number);
      return {
        id: item.id,
        orderNumber: item.order.orderNumber,
        shopName: item.shopName,
        walmartSku: item.walmartSku,
        productName: item.productName,
        orderDate: item.orderDate,
        trackingNumber: item.purchase.trackingNumber,
        carrierName: carrierLabel(record, number),
        ...trackingSummary(record, now, item),
        ...deliveryDisplay(
          record,
          item.purchase.purchaseShipDate,
          history.get(carrierForHistory(record, number)),
        ),
      };
    }),
    total: result.count,
    page,
    pageSize,
  };
}
