// Use the device's local calendar, including near UTC month boundaries.
export function currentMonth(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

// Include empty intervening months and keep the legacy totals counted once.
export function monthlyTrend(legacy, receipts, today = currentMonth()) {
  const totals = new Map(Object.entries(legacy).map(([month, data]) => [month, data.total]));
  totals.set(today, totals.get(today) ?? 0);
  for (const receipt of receipts) {
    const month = receipt.date.slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) continue;
    if (!receipt.includedInLegacy) totals.set(month, (totals.get(month) ?? 0) + receipt.total);
  }
  const months = [...totals.keys()].sort();
  const end = months.at(-1);
  const result = [];
  for (let month = months[0]; month <= end;) {
    result.push({ month, total: totals.get(month) ?? 0 });
    const [year, number] = month.split('-').map(Number);
    month = number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, '0')}`;
  }
  return result;
}
