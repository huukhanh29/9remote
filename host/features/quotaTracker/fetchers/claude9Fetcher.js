// Claude9 / 9router local gateway quota & usage inspector (read-only).
// Reads ~/.config/claude9/model, ~/.9router/db/data.sqlite and probes localhost:20128/api/health.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { promisify } from "node:util";
import {
  CLAUDE9_CONFIG_SUBDIR,
  CLAUDE9_DEFAULT_BASE_URL,
  CLAUDE9_HEALTH_TIMEOUT_MS,
  NINE_ROUTER_DB_SUBDIR,
  NINE_ROUTER_STATS_DAYS
} from "../constants.js";
import { makeResult, parseResetTimestamp } from "../lib/quotaWindow.js";

const execFileAsync = promisify(execFile);

function routerBaseUrl() {
  return (process.env.CLAUDE9_BASE_URL || CLAUDE9_DEFAULT_BASE_URL).replace(/\/$/, "");
}

async function readDefaultModel(home = homedir()) {
  const modelPath = process.env.CLAUDE9_MODEL_FILE || join(home, ...CLAUDE9_CONFIG_SUBDIR, "model");
  try {
    const value = (await readFile(modelPath, "utf-8")).trim();
    return value || null;
  } catch {
    return null;
  }
}

async function probeRouterHealth() {
  try {
    const res = await fetch(`${routerBaseUrl()}/api/health`, {
      signal: AbortSignal.timeout(CLAUDE9_HEALTH_TIMEOUT_MS)
    });
    return { online: res.ok, httpStatus: res.status };
  } catch {
    return { online: false, httpStatus: 0 };
  }
}

function parseConnData(raw) {
  if (!raw) return {};
  try {
    const d = JSON.parse(raw);
    return {
      testStatus: d?.testStatus || null,
      rateLimitedUntil: parseResetTimestamp(d?.rateLimitedUntil),
      errorCode: d?.errorCode ?? null,
      lastError: typeof d?.lastError === "string" ? d.lastError.slice(0, 120) : null
    };
  } catch {
    return {};
  }
}

async function readRouterDb(dbPath) {
  if (!existsSync(dbPath)) return null;
  try {
    const sqliteSpec = `node:${"sqlite"}`;
    const { DatabaseSync } = await import(sqliteSpec);
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const conns = db.prepare(
        "SELECT id, provider, authType, name, email, isActive, data FROM providerConnections"
      ).all();
      const daily = db.prepare(
        "SELECT dateKey, data FROM usageDaily ORDER BY dateKey DESC LIMIT ?"
      ).all(NINE_ROUTER_STATS_DAYS);
      return { conns, daily };
    } finally {
      db.close();
    }
  } catch {
    return readRouterDbViaPython(dbPath);
  }
}

async function readRouterDbViaPython(dbPath) {
  const py = [
    "import json, sqlite3, sys",
    "con = sqlite3.connect(f'file:{sys.argv[1]}?mode=ro', uri=True)",
    "con.row_factory = sqlite3.Row",
    "conns = [dict(r) for r in con.execute('SELECT id, provider, authType, name, email, isActive, data FROM providerConnections')]",
    "daily = [dict(r) for r in con.execute('SELECT dateKey, data FROM usageDaily ORDER BY dateKey DESC LIMIT ?', (int(sys.argv[2]),))]",
    "print(json.dumps({'conns': conns, 'daily': daily}))"
  ].join("\n");
  try {
    const { stdout } = await execFileAsync("python3", ["-c", py, dbPath, String(NINE_ROUTER_STATS_DAYS)], {
      timeout: 5_000
    });
    return JSON.parse(stdout);
  } catch {
    return null;
  }
}

export function summarizeRouterDaily(dailyRows, providerFilter = null) {
  const todayKey = new Date().toISOString().slice(0, 10);
  let todayReqs = 0;
  let todayTokens = 0;
  let weekReqs = 0;
  let weekTokens = 0;
  let weekCost = 0;

  for (const row of dailyRows || []) {
    let parsed = null;
    try {
      parsed = typeof row.data === "string" ? JSON.parse(row.data) : row.data;
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object") continue;

    const bucket = providerFilter
      ? parsed.byProvider?.[providerFilter]
      : parsed;
    if (!bucket) continue;

    const reqs = Number(bucket.requests || 0);
    const tokens = Number(bucket.promptTokens || 0) + Number(bucket.completionTokens || 0);
    const cost = Number(bucket.cost || 0);

    weekReqs += reqs;
    weekTokens += tokens;
    weekCost += cost;
    if (row.dateKey === todayKey) {
      todayReqs += reqs;
      todayTokens += tokens;
    }
  }

  return {
    todayRequests: todayReqs,
    todayTokens,
    weekRequests: weekReqs,
    weekTokens,
    weekCost: Math.round(weekCost * 1000) / 1000
  };
}

function formatCompactCount(n) {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

export async function listClaude9Accounts(home = homedir()) {
  const dbPath = join(home, ...NINE_ROUTER_DB_SUBDIR);
  const tokenPath = process.env.CLAUDE9_TOKEN_FILE || join(home, ...CLAUDE9_CONFIG_SUBDIR, "token");
  const hasCli = existsSync(join(home, ".local", "bin", "claude9"));
  const hasDb = existsSync(dbPath);
  const hasToken = existsSync(tokenPath);
  if (!hasCli && !hasDb && !hasToken) return [];

  const defaultModel = await readDefaultModel(home);
  const db = hasDb ? await readRouterDb(dbPath) : null;
  const activeConns = (db?.conns || []).filter((c) => Number(c.isActive) === 1);

  const entries = [{
    id: "claude9:router",
    group: "claude9",
    tool: "claude9",
    connectionId: null,
    label: "claude9",
    email: null,
    subtitle: defaultModel ? `9router · ${defaultModel}` : "9router (localhost:20128)",
    active: true,
    available: true
  }];

  for (const conn of activeConns) {
    const displayName = conn.name || conn.email || conn.provider || conn.id;
    entries.push({
      id: `claude9:conn:${conn.id}`,
      group: "claude9",
      tool: "claude9",
      connectionId: conn.id,
      provider: conn.provider,
      label: `${conn.provider} · ${displayName}`,
      email: conn.email || null,
      subtitle: `9router (${conn.authType || "conn"})`,
      active: true,
      available: true
    });
  }

  return entries;
}

export async function fetchClaude9Quota({ connectionId = null, home = homedir() } = {}) {
  const providerId = connectionId ? `claude9:conn:${connectionId}` : "claude9:router";
  const dbPath = join(home, ...NINE_ROUTER_DB_SUBDIR);
  const [health, defaultModel, db] = await Promise.all([
    probeRouterHealth(),
    readDefaultModel(home),
    readRouterDb(dbPath)
  ]);

  if (!health.online && !db) {
    return makeResult(providerId, "unavailable", "9router offline and local DB not found");
  }

  const conns = db?.conns || [];
  const activeConns = conns.filter((c) => Number(c.isActive) === 1);

  if (connectionId) {
    const conn = conns.find((c) => c.id === connectionId);
    if (!conn) return makeResult(providerId, "unavailable", "9router connection not found");
    const info = parseConnData(conn.data);
    const stats = summarizeRouterDaily(db?.daily, conn.provider);
    const now = Date.now();
    const rateLimited = Boolean(info.rateLimitedUntil && info.rateLimitedUntil > now);
    const summaryParts = [
      health.online ? "online" : "router offline",
      rateLimited ? "rate-limited" : (info.testStatus || "active"),
      `today ${stats.todayRequests} req (${formatCompactCount(stats.todayTokens)} tok)`,
      `7d ${stats.weekRequests} req (${formatCompactCount(stats.weekTokens)} tok)`
    ];
    return {
      ...makeResult(providerId, rateLimited ? "error" : "ok", rateLimited ? "Rate limited" : null, {
        session: rateLimited ? { usedPercent: 100, windowMinutes: 60, resetsAt: info.rateLimitedUntil } : null
      }),
      meta: {
        online: health.online,
        provider: conn.provider,
        authType: conn.authType,
        testStatus: info.testStatus,
        rateLimitedUntil: rateLimited ? info.rateLimitedUntil : null,
        summary: summaryParts.join(" · "),
        stats
      }
    };
  }

  const stats = summarizeRouterDaily(db?.daily, null);
  const limitedCount = activeConns.filter((c) => {
    const until = parseConnData(c.data).rateLimitedUntil;
    return until && until > Date.now();
  }).length;

  const summaryParts = [
    health.online ? "9router online" : "9router offline",
    `${activeConns.length} active`,
    limitedCount ? `${limitedCount} limited` : null,
    `today ${stats.todayRequests} req (${formatCompactCount(stats.todayTokens)} tok)`,
    `7d ${stats.weekRequests} req (${formatCompactCount(stats.weekTokens)} tok)`
  ].filter(Boolean);

  return {
    ...makeResult(providerId, health.online ? "ok" : "error", health.online ? null : "9router is not running"),
    meta: {
      online: health.online,
      model: defaultModel,
      activeConnections: activeConns.length,
      limitedConnections: limitedCount,
      summary: summaryParts.join(" · "),
      stats
    }
  };
}
