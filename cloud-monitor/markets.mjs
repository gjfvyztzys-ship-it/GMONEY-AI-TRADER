const cryptoAssets = ["BTC/USD","ETH/USD","SOL/USD","XRP/USD"];
const forexAssets = ["EUR/USD","GBP/USD","USD/JPY","AUD/USD","USD/CAD","USD/CHF"];

export const markets = [
  ...cryptoAssets.map(asset => ({
    asset, kind:"CRYPTO_SPOT", source:"Coinbase Exchange " + asset.replace("/", "-"),
    active:true, pocketOption:"PREÇOS E LIQUIDAÇÃO NÃO VERIFICADOS", otc:false
  })),
  ...forexAssets.map(asset => ({
    asset, kind:"FOREX_CONVENCIONAL", source:null, active:false,
    pocketOption:"PREÇOS E LIQUIDAÇÃO NÃO VERIFICADOS", otc:false
  }))
];

const newYork = new Intl.DateTimeFormat("en-US", {
  timeZone:"America/New_York", weekday:"short", hour:"2-digit", hourCycle:"h23"
});

export function forexWeeklySession(epoch) {
  const parts = Object.fromEntries(newYork.formatToParts(epoch * 1000).map(p => [p.type,p.value]));
  const hour = Number(parts.hour);
  return parts.weekday !== "Sat" && (parts.weekday !== "Sun" || hour >= 17) &&
    (parts.weekday !== "Fri" || hour < 17);
}

export async function coinbase(asset, resource) {
  if (!cryptoAssets.includes(asset)) throw Error("Ativo sem fonte Coinbase verificada");
  const url = "https://api.exchange.coinbase.com/products/" + asset.replace("/", "-") +
    (resource === "candles" ? "/candles?granularity=300" : "/ticker");
  const response = await fetch(url, {signal:AbortSignal.timeout(6500)});
  if (!response.ok) throw Error("Coinbase HTTP " + response.status);
  return response.json();
}

export function cyclePrices() {
  const frames = new Map();
  return {
    candles(asset = "BTC/USD") {
      if (!frames.has(asset)) frames.set(asset,coinbase(asset,"candles"));
      return frames.get(asset);
    },
    quote: asset => coinbase(asset,"quote")
  };
}
