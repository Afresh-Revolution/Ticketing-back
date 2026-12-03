function amount(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

export function campaignEfficiency(row) {
  const visits = amount(row.visits);
  const paidOrders = amount(row.paid_orders);
  const attributedSales = amount(row.attributed_sales);
  const reconciled = amount(row.reconciled_minor);
  const budget = amount(row.budget_minor);
  return {
    cost_per_click_minor: visits ? reconciled / visits : null,
    cost_per_acquisition_minor: paidOrders ? reconciled / paidOrders : null,
    roas: reconciled ? (attributedSales * 100) / reconciled : null,
    budget_utilization: budget ? amount(row.booked_minor) / budget : 0,
  };
}
