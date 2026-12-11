// Quota tracker socket handlers — aggregate `quota:get` for the status strip,
// multi-account `quota:accounts:*`, plus `quota:agy:swap` and `quota:agy:autoSwap`.
import { QUOTA_TTL_MS } from "./constants.js";
import { fetchClaudeQuota } from "./fetchers/claudeFetcher.js";
import { fetchCodexQuota } from "./fetchers/codexFetcher.js";
import { fetchKimiQuota } from "./fetchers/kimiFetcher.js";
import { fetchGrokQuota } from "./fetchers/grokFetcher.js";
import { fetchAntigravityQuota } from "./fetchers/antigravityFetcher.js";
import { checkQuotaAccounts, discoverQuotaAccounts } from "./accountRegistry.js";
import { getAutoSwapEnabled, setAutoSwapEnabled, swapAgySession, useAgyAccount } from "./agySwapper.js";

const FETCHERS = {
  claude: fetchClaudeQuota,
  antigravity: fetchAntigravityQuota,
  codex: fetchCodexQuota,
  kimi: fetchKimiQuota,
  grok: fetchGrokQuota
};

let cache = { ts: 0, result: null, pending: null };

async function fetchAll() {
  const entries = await Promise.all(Object.entries(FETCHERS).map(async ([provider, fetcher]) => {
    try {
      return [provider, await fetcher()];
    } catch (e) {
      return [provider, { provider, session: null, weekly: null, monthly: null, buckets: null, updatedAt: Date.now(), error: e?.message || String(e), status: "error" }];
    }
  }));
  return Object.fromEntries(entries);
}

export function setupQuotaTrackerHandlers(socket) {
  socket.on("quota:get", async (_payload, callback) => {
    const now = Date.now();
    if (cache.result && now - cache.ts < QUOTA_TTL_MS) {
      return callback?.({ success: true, providers: cache.result, cachedAt: cache.ts });
    }
    if (!cache.pending) {
      cache.pending = fetchAll()
        .then((result) => { cache = { ts: Date.now(), result, pending: null }; return result; })
        .catch(() => { cache.pending = null; return {}; });
    }
    try {
      const providers = await cache.pending;
      callback?.({ success: true, providers, cachedAt: cache.ts });
    } catch (e) {
      callback?.({ success: false, error: e?.message || "quota fetch failed" });
    }
  });

  socket.on("quota:accounts:list", async (_payload, callback) => {
    try {
      const { hostInfo, accounts } = await discoverQuotaAccounts();
      callback?.({
        success: true,
        hostInfo,
        accounts,
        agyAutoSwap: getAutoSwapEnabled(),
        scannedAt: Date.now()
      });
    } catch (e) {
      callback?.({ success: false, error: e?.message || "account scan failed" });
    }
  });

  socket.on("quota:accounts:check", async (payload, callback) => {
    const req = payload && typeof payload === "object" ? payload : {};
    const id = typeof req.id === "string" ? req.id : null;
    const ids = Array.isArray(req.ids) ? req.ids.filter((x) => typeof x === "string") : null;
    const all = Boolean(req.all);
    const force = req.force !== false;
    if (!all && !id && (!ids || !ids.length)) {
      return callback?.({ success: false, error: "id, ids, or all is required" });
    }
    try {
      const { results, checkedAt } = await checkQuotaAccounts({ id, ids, all, force });
      callback?.({ success: true, results, checkedAt });
    } catch (e) {
      callback?.({ success: false, error: e?.message || "account quota check failed" });
    }
  });

  socket.on("quota:agy:autoSwap", (payload, callback) => {
    try {
      const req = payload && typeof payload === "object" ? payload : {};
      const enabled = typeof req.enabled === "boolean"
        ? setAutoSwapEnabled(req.enabled)
        : getAutoSwapEnabled();
      callback?.({ success: true, enabled });
    } catch (e) {
      callback?.({ success: false, error: e?.message || "failed to update autoSwap" });
    }
  });

  socket.on("quota:agy:use", async (payload, callback) => {
    const targetAccount = typeof payload?.targetAccount === "string" ? payload.targetAccount.trim() : "";
    if (!targetAccount) {
      return callback?.({ success: false, error: "targetAccount is required" });
    }
    try {
      callback?.(await useAgyAccount(targetAccount));
    } catch (e) {
      callback?.({ success: false, error: e?.message || "agy account switch failed" });
    }
  });

  socket.on("quota:agy:swap", async (payload, callback) => {
    const req = payload && typeof payload === "object" ? payload : {};
    const sessionId = typeof req.sessionId === "string" ? req.sessionId.trim() : "";
    if (!sessionId) {
      return callback?.({ success: false, error: "sessionId is required" });
    }
    const targetAccount = typeof req.targetAccount === "string" && req.targetAccount.trim()
      ? req.targetAccount.trim()
      : null;
    const prompt = typeof req.prompt === "string" && req.prompt.trim() ? req.prompt.trim() : undefined;
    const minRemainingPct = Number.isFinite(Number(req.minRemainingPct))
      ? Number(req.minRemainingPct)
      : undefined;
    const excludeCurrent = req.excludeCurrent !== false;
    try {
      const res = await swapAgySession({
        sessionId,
        targetAccount,
        prompt,
        reason: "ui-manual",
        excludeCurrent,
        minRemainingPct
      });
      callback?.(res);
    } catch (e) {
      callback?.({ success: false, error: e?.message || "agy swap failed" });
    }
  });
}
