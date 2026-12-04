export function recordMonitorCycle(state, book, batch, slot, errors, missed) {
  const monitoring = state.monitorV244 ??= { failureCycles: [] };
  if (errors.length) {
    monitoring.failureCycles.push({ slot, assets: errors.map(error => error.asset), type: "coleta ou execução" });
  }
  const unavailable = (state.rejectionsV243?.recent ?? []).filter(item =>
    item.slot === slot && item.reason === "LIQUIDAÇÃO_INDISPONÍVEL").map(item => item.asset);
  if (unavailable.length) monitoring.failureCycles.push({ slot, assets:[...new Set(unavailable)], type:"liquidação indisponível" });
  if (missed > 0) monitoring.failureCycles.push({ slot, assets:[], type:"janela sem registro" });
  monitoring.failureCycles = monitoring.failureCycles.filter(item => item.slot >= slot - 7 * 86400);
  if (book.pendingJournal !== batch) return;
  const failureRange = batch.daily ? monitoring.failureCycles.filter(item => item.slot >= slot - 90000) : [];
  batch.monitorV244 = {
    primaryBalanceCents: state.balance,
    labs: Object.fromEntries(Object.entries(book.labs).map(([id, lab]) => [id, lab.balance])),
    failureCycles: failureRange,
  };
}
