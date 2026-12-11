// Localhost-only bearer-authed HTTP endpoint for `agy-swap` CLI (Direction 1).
// Lets a running agy session schedule its own graceful exit -> account switch -> resume
// inside 9Remote's host process so the swapper never dies when agy terminates.
import { jsonErr, jsonOk, parseJsonBody } from "../lib/router.js";
import { verifyMcpToken } from "../lib/mcpToken.js";
import { AGY_SWAP_ASYNC_DELAY_MS } from "../features/quotaTracker/constants.js";
import { selectBestAgyAccount, swapAgySession } from "../features/quotaTracker/agySwapper.js";
import { createLogger } from "../lib/logger.js";

const logger = createLogger("api:agySwap");

export async function handleAgySwapPost(req, res) {
  if (!verifyMcpToken(req.headers.authorization)) return jsonErr(res, 401, "Unauthorized");

  const body = await parseJsonBody(req, res);
  if (res.writableEnded) return;
  if (!body || typeof body !== "object") return jsonErr(res, 400, "Invalid JSON body");

  const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
  if (!sessionId) return jsonErr(res, 400, "sessionId is required");

  const conversationId = typeof body.conversationId === "string" && body.conversationId.trim()
    ? body.conversationId.trim()
    : null;
  const targetAccount = typeof body.targetAccount === "string" && body.targetAccount.trim()
    ? body.targetAccount.trim()
    : null;
  const prompt = typeof body.prompt === "string" && body.prompt.trim() ? body.prompt.trim() : undefined;
  const noPrompt = Boolean(body.noPrompt);
  const minRemainingPct = Number.isFinite(Number(body.minRemainingPct))
    ? Number(body.minRemainingPct)
    : undefined;
  const excludeCurrent = body.excludeCurrent !== false;
  const runAsync = body.async !== false;

  if (runAsync) {
    // Pre-select the target account synchronously so the caller gets immediate feedback if all accounts are exhausted.
    const pick = await selectBestAgyAccount({ targetAccount, excludeCurrent, minRemainingPct });
    if (!pick.ok) {
      return jsonOk(res, {
        success: false,
        error: pick.error,
        nextResetAt: pick.nextResetAt || null,
        from: pick.current?.email || pick.current?.accountName || null
      });
    }
    const chosenName = pick.chosen.account.accountName;
    const chosenEmail = pick.chosen.account.email || chosenName;
    const delayMs = Number.isFinite(Number(body.delayMs))
      ? Math.max(200, Math.min(10_000, Number(body.delayMs)))
      : AGY_SWAP_ASYNC_DELAY_MS;

    swapAgySession({
      sessionId,
      conversationId,
      targetAccount: chosenName,
      prompt,
      noPrompt,
      reason: "cli-self-swap",
      excludeCurrent: false,
      delayMs
    }).then((result) => {
      if (!result.success) logger.warn(`[api:agySwap] async swap failed: ${result.error}`);
    }).catch((e) => {
      logger.warn(`[api:agySwap] async swap error: ${e?.message || e}`);
    });

    res.writeHead(202, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      success: true,
      scheduled: true,
      sessionId,
      conversationId,
      from: pick.current?.email || pick.current?.accountName || null,
      to: chosenEmail,
      remainingPct: pick.chosen.remainingPct,
      delayMs
    }));
    return;
  }

  try {
    const result = await swapAgySession({
      sessionId,
      conversationId,
      targetAccount,
      prompt,
      noPrompt,
      reason: "cli-sync-swap",
      excludeCurrent,
      minRemainingPct
    });
    jsonOk(res, result);
  } catch (e) {
    jsonErr(res, 500, e?.message || "agy swap failed");
  }
}
