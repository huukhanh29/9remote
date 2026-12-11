// Quota tracker tunables — endpoints, timeouts, cache TTL, window lengths.

export const QUOTA_TTL_MS = 60_000; // cache aggregate result; web polls at the same cadence
export const API_TIMEOUT_MS = 10_000;

export const SESSION_WINDOW_MINUTES = 300; // 5h rolling window (Claude/Codex/Kimi)
export const WEEKLY_WINDOW_MINUTES = 10_080; // 7d
export const MONTHLY_WINDOW_MINUTES = 43_200; // 30d (Grok unified billing)

// Claude Code (Pro/Max OAuth)
export const CLAUDE_OAUTH_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
export const CLAUDE_OAUTH_BETA_HEADER = "oauth-2025-04-20";
export const CLAUDE_USER_AGENT = "claude-code/2.1.0";
export const CLAUDE_KEYCHAIN_SERVICE = "Claude Code-credentials";
export const CLAUDE_PROFILE_DIR_PATTERN = /^\.claude(\d+)$/;
export const CLAUDE_CLI_USAGE_TIMEOUT_MS = 25_000;

// Antigravity CLI (`agy`) multi-account isolated quota check
export const AGY_ACCOUNTS_SUBDIR = [".gemini", "agy-accounts"];
export const AGY_CLI_SUBDIR = [".gemini", "antigravity-cli"];
export const AGY_ISOLATED_TIMEOUT_MS = 25_000;
export const AGY_CHECK_CONCURRENCY = 2;

// Claude9 / 9router local gateway
export const CLAUDE9_DEFAULT_BASE_URL = "http://127.0.0.1:20128";
export const CLAUDE9_HEALTH_TIMEOUT_MS = 3_000;
export const CLAUDE9_CONFIG_SUBDIR = [".config", "claude9"];
export const NINE_ROUTER_DB_SUBDIR = [".9router", "db", "data.sqlite"];
export const NINE_ROUTER_STATS_DAYS = 7;

// Per-account quota cache
export const ACCOUNT_QUOTA_TTL_MS = 60_000;

// Antigravity (`agy`) auto-swap & session resume tunables
export const AGY_SWAP_MIN_REMAINING_PCT = 10;
export const AGY_SWAP_EXIT_TIMEOUT_MS = 8_000;
export const AGY_SWAP_SHELL_SETTLE_MS = 450;
export const AGY_SWAP_ASYNC_DELAY_MS = 1_500;
export const AGY_SWAP_FALLBACK_CHECK_MS = 12_000;
export const AGY_SWAP_AUTO_COOLDOWN_MS = 120_000;
export const AGY_SWAP_RING_MAX_CHARS = 2_048;
export const AGY_SWAP_DEFAULT_PROMPT =
  "Phiên trước vừa tự đổi tài khoản agy do sắp/đã hết quota. Tiếp tục làm nốt công việc đang dở ngay phía trên.";

// Codex (ChatGPT plan) — JSON-RPC over `codex app-server`
export const CODEX_RPC_ARGS = ["-s", "read-only", "-a", "untrusted", "app-server"];
export const CODEX_RPC_INIT_TIMEOUT_MS = 30_000; // cold app-server start incl. token refresh
export const CODEX_RPC_TIMEOUT_MS = 10_000;
// Tolerate the one-minute drift older Codex builds report for bucket lengths.
export const CODEX_WINDOW_TOLERANCE_MINUTES = 1;

// Kimi Code
export const KIMI_BASE_URL = process.env.KIMI_CODE_BASE_URL ?? "https://api.kimi.com/coding/v1";

// Grok CLI
export const GROK_CLI_PROXY_BASE =
  process.env.GROK_CLI_CHAT_PROXY_BASE_URL?.trim().replace(/\/$/, "") ||
  "https://cli-chat-proxy.grok.com/v1";
export const GROK_BILLING_CREDITS_URL = `${GROK_CLI_PROXY_BASE}/billing?format=credits`;
export const GROK_BILLING_DEFAULT_URL = `${GROK_CLI_PROXY_BASE}/billing`;
export const GROK_AUTH_HEADER = "xai-grok-cli";
