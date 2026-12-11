import test from 'node:test';
import assert from 'node:assert/strict';
import { nextOrderWarningTime } from '../src/utils/orderWarningSchedule.js';
import {
  shippingDeadline,
  orderShippingWarning,
  shippingRemainingHours,
  countShippingWarnings,
} from '../src/utils/shippingWarning.js';
import { purchaseWarning } from '../src/utils/purchaseWarning.js';

const hour = 3600000;
const row = { platformOrderStatus: '已确认', platformShipDate: '2026-12-11' };
const deadline = shippingDeadline(row.platformShipDate);

test('发货预警仅在48/24小时、整小时和逾期边界更新，保留原显示', () => {
  for (const [now, next] of [
    [deadline - 50 * hour, deadline - 48 * hour],
    [deadline - 48 * hour, deadline - 47 * hour],
    [deadline - 24 * hour - 10, deadline - 24 * hour],
    [deadline - 24 * hour, deadline - 23 * hour],
    [deadline - 1, deadline],
    [deadline, deadline + 1],
    [deadline + 1, null],
  ]) {
    assert.equal(nextOrderWarningTime([row], [], null, now), next);
    if (next) {
      const display = (time) => {
        const warning = orderShippingWarning(row, time);
        return [warning, warning ? shippingRemainingHours(row.platformShipDate, time) : ''];
      };
      assert.deepEqual(display(now), display(next - 1));
      assert.notDeepEqual(display(now), display(next));
    }
  }
});

test('非当前页的日期分组仍准时更新顶部计数', () => {
  const dates = [{ date: row.platformShipDate, count: 7 }];
  const now = deadline - 25 * hour;
  assert.equal(nextOrderWarningTime([], dates, null, now), deadline - 24 * hour);
  assert.deepEqual(countShippingWarnings(dates, now), { yellow: 7, orange: 0, red: 0 });
  assert.deepEqual(countShippingWarnings(dates, deadline - 24 * hour), {
    yellow: 0,
    orange: 7,
    red: 0,
  });
});

test('未填单号等待0.1小时及24/48小时阈值保持准确，不更新采购中等待计时', () => {
  const confirmed = Date.parse('2026-12-10T03:07:23Z');
  const item = {
    purchaseStatus: '采购成功（未出跟踪号）',
    purchaseConfirmedAt: new Date(confirmed).toISOString(),
  };
  for (const duration of [0.1, 24, 48]) {
    const next = confirmed + duration * hour;
    assert.equal(nextOrderWarningTime([item], [], null, next - 1), next);
    assert.notDeepEqual(purchaseWarning(item, next - 1), purchaseWarning(item, next));
  }
  assert.equal(
    nextOrderWarningTime([{ ...item, trackingNumber: '123' }], [], null, confirmed),
    null,
  );
  assert.equal(
    nextOrderWarningTime([{ ...item, purchaseStatus: '采购中' }], [], null, confirmed),
    null,
  );
});

test('定制提醒及分配汇总午夜失效取最早变化，后台恢复后跳过已过边界', () => {
  const now = Date.parse('2026-12-11T15:59:00Z');
  const summary = { expiresAt: '2026-12-11T16:00:00Z' };
  const item = { customTracking: { upcoming: { at: now + 30000 } } };
  assert.equal(nextOrderWarningTime([item], [], summary, now), now + 30000);
  assert.equal(nextOrderWarningTime([item], [], summary, now + 40000), now + 60000);
  assert.equal(nextOrderWarningTime([item], [], summary, now + 60000), null);
  assert.equal(
    nextOrderWarningTime(
      [{ platformOrderStatus: '已发货', platformShipDate: row.platformShipDate }],
      [],
      null,
      deadline - hour,
    ),
    null,
  );
});

test('连续模拟48小时，预警和等待文本与原每秒计算结果一致', () => {
  const start = deadline - 48 * hour;
  const items = [
    {
      ...row,
      purchaseStatus: '采购成功（未出跟踪号）',
      purchaseConfirmedAt: new Date(start - 20000).toISOString(),
    },
  ];
  const dates = [{ date: row.platformShipDate, count: 17 }];
  let shownAt = start;
  let next = nextOrderWarningTime(items, dates, null, shownAt);
  let updates = 0;
  const view = (now) =>
    JSON.stringify([
      orderShippingWarning(row, now),
      shippingRemainingHours(row.platformShipDate, now),
      purchaseWarning(items[0], now),
      countShippingWarnings(dates, now),
    ]);
  for (let now = start; now <= deadline + 1000; now += 1000) {
    while (next !== null && next <= now) {
      shownAt = next;
      next = nextOrderWarningTime(items, dates, null, shownAt);
      updates++;
    }
    assert.equal(view(shownAt), view(now));
  }
  assert.ok(updates < 600, `48小时只需边界更新，实际${updates}次`);
});
