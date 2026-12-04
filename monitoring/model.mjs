export const timezone = "America/Sao_Paulo";
const calendar = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", second:"2-digit", hourCycle:"h23" });
export const localTime = seconds => Number.isFinite(seconds) ? calendar.format(new Date(seconds * 1000)).replace(" ", "T") : null;
export const localDay = seconds => localTime(seconds)?.slice(0, 10) ?? null;
const number = value => Number.isFinite(value) ? value : null;
const validResults = new Set(["WIN", "LOSS", "EMPATE", "SEM DADOS", "PENDENTE"]);

export function tradeRecord(trade, scope, instrument = {}) {
  const enteredAt = number(trade.observedAt ?? trade.decisionAt ?? trade.start);
  const settledAt = number(trade.settledAt);
  const result = validResults.has(trade.result) ? trade.result : null;
  const asset = trade.asset ?? instrument.asset ?? null;
  const minutes = trade.expirationMinutes ?? instrument.minutes ?? null;
  const direction = trade.direction === 1 || trade.dir === "CALL" ? "CALL" :
    trade.direction === -1 || trade.dir === "PUT" ? "PUT" : null;
  const decisionAt = number(trade.decisionAt ?? trade.start ?? enteredAt);
  if (enteredAt === null) return null;
  const id = trade.id ? scope + ":" + trade.id : [scope, asset, minutes, direction, decisionAt].join(":");
  const dateAt = settledAt ?? enteredAt;
  return {
    id, scope, asset, minutes, direction, result, dateAt, day: localDay(dateAt),
    enteredAt, settledAt, entryBrasilia:localTime(enteredAt), settlementBrasilia:localTime(settledAt),
    entryPrice:number(trade.entryPrice ?? trade.entry), settlementPrice:number(trade.exitPrice ?? trade.exit),
    stakeCents:number(trade.stake), pnlCents:number(trade.pnl), bankCents:number(trade.balance),
    sampleGroup:localDay(settledAt ?? enteredAt),
  };
}

export function deduplicate(rows) {
  const records = new Map();
  for (const row of rows) {
    if (!row) continue;
    const existing = records.get(row.id);
    if (!existing || (existing.result === "PENDENTE" && row.result !== "PENDENTE")) records.set(row.id, row);
  }
  return [...records.values()].sort((a,b) => a.dateAt - b.dateAt || a.id.localeCompare(b.id));
}

export function summarize(rows, { series = false } = {}) {
  const decided = rows.filter(row => row.result === "WIN" || row.result === "LOSS");
  const settled = rows.filter(row => row.result === "WIN" || row.result === "LOSS" || row.result === "EMPATE");
  const known = settled.filter(row => Number.isFinite(row.pnlCents));
  const wins = decided.filter(row => row.result === "WIN").length;
  const losses = decided.length - wins;
  const gains = known.reduce((sum, row) => sum + Math.max(row.pnlCents, 0), 0);
  const grossLoss = known.reduce((sum, row) => sum + Math.max(-row.pnlCents, 0), 0);
  const pnl = gains - grossLoss;
  const completeMoney = settled.length > 0 && known.length === settled.length;
  let value = 0, peak = 0, drawdown = 0, streak = 0, maxStreak = 0;
  const path = [];
  for (const row of settled) {
    streak = row.result === "LOSS" ? streak + 1 : 0;
    maxStreak = Math.max(maxStreak, streak);
    if (!completeMoney) continue;
    value += row.pnlCents;
    peak = Math.max(peak, value);
    drawdown = Math.max(drawdown, peak - value);
    if (series) path.push({ at:row.dateAt, bankCents:row.bankCents, cumulativePnlCents:value });
  }
  return {
    observations: rows.length, wins, losses, ties: settled.length - decided.length,
    pending: rows.filter(row => row.result === "PENDENTE").length,
    missing: rows.filter(row => row.result === "SEM DADOS").length,
    samples: decided.length,
    observedDays: new Set(decided.map(row => row.sampleGroup)).size,
    winRate: decided.length ? wins / decided.length : null,
    pnlCents: completeMoney ? pnl : null,
    knownPnlCents: known.length ? pnl : null,
    monetarySamples: known.length,
    grossGainCents: completeMoney ? gains : null,
    grossLossCents: completeMoney ? grossLoss : null,
    profitFactor: completeMoney && grossLoss ? gains / grossLoss : null,
    expectancyCents: completeMoney ? pnl / settled.length : null,
    drawdownCents: completeMoney ? drawdown : null,
    consecutiveLosses: settled.length ? streak : null,
    maxConsecutiveLosses: settled.length ? maxStreak : null,
    ...(series ? { path } : {}),
  };
}

export function rank(rows, groups = false) {
  const books = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.scope, row.asset, row.minutes]);
    if (!books.has(key)) books.set(key, []);
    books.get(key).push(row);
  }
  const ranking = [...books.values()].map(book => {
    const [{ scope, asset, minutes }] = book;
    return { scope, asset, minutes, ...summarize(book) };
  }).sort((a,b) => a.scope.localeCompare(b.scope) ||
    (b.expectancyCents ?? -Infinity) - (a.expectancyCents ?? -Infinity) ||
    b.observedDays - a.observedDays || (a.drawdownCents ?? Infinity) - (b.drawdownCents ?? Infinity));
  if (!groups) return ranking;
  return ranking.map(row => ({
    ...row, evidence: row.observedDays < 30 ? "dias observados insuficientes para comparação robusta" : "comparação descritiva",
  }));
}
