import { test } from 'node:test';
import assert from 'node:assert/strict';
import { purchaseTimerPatch } from '../src/lib/purchase-timer.js';
import { migratePurchaseStarted } from '../src/migrations/purchase-started.js';
import { afterSaleWait, purchasingWait } from '../../frontend/src/utils/waitingTime.js';

const start = new Date('2026-12-01T16:00:00Z');
const hour = 3600000;

test('采购中进入计时、重复保存保留、退出清空、再次进入重计', () => {
  const current = purchaseTimerPatch(null, { purchaseStatus: '采购中' }, { now: start });
  assert.equal(current.purchaseStartedAt, start);
  const later = new Date(+start + 24 * hour);
  assert.equal(
    purchaseTimerPatch(current, { purchaseStatus: '采购中' }, { now: later }).purchaseStartedAt,
    start,
  );
  assert.deepEqual(purchaseTimerPatch(current, { purchaseNote: '备注' }), { purchaseNote: '备注' });
  for (const status of [null, '采购失败', '采购成功（未出跟踪号）']) {
    const exited = purchaseTimerPatch(current, { purchaseStatus: status }, { now: later });
    assert.equal(exited.purchaseStartedAt, null);
    assert.equal(purchasingWait(exited, +later), '');
    assert.equal(
      purchaseTimerPatch(exited, { purchaseStatus: '采购中' }, { now: later }).purchaseStartedAt,
      later,
    );
  }
});

test('采购等待完整小时跨天计数，历史时间缺失不补写', () => {
  const legacy = { purchaseStatus: '采购中' };
  assert.equal(purchaseTimerPatch(legacy, legacy).purchaseStartedAt, null);
  assert.equal(purchasingWait(legacy), '采购中 · 起始时间未记录');
  const row = { ...legacy, purchaseStartedAt: start };
  assert.equal(purchasingWait(row, +start + hour - 1), '采购中 · 已等待0小时');
  assert.equal(purchasingWait(row, +start + 49 * hour), '采购中 · 已等待49小时');
  assert.equal(purchasingWait(row, +start - hour), '采购中 · 已等待0小时');
});

test('售后12/24/36/48小时临界点仅显示最高档，完毕隐藏、重开重计', () => {
  const ticket = { status: 'open', createdAt: start };
  assert.equal(afterSaleWait(ticket, +start + 12 * hour - 1), null);
  for (const threshold of [12, 24, 36, 48]) {
    assert.equal(afterSaleWait(ticket, +start + threshold * hour).text, `已超${threshold}小时`);
    if (threshold > 12)
      assert.equal(
        afterSaleWait(ticket, +start + threshold * hour - 1).text,
        `已超${threshold - 12}小时`,
      );
  }
  assert.equal(afterSaleWait(ticket, +start + 100 * hour).text, '已超48小时');
  assert.equal(afterSaleWait({ ...ticket, status: 'completed' }, +start + 100 * hour), null);
  assert.equal(
    afterSaleWait(
      { ...ticket, processingStartedAt: new Date(+start + 99 * hour) },
      +start + 100 * hour,
    ),
    null,
  );
  assert.equal(afterSaleWait({ status: 'open' }), null);
});

test('采购起始时间增量迁移幂等，不回填历史', async () => {
  const columns = {};
  let added = 0;
  const query = {
    async describeTable() {
      return columns;
    },
    async addColumn(table, key, spec) {
      assert.equal(table, 'purchases');
      assert.equal(key, 'purchaseStartedAt');
      assert.equal(spec.allowNull, true);
      columns[key] = spec;
      added++;
    },
  };
  await migratePurchaseStarted(query);
  await migratePurchaseStarted(query);
  assert.equal(added, 1);
});
