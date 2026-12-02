const dayMs = 86400000;

// ISO 日期保留承运商给出的当地时间和精度；不为缺失时区的轨迹补时区。
function timestamp(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\d(?:[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/.test(
      value,
    )
  )
    return null;
  const date = value.slice(0, 10);
  const ms = Date.parse(date);
  return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(date) ? value : null;
}

export function nodeTime(node) {
  const raw = node?.time_raw;
  const local = raw?.time ? raw.date + 'T' + raw.time + (raw.timezone || '') : raw?.date;
  return timestamp(node?.time_iso) || timestamp(node?.time_utc) || timestamp(local);
}

// 仅在承运商给出时区或明确标为 UTC 时，将轨迹时间转换为绝对时间。
export function eventInstant(node) {
  const utc = timestamp(node?.time_utc);
  const raw = node?.time_raw;
  const local = raw?.time && timestamp(raw.date + 'T' + raw.time + (raw.timezone || ''));
  for (const value of [utc, timestamp(node?.time_iso), local]) {
    if (!value || value.length <= 10) continue;
    const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/.test(value);
    if (!zoned && value !== utc) continue;
    return Date.parse(value.replace(' ', 'T') + (zoned ? '' : 'Z'));
  }
  return null;
}

function trackingEvents(info) {
  const providers = Array.isArray(info.tracking?.providers) ? info.tracking.providers : [];
  return [
    info.latest_event,
    ...providers.flatMap((p) => (Array.isArray(p?.events) ? p.events : [])),
  ].filter(Boolean);
}

function stageTime(info, stage, events) {
  const milestones = Array.isArray(info.milestone) ? info.milestone : [];
  return (
    milestones
      .filter((e) => e?.key_stage === stage)
      .map(nodeTime)
      .find(Boolean) ||
    events.map(nodeTime).find(Boolean) ||
    null
  );
}

export function pickupTime(info, events = trackingEvents(info)) {
  const pickups = events.filter(
    (e) => e.stage === 'PickedUp' || e.sub_status === 'InTransit_PickedUp',
  );
  return stageTime(
    info,
    'PickedUp',
    pickups.sort(
      (a, b) => (Date.parse(nodeTime(a)) || Infinity) - (Date.parse(nodeTime(b)) || Infinity),
    ),
  );
}

function deliveryEventAddress(event) {
  const address = event.address || {};
  const clean = (v) => (typeof v === 'string' ? v.trim().slice(0, 500) : '');
  const street = clean(address.street);
  const location = clean(event.location);
  const parts = [street, address.city, address.state, address.postal_code, address.country]
    .map(clean)
    .filter(Boolean);
  if (!street && location) {
    const normalized = location.toLowerCase();
    return [location, ...new Set(parts.filter((p) => !normalized.includes(p.toLowerCase())))].join(
      ', ',
    );
  }
  return [...new Set(parts)].join(', ') || null;
}

function sameTime(a, b) {
  return a === b || Date.parse(a) === Date.parse(b);
}

function signedEvent(events, actual) {
  // 多家承运商可能重复上报同一签收节点，优先采用带街道的记录。
  const matching = events.filter((e) => {
    const time = nodeTime(e);
    return !time || !actual || sameTime(time, actual);
  });
  const detailed = matching.find(
    (e) => typeof e.address?.street === 'string' && e.address.street.trim(),
  );
  return detailed || matching.find((e) => deliveryEventAddress(e)) || null;
}

export function signature(info, events = trackingEvents(info), previousTime = null) {
  const signed = events.filter(
    (e) => e.stage === 'Delivered' || e.sub_status === 'Delivered_Other',
  );
  const actual = stageTime(info, 'Delivered', signed) || previousTime;
  // 部分签收节点没有 stage，但其时间与本次签收里程碑一致。
  const latest = info.latest_event;
  if (
    actual &&
    info.latest_status?.status === 'Delivered' &&
    latest &&
    !latest.stage &&
    !latest.sub_status &&
    sameTime(nodeTime(latest), actual)
  )
    signed.push(latest);
  return { actual, event: signedEvent(signed, actual), hasSignedEvent: signed.length > 0 };
}

function shipDay(purchaseShipDate) {
  if (!purchaseShipDate) return null;
  const date = new Date(purchaseShipDate);
  return Number.isFinite(date.getTime())
    ? date.toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
    : null;
}

export function deliverySnapshot(info, purchaseShipDate, prior) {
  const metrics = info.time_metrics || {};
  const edd = metrics.estimated_delivery_date;
  const from = timestamp(edd?.from);
  const to = timestamp(edd?.to);
  const estimated =
    from || to
      ? {
          from,
          to,
          source:
            edd.source === 'Official' ? 'carrier' : edd.source === '17TRACK' ? '17track' : 'api',
        }
      : null;
  const events = trackingEvents(info);
  const { actual, event, hasSignedEvent } = signature(info, events, prior?.delivery?.actual);
  const sameSignature = sameTime(actual, prior?.delivery?.actual);
  const actualAddress =
    (event && deliveryEventAddress(event)) ||
    (sameSignature && prior?.delivery?.actualAddress) ||
    null;
  const pickup = pickupTime(info, events) || prior?.delivery?.pickup || null;
  const delivered = Boolean(
    actual || actualAddress || hasSignedEvent || info.latest_status?.status === 'Delivered',
  );
  let transitDays = actual ? (prior?.transitDays ?? null) : null;
  if (actual) {
    if (Number.isSafeInteger(metrics.days_of_transit_done) && metrics.days_of_transit_done >= 0)
      transitDays = metrics.days_of_transit_done;
    else {
      const start = pickup?.slice(0, 10) || shipDay(purchaseShipDate);
      const days = (Date.parse(actual.slice(0, 10)) - Date.parse(start)) / dayMs;
      if (Number.isFinite(days) && days >= 0) transitDays = days;
    }
  }
  return { delivery: { estimated, actual, actualAddress, pickup, delivered }, transitDays };
}

export function deliveryDisplay(record, purchaseShipDate, history) {
  const snapshot = record?.delivery || {};
  const actualDelivery = snapshot.actual || null;
  let estimatedDelivery = snapshot.estimated || null;
  const start = snapshot.pickup?.slice(0, 10) || shipDay(purchaseShipDate);
  if (!estimatedDelivery && !snapshot.delivered && start) {
    const earliest = history ? Math.max(0, Math.floor(history.mean - history.deviation)) : 10;
    const latest = history ? Math.ceil(Number(history.mean) + Number(history.deviation)) : 15;
    const offset = (days) => new Date(Date.parse(start) + days * dayMs).toISOString().slice(0, 10);
    estimatedDelivery = {
      from: offset(earliest),
      to: offset(latest),
      source: history ? 'history' : 'default',
      samples: Number(history?.samples || 0),
    };
  }
  return {
    estimatedDelivery,
    actualDelivery,
    actualDeliveryAddress: snapshot.actualAddress || null,
    delivered: Boolean(snapshot.delivered),
  };
}
