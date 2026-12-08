import { isWfsOrder } from './order-write-policy.js';
import { eventInstant, nodeTime, pickupTime, signature } from './tracking-delivery.js';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const warehouses = require('../assets/warehouse-cities.json');
const names = require('../assets/seventeen-track-carriers.json');
const aliases = require('../assets/seventeen-track-carrier-aliases.json');
const regions =
  'AL Alabama|AK Alaska|AZ Arizona|AR Arkansas|CA California|CO Colorado|CT Connecticut|DE Delaware|DC District of Columbia|FL Florida|GA Georgia|HI Hawaii|ID Idaho|IL Illinois|IN Indiana|IA Iowa|KS Kansas|KY Kentucky|LA Louisiana|ME Maine|MD Maryland|MA Massachusetts|MI Michigan|MN Minnesota|MS Mississippi|MO Missouri|MT Montana|NE Nebraska|NV Nevada|NH New Hampshire|NJ New Jersey|NM New Mexico|NY New York|NC North Carolina|ND North Dakota|OH Ohio|OK Oklahoma|OR Oregon|PA Pennsylvania|RI Rhode Island|SC South Carolina|SD South Dakota|TN Tennessee|TX Texas|UT Utah|VT Vermont|VA Virginia|WA Washington|WV West Virginia|WI Wisconsin|WY Wyoming|ON Ontario|AB Alberta'
    .toUpperCase()
    .split('|');
const regionCode = new Map(regions.map((r) => [r.slice(3), r.slice(0, 2)]));
const clean = (v) =>
  String(v ?? '')
    .normalize('NFKC')
    .trim()
    .toUpperCase()
    .replace(/[.,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const state = (v) => regionCode.get(clean(v)) || clean(v);
const usStates = new Set(regions.map((r) => r.slice(0, 2)));
const canonicalStreet = (v) =>
  clean(v).replace(
    /\b(STREET|ROAD|AVENUE|BOULEVARD|DRIVE|LANE|COURT|CIRCLE|PARKWAY|HIGHWAY|NORTH|SOUTH|EAST|WEST|APARTMENT|SUITE)\b/g,
    (k) =>
      ({
        STREET: 'ST',
        ROAD: 'RD',
        AVENUE: 'AVE',
        BOULEVARD: 'BLVD',
        DRIVE: 'DR',
        LANE: 'LN',
        COURT: 'CT',
        CIRCLE: 'CIR',
        PARKWAY: 'PKWY',
        HIGHWAY: 'HWY',
        NORTH: 'N',
        SOUTH: 'S',
        EAST: 'E',
        WEST: 'W',
        APARTMENT: 'APT',
        SUITE: 'STE',
      })[k],
  );
function place(a = {}, location = '') {
  // Only parse an unambiguous carrier location in "city, ST [ZIP]" format.
  const match = String(location || '').match(
    /^([^,]+),\s*([A-Za-z ]+?)(?:\s+(\d{5}(?:-\d{4})?))?(?:,\s*(?:US|USA|United States|CA|Canada))?$/i,
  );
  const parsed = match && usStates.has(state(match[2])) ? match : [];
  return {
    city: clean(a?.city || parsed[1]),
    state: state(a?.state || parsed[2]),
    postal: clean(a?.postal_code || parsed[3]).replace(/^(\d{5})-\d{4}$/, '$1'),
    street: canonicalStreet(a?.street),
  };
}
// 签收地点有时只提供一段美式地址文本。仅拆分能确认州和城市的格式。
function deliveryPlace(address, location) {
  const match = String(location || '')
    .trim()
    .match(
      /^(?:(\d[\w-]*\s+[^,]+),\s*)?([^,]+),\s*([A-Za-z ]+?)(?:(?:,\s*|\s+)(\d{5}(?:-\d{4})?))?(?:,\s*(?:US|USA|United States|Canada))?$/i,
    );
  if (!match || !usStates.has(state(match[3]))) return place(address, location);
  return place({
    street: address?.street || match[1],
    city: address?.city || match[2],
    state: address?.state || match[3],
    postal_code: address?.postal_code || match[4],
  });
}
function deliveredAddressMismatch(order, record) {
  const scan = record?.scan;
  if (!order || scan?.state === 'ambiguous') return false;
  if (scan?.destination && Object.values(scan.destination).some(Boolean))
    return addressMismatch(order, scan.destination);
  if (record?.delivery?.delivered && record.delivery.actualAddress)
    return addressMismatch(order, deliveryPlace(null, record.delivery.actualAddress));
  return false;
}
function addressMismatch(order, target) {
  if (!target) return false;
  const expected = place({
    city: order.city,
    state: order.state,
    postal_code: order.postalCode,
    street: order.address1,
  });
  if (
    ['city', 'state', 'postal'].some((k) => expected[k] && target[k] && expected[k] !== target[k])
  )
    return true;
  if (!expected.street || !target.street) return false;
  const base = (s) => s.replace(/\s+(?:APT|UNIT|STE|#)\s*.*$/, '');
  if (base(expected.street) !== base(target.street)) return true;
  const unit = (s) => s.match(/(?:^|\s)(?:APT|UNIT|STE|#)\s*([\w-]+)/)?.[1];
  const actualUnit = unit(target.street),
    expectedUnit = unit([expected.street, canonicalStreet(order.address2)].join(' '));
  return Boolean(actualUnit && expectedUnit && actualUnit !== expectedUnit);
}
function brand(code, name) {
  const values = [aliases[code], names[code], name].filter(Boolean);
  if (!values.length) return null;
  return values.some((v) =>
    /^(?:USPS|United States Postal Service|FedEx|Federal Express|UPS|United Parcel Service|DHL|LaserShip|OnTrac|Yun\s?Express)(?:\b|®)|联邦快递|云途物流/i.test(
      v,
    ),
  );
}

function shipmentDay(info, events) {
  const pickup = pickupTime(info, events);
  if (pickup) return pickup.slice(0, 10);
  // 部分承运商以 Origin Scan 或 Shipment Picked Up 记录实际交运。
  const originDays = events
    .filter((e) =>
      /^(origin scan|shipment picked up|picked up by carrier|accepted at origin)(?:[.\s]|$)/i.test(
        e.description?.trim() || '',
      ),
    )
    .map(nodeTime)
    .filter(Boolean)
    .map((t) => t.slice(0, 10));
  return originDays.sort()[0] || null;
}

function firstTwoMatchWarehouse(events) {
  const timeline = Array.from(events, (e) => {
    const { city, state } = place(e.address, e.location);
    return {
      time: Date.parse(e.time_utc || nodeTime(e)),
      match: Boolean(warehouses[state]?.includes(city)),
    };
  });
  if (timeline.length <= 2) return timeline.some((e) => e.match);
  // 无时间节点也可能占据前两条；仅在前两条可以确认命中时打标。
  const unknown = timeline.filter((e) => !Number.isFinite(e.time));
  const dated = timeline.filter((e) => Number.isFinite(e.time)).sort((a, b) => a.time - b.time);
  const earliest = [
    ...unknown.filter((e) => !e.match),
    ...dated,
    ...unknown.filter((e) => e.match),
  ];
  return earliest.slice(0, 2).some((e) => e.match);
}

export function scanEvidence(entry) {
  const info = entry.track_info || {};
  const providers = Array.isArray(info.tracking?.providers)
    ? info.tracking.providers.filter(Boolean)
    : [];
  const events = providers.flatMap((p) =>
    Array.isArray(p.events) ? p.events.filter(Boolean) : [],
  );
  const eventKey = (e) =>
    JSON.stringify([
      e.time_utc || e.time_iso || e.time_raw || null,
      clean(e.description),
      clean(e.location),
    ]);
  const all = [info.latest_event, ...events].filter(
    (e) =>
      e &&
      (e.time_iso ||
        e.time_utc ||
        e.time_raw?.date ||
        e.description ||
        e.stage ||
        e.sub_status ||
        e.location),
  );
  const distinct = new Map(all.map((e) => [eventKey(e), e]));
  const latest = eventInstant(info.latest_event);
  const times = all.map(eventInstant);
  // 如最新节点未给出可靠时间，不能仅凭某条更早的有时区轨迹断定停滞。
  const lastEventAt =
    Number.isFinite(latest) || times.every(Number.isFinite)
      ? times.reduce(
          (last, t) => (Number.isFinite(t) && (last == null || t > last) ? t : last),
          null,
        )
      : null;
  const { event: signed, actual, hasSignedEvent } = signature(info, all);
  const destination = signed ? deliveryPlace(signed.address, signed.location) : null;
  const codes = providers.map((p) => p.provider?.key);
  const partner =
    (Number(entry.carrier) > 0 &&
      Number(entry.carrier) !== 21051 &&
      (entry.final_carrier === 21051 || codes.includes(21051))) ||
    all.some((e) =>
      /\b(?:usps shipping partner|shipping partner.{0,120}usps|usps.{0,100}shipping partner)\b/i.test(
        e.description || '',
      ),
    ) ||
    ((entry.carrier === 21051 || codes.includes(21051)) &&
      all.some((e) => /\bshipping partner\b/i.test(e.description || '')));
  const primary =
    providers.find((p) => p.provider?.key === entry.carrier)?.provider ||
    providers.at(-1)?.provider;
  const carrier =
    brand(entry.carrier, primary?.key === entry.carrier ? primary?.name : null) ??
    brand(primary?.key, primary?.name);
  const status = info.latest_status?.status || info.latest_event?.stage;
  const subStatus = info.latest_status?.sub_status || info.latest_event?.sub_status || '';
  return {
    state: 'checked',
    count: distinct.size,
    lastEventAt,
    providerStatus: status || null,
    providerSubStatus: subStatus || null,
    delivered: status === 'Delivered' || Boolean(actual || hasSignedEvent),
    shipDay: shipmentDay(info, all),
    partner,
    exception:
      ['DeliveryFailure', 'Exception'].includes(status) ||
      /^(DeliveryFailure|Exception)_/.test(subStatus),
    firstTwoWarehouseMatch: firstTwoMatchWarehouse(distinct.values()),
    destination,
    unsupported: carrier === null ? null : !carrier,
  };
}

function hasStalled(record, now) {
  const scan = record?.scan;
  return (
    scan?.state === 'checked' &&
    scan.count > 0 &&
    !scan.delivered &&
    !record.delivery?.delivered &&
    Number.isFinite(scan.lastEventAt) &&
    now - scan.lastEventAt >= 72 * 60 * 60 * 1000
  );
}

function exceptionReasons(record, now, order) {
  const scan = record?.scan;
  const reasons = [];
  if (scan?.apiError) reasons.push('17TRACK 轨迹查询失败');
  if (scan?.exception) {
    const sub = scan.providerSubStatus || '';
    if (/Refused|Rejected/i.test(sub)) reasons.push('承运商报告包裹被拒收');
    else if (/Return/i.test(sub)) reasons.push('承运商报告包裹退回');
    else if (scan.providerStatus === 'DeliveryFailure' || sub.startsWith('DeliveryFailure_'))
      reasons.push('承运商报告投递失败');
    else reasons.push('承运商报告包裹异常');
  }
  if (scan?.providerStatus === 'Expired') reasons.push('17TRACK 运单追踪已过期');
  if (deliveredAddressMismatch(order, record)) reasons.push('实际送达地址与订单地址不一致');
  if (hasStalled(record, now)) reasons.push('物流轨迹已连续 72 小时未更新');
  return reasons;
}

export function trackingSummary(record, now = Date.now(), order) {
  const logisticsExceptionReasons = exceptionReasons(record, now, order);
  return {
    logisticsStatus: logisticsExceptionReasons.length ? '物流异常' : normalTrackingStatus(record),
    logisticsExceptionReasons,
  };
}

export function trackingStatus(record, now, order) {
  return trackingSummary(record, now, order).logisticsStatus;
}

function normalTrackingStatus(record) {
  const scan = record?.scan;
  if (scan?.delivered || record?.delivery?.delivered) return '已送达';
  if (scan?.state === 'unregistered') return '待注册';
  if (scan?.state !== 'checked') return '待查询';
  if (scan.count <= 1 || ['InfoReceived', 'NotFound'].includes(scan.providerStatus))
    return '待发货';
  if (scan.providerStatus || record?.delivery?.pickup || scan.count > 1) return '在途中';
  return '待查询';
}

export function customTrackingReview(row, record, now = Date.now()) {
  const number = String(row.trackingNumber || '').trim();
  const scan = number ? record?.scan : null;
  const pendingRegistration = scan?.state === 'unregistered';
  if (row.platformOrderStatus !== '已确认' || isWfsOrder(row))
    return { reasons: [], upcoming: null, pendingRegistration };
  const due =
    Date.parse(String(row.platformShipDate || '').slice(0, 10) + 'T00:00:00-08:00') - 3 * 86400000;
  if (!number && !Number.isFinite(due)) return null;
  const reasons = [];
  if (/^TBA[0-9A-Z]+$/i.test(number)) reasons.push('TBA 单号');
  const shipDay = scan?.shipDay || record?.delivery?.pickup?.slice(0, 10);
  if (row.orderDate && shipDay && row.orderDate >= shipDay)
    reasons.push('出单日期未早于物流发货日期');
  if (scan?.partner) reasons.push('USPS 合作伙伴单号');
  let timedReason = number ? null : '尚未填写内部物流单号';
  if (scan?.state === 'checked' && Number.isFinite(due)) {
    if (scan.count === 1) timedReason = '仅一条物流轨迹';
    if (scan.count === 0) timedReason = '查不到物流轨迹';
  }
  if (timedReason && now >= due) reasons.push(timedReason);
  if (scan?.exception) reasons.push('物流异常');
  if (number && hasStalled(record, now)) reasons.push('物流轨迹已连续 72 小时未更新');
  if (number && deliveredAddressMismatch(row, record)) reasons.push('实际送达地址与订单地址不一致');
  if (scan?.firstTwoWarehouseMatch) reasons.push('最早两条物流轨迹中有城市及州匹配 WFS/FBA 仓库');
  if (
    scan?.unsupported ||
    (scan?.unsupported == null && !record?.estimated && brand(record?.registeredCode) === false)
  )
    reasons.push('承运商不在平台常用名单');
  return {
    reasons,
    upcoming: timedReason && now < due ? { reason: timedReason, at: due } : null,
    pendingRegistration,
  };
}
