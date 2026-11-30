import { config } from '../config.js';
import { AppError, assert } from '../errors.js';
import { getItem } from './orders.js';
import { Op, col, fn, where as sqlWhere } from 'sequelize';
import { createRequire } from 'node:module';
import { Order, OrderItem, Purchase, Store, TrackingCarrier } from '../models.js';

const carrierNames = createRequire(import.meta.url)('../assets/seventeen-track-carriers.json');

function carrierLabel(record) {
  if (!record) return null;
  const carriers = record.providers?.length
    ? record.providers
    : record.registeredCode
      ? [{ code: record.registeredCode }]
      : [];
  const names = carriers.map(({ code, name }) => {
    const label = carrierNames[code] || name || `承运商编码 ${code}`;
    return record.estimated && code === record.registeredCode ? `${label}（推测）` : label;
  });
  return [...new Set(names)].join(' / ') || null;
}

async function rememberCarrier(trackNo, changes) {
  if (changes) await TrackingCarrier.upsert({ trackingNumber: trackNo, ...changes });
  return carrierLabel(await TrackingCarrier.findByPk(trackNo));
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
  '-18019903': '无法自动识别承运商，请填写承运商编码后重新注册',
  '-18019907': '已达到 17TRACK 每日追踪上限',
  '-18019908': '17TRACK 追踪额度已用完',
  '-18019909': '运单暂无轨迹，请稍后刷新',
  '-18019910': '承运商编码不正确',
  '-18019911': '该承运商暂不支持注册此运单',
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

async function currentTrackNo(itemId, user) {
  const item = await getItem(itemId, user);
  const trackNo = String(item.trackingNumber || '').trim();
  assert(trackNo, '该商品明细尚未填写内部物流单号');
  assert(
    /^[A-Za-z0-9-]{5,50}$/.test(trackNo),
    '17TRACK 单号需要 5 至 50 位字母、数字或连字符，请检查内部物流单号',
  );
  return trackNo;
}

export async function getTracking(itemId, user, options) {
  const trackNo = await currentTrackNo(itemId, user);
  const data = await seventeenTrackRequest('gettrackinfo', [{ number: trackNo }], options);
  const rejected = data.rejected
    .filter((entry) => entry?.number === trackNo)
    .map((entry) => {
      const error = trackingError(entry.error);
      return { error: { code: error.code, msg: error.message } };
    });
  const accepted = data.accepted.filter((entry) => entry?.number === trackNo);
  const shipments = accepted.map(publicShipment);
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
  return {
    trackNo,
    shipments,
    carrierName: await rememberCarrier(trackNo, providers.length ? { providers } : null),
    rejected,
    canRegister: !shipments.length && rejected.some((entry) => entry.error.code === -18019902),
  };
}

export async function registerTracking(itemId, user, options = {}) {
  const trackNo = await currentTrackNo(itemId, user);
  const { carrier } = options;
  assert(
    carrier === undefined || (Number.isSafeInteger(carrier) && carrier > 0),
    '承运商编码必须是正整数',
  );
  const data = await seventeenTrackRequest(
    'register',
    [{ number: trackNo, ...(carrier === undefined ? {} : { carrier }) }],
    options,
  );
  const rejection = data.rejected.find((entry) => entry?.number === trackNo);
  const alreadyRegistered = rejection?.error?.code === -18019901;
  const registration = data.accepted.find((entry) => entry?.number === trackNo);
  const accepted = Boolean(registration) || alreadyRegistered;
  assert(accepted || rejection, '17TRACK 未返回该运单的注册结果，请稍后重试', 502);
  return {
    trackNo,
    accepted,
    alreadyRegistered,
    carrierName: await rememberCarrier(
      trackNo,
      Number.isSafeInteger(registration?.carrier) && registration.carrier > 0
        ? {
            registeredCode: registration.carrier,
            estimated: registration.origin === 3,
            providers: null,
          }
        : null,
    ),
    rejection: accepted ? null : trackingError(rejection.error),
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
      attributes: ['trackingNumber'],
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
      where: { ownerId: user.id },
    });
  const result = await OrderItem.findAndCountAll({
    attributes: ['id', 'shopName', 'walmartSku', 'productName', 'orderDate'],
    where,
    include,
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
  const byNumber = new Map(records.map((record) => [record.trackingNumber, carrierLabel(record)]));
  return {
    rows: result.rows.map((item) => ({
      id: item.id,
      orderNumber: item.order.orderNumber,
      shopName: item.shopName,
      walmartSku: item.walmartSku,
      productName: item.productName,
      orderDate: item.orderDate,
      trackingNumber: item.purchase.trackingNumber,
      carrierName: byNumber.get(item.purchase.trackingNumber.trim()) || null,
    })),
    total: result.count,
    page,
    pageSize,
  };
}
