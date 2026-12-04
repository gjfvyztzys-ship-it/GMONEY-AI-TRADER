import { labBook, dayBook, addExperimental, closeExperimental, beginExperimentalCycle, finishExperimentalCycle, journalKey, MAX_ARCHIVE_BYTES } from "./experimental.mjs";
import { recordMonitorCycle } from "./monitor-audit.mjs";
import { markets, cyclePrices, forexWeeklySession } from "./markets.mjs";

const KEY = "v24:state";
const ORIGINAL_INITIAL = 30000;
const INITIAL = 30700;
const CAPITAL_ADJUSTMENT_ID = "v24-capital-307";
const CAPITAL_ADJUSTMENT_AT = 1796323886;
const STAKE = 1000;
const PHASE = "V24.3";
const EXPIRATIONS = [5, 10, 15];
const MAX_SIGNAL_AGE = 45;
const MIN_DECIDED = 30;
// One-sided nominal 95% family coverage for 30 registered comparisons.
const SELECTION_Z = 2.935199469;
const STRATEGY = "v24.1-btc-reversao-lateral-rsi";
const DAY = new Intl.DateTimeFormat("sv-SE", {timeZone: "America/Sao_Paulo"});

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
  const validation = state.validationV243 ??= {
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
  const phase = state.validationV243;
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

function settle(state, candles, slot, now, enforceProtection = true, trade = state.trades.at(-1)) {
  if (!trade || trade.result !== "PENDENTE" || slot < trade.expiresAt) return;
  const candle = candles.find(v => v[0] + 300 === trade.expiresAt);
  if (!candle) {
    if (slot - trade.expiresAt >= 86400) {
      trade.result = "SEM DADOS";
      trade.settledAt = now;
      return "Preço de expiração indisponível para " + trade.id;
    }
    return "Aguardando preço da expiração de " + trade.id;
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
  if (!enforceProtection) return;
  if (trade.result === "WIN") state.streak = 0;
  if (trade.result === "LOSS") state.streak++;
  if (INITIAL - state.balance >= 3000) state.blocked = "Queda de R$30 desde a banca inicial";
  else if (state.streak >= 3) state.blocked = "Três perdas consecutivas";
}

function labsFor(state) {
  return state.multiAssetLabsV243 ??= Object.fromEntries(markets.flatMap(market =>
    EXPIRATIONS.map(minutes => [market.asset + ":M" + minutes, {
      asset: market.asset, minutes, phase: PHASE,
      balance: INITIAL, peak: INITIAL, drawdown: 0, trades: []
    }])
  ));
}

function rejection(state, slot, asset, reason) {
  const audit = state.rejectionsV243 ??= {totals: {}, recent: []};
  const counts = audit.totals[asset] ??= {};
  counts[reason] = (counts[reason] ?? 0) + 1;
  audit.recent.push({slot, asset, reason});
  if (state.experimentalV243) {
    const daily = dayBook(state.experimentalV243, DAY.format(slot * 1000));
    daily.rejections[reason] = (daily.rejections[reason] ?? 0) + 1;
  }
}


function wilson(wins, decided, z) {
  const p = wins / decided;
  const zz = z * z;
  const denominator = 1 + zz / decided;
  const center = (p + zz / (2 * decided)) / denominator;
  const margin = z * Math.sqrt(p * (1 - p) / decided + zz / (4 * decided ** 2)) / denominator;
  return [Math.max(0, center - margin), Math.min(1, center + margin)];
}

function labStats(lab, percent) {
  const {wins, losses, ties, missing, pnl, streak, maxStreak} = lab.stats;
  const decided = wins + losses;
  const settled = decided + ties;
  const evidenceDecided = lab.evidence.wins + lab.evidence.losses;
  const lower = evidenceDecided >= MIN_DECIDED
    ? wilson(lab.evidence.wins, evidenceDecided, SELECTION_Z)[0] : null;
  const breakEven = 100 / (100 + percent);
  return {
    asset:lab.asset, minutes:lab.minutes, samples:lab.samples,
    wins, losses, ties, missing, decided, streak, maxStreak,
    operationalPnl:pnl, observedWinRate:decided >= MIN_DECIDED ? wins / decided : null,
    wilson95:decided >= MIN_DECIDED ? wilson(wins, decided, 1.96) : null,
    observedExpectancy:settled ? pnl / settled : null,
    evidenceDecided, evidenceWins:lab.evidence.wins, evidenceLosses:lab.evidence.losses,
    evidencePnl:lab.evidence.pnl,
    balance:lab.balance, drawdown:lab.drawdown, returnRate:(lab.balance - INITIAL) / INITIAL,
    selectionLowerBound:lower, breakEven,
    eligible:lower !== null && lower > breakEven && lab.evidence.pnl > 0
  };
}

function available(account, day) {
  const last = account.trades.at(-1);
  return last?.day !== day && last?.result !== "PENDENTE";
}

async function sampleEntry(prices, market, clock, event, slot, day, hour, direction, lastClose, percent) {
  const quote = await prices.quote(market.asset);
  const entryPrice = Number(quote.price);
  const quoteAt = Date.parse(quote.time) / 1000;
  const observedAtMs = clock();
  const observedAt = Math.floor(observedAtMs / 1000);
  const validUntil = slot + MAX_SIGNAL_AGE;
  if (!(entryPrice > 0) || !Number.isFinite(entryPrice) ||
      !(quoteAt >= slot && quoteAt <= observedAt + 1 && observedAt - quoteAt <= 30) ||
      observedAtMs > validUntil * 1000) throw Error("Sinal descartado: cotação fora da janela válida");
  return {
    day, asset:market.asset, strategy: STRATEGY, source: market.source, phase: PHASE, entryHour: hour,
    direction, stake: STAKE, payout: percent, decisionAt: slot,
    decisionClose: lastClose, entryPrice, quoteAt, observedAt, validUntil,
    signalLatencyMs: Math.max(0, observedAtMs - event.scheduledTime),
    quoteLatencyMs: Math.max(0, Math.round(observedAtMs - quoteAt * 1000)),
    result: "PENDENTE"
  };
}

function entryFor(entry, scope, minutes) {
  return {
    ...entry, id: PHASE + ":" + scope + ":" + entry.asset + ":M" + minutes + ":" + entry.decisionAt,
    expirationMinutes: minutes, expiresAt: entry.decisionAt + minutes * 60
  };
}

export async function runV24(event, env, decide, prices = cyclePrices(), clock = Date.now) {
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
  const day = DAY.format(new Date(slot * 1000));
  const legacy = labsFor(state);
  const book = labBook(state, legacy);
  const labs = book.labs;
  const batch = await beginExperimentalCycle(book, env, slot);
  const percent = payout(env);
  const accountTrade = state.trades.at(-1);
  const openPrimaryAsset = accountTrade?.result === "PENDENTE" ? accountTrade.asset ?? "BTC/USD" : null;

  const forexOpen = forexWeeklySession(slot);
  const sourceStatus = state.sourcesV243 ??= {};
  const evaluations = await Promise.all(markets.map(async market => {
    const {asset} = market;
    if (market.kind === "FOREX_CONVENCIONAL" && !forexOpen) {
      rejection(state, slot, asset, "MERCADO_FECHADO");
      return null;
    }
    if (!market.active || market.otc) {
      rejection(state, slot, asset, "FONTE_GRATUITA_NÃO_VERIFICADA");
      return null;
    }
    const assetLabs = EXPIRATIONS.map(minutes => labs[asset + ":M" + minutes]);
    const source = sourceStatus[asset] ??= {checks: 0, failures: 0, lastValidCandles: null};
    source.lastChecked = slot;
    try {
      const candles = candlesThrough(await prices.candles(asset), slot);
      source.checks++;
      source.lastValidCandles = slot;
      const problems = [openPrimaryAsset === asset ? settle(state, candles, slot, now()) : null];
      for (const lab of assetLabs) {
        const old = legacy[asset + ":M" + lab.minutes].trades.at(-1);
        const legacyPending = old?.result === "PENDENTE" ? [old] : [];
        for (const trade of [...legacyPending, ...lab.pending]) {
          problems.push(settle(lab, candles, slot, now(), false, trade));
          if (trade.result !== "PENDENTE") {
            if (trade === old) trade.evidenceSample = true;
            closeExperimental(book, lab, trade, batch);
          }
        }
        lab.pending = lab.pending.filter(trade => trade.result === "PENDENTE");
      }
      const settlementErrors = problems.filter(Boolean);
      if (settlementErrors.length) rejection(state, slot, asset, "LIQUIDAÇÃO_INDISPONÍVEL");
      if ((book.storedBytes ?? 0) >= MAX_ARCHIVE_BYTES) {
        rejection(state, slot, asset, "LIMITE_DE_ARQUIVO_KV");
        return {checked:true};
      }
      const output = decide(candles, slot);
      const direction = typeof output === "number" ? output : output.direction;
      if (direction !== 1 && direction !== -1) {
        rejection(state, slot, asset, output.reason ?? "FILTROS_TÉCNICOS");
        return {checked:true};
      }
      if (clock() > (slot + MAX_SIGNAL_AGE) * 1000) {
        rejection(state, slot, asset, "SINAL_ATRASADO");
        return {checked:true};
      }

      const eligible = assetLabs.map(lab => labStats(lab, percent)).filter(stats => stats.eligible);
      if (!eligible.length) rejection(state, slot, asset, "EVIDÊNCIA_INSUFICIENTE");
      let entry;
      try {
        entry = await sampleEntry(prices, market, clock, event, slot, day, hour, direction,
          candles.at(-1)[4], percent);
      } catch (error) {
        rejection(state, slot, asset, "COTAÇÃO_DE_ENTRADA_INVÁLIDA");
        return {checked:true, error:error.message, asset};
      }
      for (const lab of assetLabs) addExperimental(book, lab, entryFor(entry, "lab", lab.minutes), batch);
      return {checked:true, entry, eligible};
    } catch (error) {
      source.failures++;
      rejection(state, slot, asset, "VELAS_INCOMPLETAS_OU_FONTE_INDISPONÍVEL");
      return {asset, error:error.message};
    }
  }));

  if (evaluations.some(result => result?.checked)) {
    state.checks++;
    bucket.checks++;
    state.validationV243.checksByHour[hour]++;
  }
  const errors = evaluations.filter(result => result?.error);
  if (errors.length) {
    state.failureCount++;
    bucket.failures++;
    state.validationV243.failuresByHour[hour]++;
    state.failures.push({slot, observedAt:now(), message:errors.map(e => e.asset + ": " + e.error).join("; ").slice(0,240)});
  }
  const opportunities = evaluations.flatMap(result => result?.entry && clock() <= result.entry.validUntil * 1000
    ? result.eligible.map(evidence => ({entry:result.entry, evidence})) : []);
  opportunities.sort((a, b) =>
    b.evidence.selectionLowerBound - a.evidence.selectionLowerBound ||
    b.evidence.returnRate - a.evidence.returnRate ||
    a.evidence.drawdown - b.evidence.drawdown ||
    b.evidence.evidenceDecided - a.evidence.evidenceDecided ||
    a.evidence.asset.localeCompare(b.evidence.asset) || a.evidence.minutes - b.evidence.minutes
  );
  const primaryAvailable = !state.blocked && available(state, day);
  for (const asset of new Set(opportunities.map(item => item.entry.asset))) {
    if (!primaryAvailable) rejection(state, slot, asset, state.blocked ? "BANCA_BLOQUEADA" : "LIMITE_GLOBAL_OU_PENDÊNCIA");
    else if (asset !== opportunities[0].entry.asset) rejection(state, slot, asset, "CLASSIFICAÇÃO_INFERIOR");
  }
  if (primaryAvailable && opportunities.length) {
    const {entry, evidence} = opportunities[0];
    state.trades.push({...entryFor(entry, "principal", evidence.minutes), evidence: {
      decided:evidence.evidenceDecided, wins:evidence.evidenceWins, losses:evidence.evidenceLosses,
      lowerBound:evidence.selectionLowerBound, breakEven:evidence.breakEven,
      labPnl:evidence.evidencePnl, labReturn:evidence.returnRate,
      labDrawdown:evidence.drawdown, evaluatedAt:now()
    }});
    bucket.signals++;
  }
  finishExperimentalCycle(book, batch);
  recordMonitorCycle(state, book, batch, slot, errors, missed);
  state.rejectionsV243.recent = state.rejectionsV243.recent.slice(-240);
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

  return {
    wins, losses, ties, decided, minimumSample: 30,
    operationalPnl: state.balance - INITIAL,
    observedWinRate: decided >= 30 ? rate : null,
    wilson95: decided >= 30 ? wilson(wins, decided, 1.96) : null,
    observedExpectancy: settled ? (state.balance - INITIAL) / settled : null
  };
}

export async function statusV24(env) {
  const state = applyCapitalAdjustment(await env.AUDIT.get(KEY, "json") || initialState());
  const book = labBook(state, labsFor(state));
  const expirationComparison = Object.values(book.labs).map(lab => labStats(lab, payout(env)));
  const {experimentalV243, ...publicState} = state;
  return Response.json({
    ...publicState, metrics: metrics(state), validation: phaseStats(state), expirationComparison, marketCoverage: markets,
    experimentalAudit: {lastJournalSlot:book.lastJournalSlot ?? null, storedBytes:book.storedBytes ?? 0},
    strategy: STRATEGY, mode: "SIMULADO",
    initialBalance: INITIAL, originalInitialBalance: ORIGINAL_INITIAL, stake: STAKE, payout: payout(env)
  }, {headers: {
    "Access-Control-Allow-Origin": "https://gmoney-ai-trader.pages.dev",
    "Cache-Control": "no-store"
  }});
}

export async function experimentalJournal(slot, env) {
  if (!/^\d{10}$/.test(slot) || Number(slot) % 300 !== 0) return new Response("Janela inválida", {status:400});
  const journal = await env.AUDIT.get(journalKey(Number(slot)), "json");
  return Response.json(journal, {status:journal ? 200 : 404, headers:{
    "Access-Control-Allow-Origin":"https://gmoney-ai-trader.pages.dev",
    "Cache-Control":"no-store"
  }});
}
