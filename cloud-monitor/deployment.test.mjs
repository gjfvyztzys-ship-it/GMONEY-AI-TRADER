import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("deploy direciona ao Worker existente e preserva agendamento, KV e bindings privados", () => {
  const config = readFileSync(new URL("./wrangler.toml", import.meta.url), "utf8");
  assert.match(config, /^name\s*=\s*"gmoney-ia-worker"$/m);
  assert.match(config, /^main\s*=\s*"worker.js"$/m);
  assert.match(config, /^keep_vars\s*=\s*true$/m);
  assert.match(config, /^\[triggers\]\s*\ncrons\s*=\s*\["\*\/5 \* \* \* \*"\]$/m);
  assert.match(config, /^\[\[kv_namespaces\]\]\s*\nbinding\s*=\s*"AUDIT"\s*\nid\s*=\s*"c6ad8f1b63dd4408afc10a1a5fc6105a"$/m);
  assert.doesNotMatch(config, /^\s*(?:MONITOR_READ_TOKEN|TELEGRAM_BOT_TOKEN)\s*=/m);
});
