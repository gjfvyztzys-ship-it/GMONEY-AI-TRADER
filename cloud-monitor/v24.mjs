const KEY = "v24:state";
const ORIGINAL_INITIAL = 30000;
const INITIAL = 30700;
const CAPITAL_ADJUSTMENT_ID = "v24-capital-307";
const CAPITAL_ADJUSTMENT_AT = 1796323886;
const STAKE = 1000;
const PHASE = "V24.1";
const STRATEGY = "v24.1-btc-reversao-lateral-rsi";
const SOURCE = "Coinbase Exchange BTC-USD";
const DAY = new Intl.DateTimeFormat("sv-SE", {timeZone: "America/Sao_Paulo"});
const BASE = "https://api.exchange.coinbase.com/products/BTC-USD";

async function marketJson(path) {
  const response = await fetch(BASE + path, {signal: AbortSignal.timeout(8000)});
  if (!response.ok) throw Error("Coinbase HTTP " + response.status);
  return response.json();
}

// Read-only market adapter. Prices are denominated in USD.
const market = {
  candles: () => marketJson("/candles?granularity=300"),
  quote: () => marketJson("/ticker")
};

function initialState() {
  return {
    startedAt: null, lastSlot: null, lastRun: null, balance: ORIGINAL_INITIAL,
    peak: ORIGINAL_INITIAL, drawdown: 0, streak: 0, blocked: null,
    checks: 0, failureCount: 0, missedSlots: 0, failures: [], trades: []
  };
}

const hourFormat = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo", hour: "2-digit", hourCycle: "h23"
});
const localHour = seconds => Number(hourFormat.format(new Date(seconds * 1000)));

function phaseBucket(state, slot) {
  const validation = state.validationV241 ??= {
    phase: PHASE, startedAt: slot,
    checksByHour: Array(24).fill(0), failuresByHour: Array(24).fill(0), recentHours: {}
  };
  const hour = Math.floor(slot / 3600) * 3600;
  for (const key of Object.keys(validation.recentHours)) {
    if (Number(key) < hour - 47 * 3600) delete validation.recentHours[key];
  }
  return validation.recentHours[hour] ??= {checks: 0, failures: 0, signals: 0};
}

function phaseStats(state) {
  const phase = state.validationV241;
  const hours = Array.from({length: 24}, (_, hour) => ({
    hour, checks: phase?.checksByHour[hour] ?? 0,
    failures: phase?.failuresByHour[hour] ?? 0,
    signals: 0, wins: 0, losses: 0, ties: 0, pnl: 0
  }));
  for (const trade of state.trades) {
    if (trade.phase !== PHASE) continue;
    const row = hours[trade.entryHour];
    if (!row) continue;
    row.signals++;
    if (trade.result === "WIN") row.wins++;
    if (trade.result === "LOSS") row.losses++;
    if (trade.result === "EMPATE") row.ties++;
    row.pnl += trade.pnl ?? 0;
  }
  return {phase: PHASE, startedAt: phase?.startedAt ?? null, timezone: "America/Sao_Paulo", hours};
}

function applyCapitalAdjustment(state) {
  state.capitalAdjustments ??= [];
  if (state.capitalAdjustments.some(event => event.id === CAPITAL_ADJUSTMENT_ID)) return state;
  const amount = INITIAL - ORIGINAL_INITIAL;
  const previousBalance = state.balance;
  state.balance += amount;
  state.peak += amount;
  state.capitalAdjustments.push({
    id: CAPITAL_ADJUSTMENT_ID, type: "CAPITAL_ADJUSTMENT",
    at: Math.max(CAPITAL_ADJUSTMENT_AT, (state.trades.at(-1)?.settledAt ?? 0) + 1),
    amount, previousBalance, balance: state.balance,
    reason: "Ajuste autorizado da banca inicial simulada para R$307"
  });
  return state;
}

function payout(env) {
  const value = env.V24_PAYOUT_PERCENT ?? "80";
  if (!/^\d{1,3}$/.test(String(value)) || Number(value) < 1 || Number(value) > 100) {
    throw Error("V24_PAYOUT_PERCENT deve ser um inteiro de 1 a 100");
  }
  return Number(value);
}

function candlesThrough(raw, slot) {
  if (!Array.isArray(raw)) throw Error("Formato de velas inválido");
  const candles = raw.filter(v => Array.isArray(v) && v.length === 6 &&
    v.every(Number.isFinite) && v[0] % 300 === 0 && v[0] + 300 <= slot &&
    v[1] > 0 && v[2] >= v[1] && v[3] >= v[1] && v[3] <= v[2] &&
    v[4] >= v[1] && v[4] <= v[2] && v[5] >= 0).sort((a,b) => a[0]-b[0]);
  if (candles.length < 151 || candles.at(-1)[0] !== slot - 300 ||
      candles.some((v,i) => i && v[0] - candles[i - 1][0] !== 300)) {
    throw Error("Histórico descontínuo ou desatualizado");
  }
  return candles;
}

function settle(state, candles, slot, now) {
  const trade = state.trades.at(-1);
  if (!trade || trade.result !== "PENDENTE" || slot < trade.expiresAt) return;
  const candle = candles.find(v => v[0] + 300 === trade.expiresAt);
  if (!candle) {
    if (slot - trade.expiresAt >= 86400) {
      trade.result = "SEM DADOS";
      trade.settledAt = now;
      throw Error("Preço de expiração indisponível para " + trade.id);
    }
    throw Error("Aguardando preço da expiração de " + trade.id);
  }

  trade.exitPrice = candle[4];
  trade.exitPriceAt = candle[0] + 300;
  trade.settledAt = now;
  const move = Math.sign(trade.exitPrice - trade.entryPrice);
  trade.result = !move ? "EMPATE" : move === trade.direction ? "WIN" : "LOSS";
  trade.pnl = trade.result === "WIN" ? trade.stake * trade.payout / 100 :
    trade.result === "LOSS" ? -trade.stake : 0;
  state.balance += trade.pnl;
  trade.balance = state.balance;
  state.peak = Math.max(state.peak, state.balance);
  state.drawdown = Math.max(state.drawdown, state.peak - state.balance);
  if (trade.result === "WIN") state.streak = 0;
  if (trade.result === "LOSS") state.streak++;
  if (INITIAL - state.balance >= 3000) state.blocked = "Queda de R$30 desde a banca inicial";
  else if (state.streak >= 3) state.blocked = "Três perdas consecutivas";
}

export async function runV24(event, env, decide, prices = market, clock = Date.now) {
  const slot = Math.floor(event.scheduledTime / 300000) * 300;
  const now = () => Math.floor(clock() / 1000);
  if (!Number.isFinite(slot) || now() < slot || now() - slot > 120) return;
  const state = applyCapitalAdjustment(await env.AUDIT.get(KEY, "json") || initialState());
  if (state.lastSlot !== null && slot <= state.lastSlot) return;

  const hour = localHour(slot);
  const bucket = phaseBucket(state, slot);
  state.startedAt ??= slot;
  const missed = state.lastSlot === null ? 0 : (slot - state.lastSlot) / 300 - 1;
  if (missed > 0) {
    state.missedSlots = (state.missedSlots ?? 0) + missed;
    state.failures.push({slot, observedAt: now(), message: missed + " janela(s) de coleta sem registro"});
  }
  state.lastSlot = slot;
  state.lastRun = now();
  try {
    const candles = candlesThrough(await prices.candles(), slot);
    settle(state, candles, slot, now());
    state.checks++;
    bucket.checks++;
    state.validationV241.checksByHour[hour]++;
    const day = DAY.format(new Date(slot * 1000));
    const last = state.trades.at(-1);
    if (!state.blocked && last?.day !== day && last?.result !== "PENDENTE") {
      const direction = decide(candles, slot);
      if (direction === 1 || direction === -1) {
        const percent = payout(env);
        const quote = await prices.quote();
        const entryPrice = Number(quote.price);
        const quoteAt = Date.parse(quote.time) / 1000;
        const observedAtMs = clock();
        const observedAt = Math.floor(observedAtMs / 1000);
        if (!(entryPrice > 0) || !Number.isFinite(entryPrice) ||
            !(quoteAt >= slot && quoteAt <= observedAt + 1 && observedAt - quoteAt <= 30) ||
            observedAt - slot > 120) throw Error("Cotação de entrada fora da janela");
        state.trades.push({
          id: PHASE + ":" + STRATEGY + ":" + day, day, strategy: STRATEGY, source: SOURCE,
          phase: PHASE, entryHour: hour,
          direction, stake: STAKE, payout: percent, decisionAt: slot,
          decisionClose: candles.at(-1)[4], entryPrice, quoteAt, observedAt,
          signalLatencyMs: Math.max(0, observedAtMs - event.scheduledTime),
          quoteLatencyMs: Math.max(0, Math.round(observedAtMs - quoteAt * 1000)),
          expiresAt: slot + 900, result: "PENDENTE"
        });
        bucket.signals++;
      }
    }
  } catch (error) {
    state.failureCount++;
    bucket.failures++;
    state.validationV241.failuresByHour[hour]++;
    state.failures.push({slot, observedAt: now(), message: String(error.message).slice(0, 240)});
    console.warn("Falha de coleta V24", error.message);
  }
  state.failures = state.failures.slice(-500);
  await env.AUDIT.put(KEY, JSON.stringify(state));
  return state;
}

function metrics(state) {
  const wins = state.trades.filter(t => t.result === "WIN").length;
  const losses = state.trades.filter(t => t.result === "LOSS").length;
  const ties = state.trades.filter(t => t.result === "EMPATE").length;
  const decided = wins + losses;
  const settled = decided + ties;
  const rate = decided ? wins / decided : 0;
  const z2 = 1.96 ** 2;
  const center = decided ? (rate + z2 / (2 * decided)) / (1 + z2 / decided) : 0;
  const margin = decided ? 1.96 * Math.sqrt((rate * (1 - rate) + z2 / (4 * decided)) / decided) /
    (1 + z2 / decided) : 0;
  return {
    wins, losses, ties, decided, minimumSample: 30,
    operationalPnl: state.balance - INITIAL,
    observedWinRate: decided >= 30 ? rate : null,
    wilson95: decided >= 30 ? [Math.max(0, center-margin), Math.min(1, center+margin)] : null,
    observedExpectancy: settled ? (state.balance - INITIAL) / settled : null
  };
}

export async function statusV24(env) {
  const state = applyCapitalAdjustment(await env.AUDIT.get(KEY, "json") || initialState());
  return Response.json({
    ...state, metrics: metrics(state), validation: phaseStats(state),
    strategy: STRATEGY, mode: "SIMULADO",
    initialBalance: INITIAL, originalInitialBalance: ORIGINAL_INITIAL, stake: STAKE, payout: payout(env)
  }, {headers: {
    "Access-Control-Allow-Origin": "https://gmoney-ai-trader.pages.dev",
    "Cache-Control": "no-store"
  }});
}
