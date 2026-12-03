import test from 'node:test';
import assert from 'node:assert/strict';
import { campaignEfficiency } from './growthMetrics.js';

test('campaign efficiency uses reconciled spend, attributed sales and booked budget', () => {
  assert.deepEqual(campaignEfficiency({
    visits: 20,
    paid_orders: 4,
    attributed_sales: 10000,
    reconciled_minor: 200000,
    budget_minor: 500000,
    booked_minor: 250000,
  }), {
    cost_per_click_minor: 10000,
    cost_per_acquisition_minor: 50000,
    roas: 5,
    budget_utilization: 0.5,
  });
});

test('campaign efficiency reports unavailable ratios when there is no denominator', () => {
  assert.deepEqual(campaignEfficiency({
    visits: 0,
    paid_orders: 0,
    attributed_sales: 0,
    reconciled_minor: 0,
    budget_minor: 0,
    booked_minor: 0,
  }), {
    cost_per_click_minor: null,
    cost_per_acquisition_minor: null,
    roas: null,
    budget_utilization: 0,
  });
});
