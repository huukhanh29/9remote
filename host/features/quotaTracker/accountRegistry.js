// Multi-account quota registry for a single host (Linux & macOS).
// Discovers claude, claude2+, claude9 (9router), and every saved agy account,
// then checks each on demand without switching active logins.
import { hostname } from "node:os";
import { ACCOUNT_QUOTA_TTL_MS, AGY_CHECK_CONCURRENCY } from "./constants.js";
import { fetchClaudeProfileQuota, listClaudeProfiles } from "./fetchers/claudeFetcher.js";
import { fetchAntigravityAccountQuota, listAntigravityAccounts } from "./fetchers/antigravityFetcher.js";
import { fetchClaude9Quota, listClaude9Accounts } from "./fetchers/claude9Fetcher.js";
import { makeResult } from "./lib/quotaWindow.js";

const accountCache = new Map();
const inFlightChecks = new Map();

export function clearAccountQuotaCache() {
  accountCache.clear();
  inFlightChecks.clear();
}

function getFreshCached(id, force) {
  if (force) return null;
  const hit = accountCache.get(id);
  if (!hit) return null;
  if (Date.now() - hit.ts >= ACCOUNT_QUOTA_TTL_MS) return null;
  return hit.result;
}

function serializeAccount(acc) {
  const cached = accountCache.get(acc.id);
  return {
    id: acc.id,
    group: acc.group,
    tool: acc.tool,
    label: acc.label,
    email: acc.email || null,
    subtitle: acc.subtitle || null,
    active: Boolean(acc.active),
    available: Boolean(acc.available),
    quota: cached ? cached.result : null
  };
}

export async function discoverQuotaAccounts({ home } = {}) {
  const [claudeList, claude9List, agyList] = await Promise.all([
    listClaudeProfiles(home),
    listClaude9Accounts(home),
    listAntigravityAccounts(home)
  ]);
  const raw = [...claudeList, ...claude9List, ...agyList];
  return {
    hostInfo: {
      hostname: hostname(),
      platform: process.platform,
      arch: process.arch
    },
    raw,
    accounts: raw.map(serializeAccount)
  };
}

async function runAccountCheck(acc, { home } = {}) {
  try {
    if (acc.group === "claude") {
      return await fetchClaudeProfileQuota(acc.configDir, { providerId: acc.id, home });
    }
    if (acc.group === "claude9") {
      return await fetchClaude9Quota({ connectionId: acc.connectionId, home });
    }
    if (acc.group === "agy") {
      return await fetchAntigravityAccountQuota(acc.accountName, { expectedEmail: acc.email, home });
    }
    return makeResult(acc.id, "unavailable", "Unsupported account group");
  } catch (e) {
    return makeResult(acc.id, "error", e?.message || String(e));
  }
}

async function checkSingleAccount(acc, { force = true, home } = {}) {
  const cached = getFreshCached(acc.id, force);
  if (cached) return cached;

  const existing = inFlightChecks.get(acc.id);
  if (existing) return existing;

  const pending = runAccountCheck(acc, { home })
    .then((result) => {
      accountCache.set(acc.id, { ts: Date.now(), result });
      return result;
    })
    .finally(() => {
      inFlightChecks.delete(acc.id);
    });
  inFlightChecks.set(acc.id, pending);
  return pending;
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runWorker = async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  };
  const count = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: count }, runWorker));
  return results;
}

export async function checkQuotaAccounts({ id = null, ids = null, all = false, force = true, home } = {}) {
  const { raw } = await discoverQuotaAccounts({ home });
  const byId = new Map(raw.map((a) => [a.id, a]));

  let targets = [];
  if (all) {
    targets = raw;
  } else if (Array.isArray(ids) && ids.length) {
    targets = ids.map((k) => byId.get(k)).filter(Boolean);
  } else if (typeof id === "string" && id) {
    const found = byId.get(id);
    if (found) targets = [found];
  }

  if (!targets.length) {
    return { results: {}, checkedAt: Date.now() };
  }

  const fastTargets = targets.filter((a) => a.group !== "agy");
  const agyTargets = targets.filter((a) => a.group === "agy");

  const [fastRes, agyRes] = await Promise.all([
    Promise.all(fastTargets.map(async (acc) => [acc.id, await checkSingleAccount(acc, { force, home })])),
    mapWithConcurrency(agyTargets, AGY_CHECK_CONCURRENCY, async (acc) => [
      acc.id,
      await checkSingleAccount(acc, { force, home })
    ])
  ]);

  return {
    results: Object.fromEntries([...fastRes, ...agyRes]),
    checkedAt: Date.now()
  };
}
