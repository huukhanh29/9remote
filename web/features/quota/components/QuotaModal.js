"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  Check,
  Loader2,
  Monitor,
  RefreshCw,
  X,
  Zap
} from "@/shared/components/ui/Icon";
import { useI18n } from "@/shared/i18n";
import { useConnectionStore } from "@/shared/stores/connectionStore";
import { emitWhenReady, fleetBusOf, useFleetStore } from "@/shared/stores/fleetStore";
import { useTerminalStore } from "@/shared/stores/terminalStore";
import { orderedHostsOf } from "@/features/hosts/lib/fleetTree";
import { vibrate } from "@/shared/utils/vibration";
import {
  ACCOUNT_GROUP_LABELS,
  ACCOUNT_GROUP_ORDER,
  QUOTA_CHECK_ALL_TIMEOUT_MS,
  QUOTA_CHECK_TIMEOUT_MS,
  QUOTA_SCAN_TIMEOUT_MS,
  quotaBarColor
} from "../constants/quotaConfig";

function formatPlatform(platform) {
  if (!platform) return "";
  const p = String(platform).toLowerCase();
  if (p === "darwin" || p.includes("mac")) return "macOS";
  if (p === "linux") return "Linux";
  if (p === "win32" || p.includes("win")) return "Windows";
  return platform;
}

function formatReset(resetsAt, resetText) {
  if (resetsAt) {
    const date = new Date(resetsAt);
    const sameDay = date.toDateString() === new Date().toDateString();
    const time = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    return sameDay ? time : `${date.toLocaleDateString(undefined, { day: "2-digit", month: "2-digit" })} ${time}`;
  }
  return resetText || "";
}

function resolveBusForHost(head) {
  const currentKey = useFleetStore.getState().currentKey;
  if (!head || head === "main" || head === currentKey) {
    const cs = useConnectionStore.getState();
    const activeBus = cs.busRef?.current || cs.bus;
    if (activeBus) return activeBus;
  }
  return head && head !== "main" ? fleetBusOf(head) : null;
}

function emitHostQuota(head, event, payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("TIMEOUT"));
    }, timeoutMs);

    const finish = (err, res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(res);
    };

    const sendOn = (bus) => {
      if (!bus) return finish(new Error("OFFLINE"));
      try {
        bus.emit(event, payload, (res) => finish(null, res));
      } catch (e) {
        finish(e);
      }
    };

    const direct = resolveBusForHost(head);
    if (direct) {
      sendOn(direct);
      return;
    }
    if (!head || head === "main") {
      finish(new Error("OFFLINE"));
      return;
    }
    emitWhenReady(head, (bus) => sendOn(bus));
  });
}

function QuotaBar({ label, windowData }) {
  if (!windowData) return null;
  const used = Math.round(windowData.usedPercent);
  const left = Math.max(0, 100 - used);
  const reset = formatReset(windowData.resetsAt, windowData.resetText);
  return (
    <div className="flex items-center gap-2 text-[11px]">
      <span className="w-24 truncate text-text-muted flex-shrink-0">{label}</span>
      <span className="flex-1 h-[6px] rounded-full bg-text-muted/20 overflow-hidden min-w-[48px]">
        <span
          className={`block h-full rounded-full transition-all duration-300 ${quotaBarColor(used)}`}
          style={{ width: `${Math.min(100, Math.max(0, used))}%` }}
        />
      </span>
      <span className="w-16 text-right tabular-nums text-text font-medium flex-shrink-0">
        {used}% <span className="text-text-subtle font-normal">({left}%)</span>
      </span>
      {reset && (
        <span className="text-text-subtle whitespace-nowrap tabular-nums flex-shrink-0">{reset}</span>
      )}
    </div>
  );
}

function QuotaResultBody({ quota }) {
  if (!quota) return null;
  const hasWindows = Boolean(quota.session || quota.weekly || quota.monthly || quota.buckets?.length);
  return (
    <div className="mt-2 pt-2 border-t border-border-subtle/60 space-y-1.5">
      {quota.meta?.summary && (
        <div className="text-[11px] text-text-muted font-mono break-words">{quota.meta.summary}</div>
      )}
      <QuotaBar label="5h" windowData={quota.session} />
      <QuotaBar label="7d" windowData={quota.weekly} />
      <QuotaBar label="30d" windowData={quota.monthly} />
      {(quota.buckets || []).map((b) => (
        <QuotaBar key={b.name} label={b.name} windowData={b} />
      ))}
      {quota.status !== "ok" && quota.error && (
        <div className="flex items-start gap-1.5 text-[11px] text-amber-500 dark:text-amber-400">
          <AlertCircle size={13} className="mt-0.5 flex-shrink-0" />
          <span className="break-words">{quota.error}</span>
        </div>
      )}
      {quota.status === "ok" && !hasWindows && !quota.meta?.summary && (
        <div className="flex items-center gap-1 text-[11px] text-green-500">
          <Check size={12} />
          <span>OK</span>
        </div>
      )}
    </div>
  );
}

export default function QuotaModal({ onClose }) {
  const { t } = useI18n();
  const fleetHostsMap = useFleetStore((s) => s.hosts);
  const currentKey = useFleetStore((s) => s.currentKey);
  const mainConnected = useConnectionStore((s) => s.connected);
  const mainSessions = useTerminalStore((s) => s.sessions);
  const activeSessionId = useTerminalStore((s) => s.activeSessionId);

  const orderedHosts = useMemo(() => {
    const list = Object.values(fleetHostsMap || {});
    if (!list.length && !mainConnected) return [];
    return orderedHostsOf(list, currentKey);
  }, [fleetHostsMap, currentKey, mainConnected]);

  const [selectedKey, setSelectedKey] = useState(() => {
    if (currentKey && fleetHostsMap?.[currentKey]) return currentKey;
    const firstOnline = orderedHosts.find((h) => h.status === "online");
    return firstOnline?.key || orderedHosts[0]?.key || null;
  });

  // Per-host state: { accounts, hostInfo, agyAutoSwap, loading, error, checkingIds, checkingAll, swappingTarget, swapNotice }
  const [byHost, setByHost] = useState({});
  const [targetSessionByHost, setTargetSessionByHost] = useState({});
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const onKey = (e) => { if (e.key === "Escape") onClose?.(); };
    document.addEventListener("keydown", onKey);
    return () => {
      mountedRef.current = false;
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  useEffect(() => {
    if (selectedKey && orderedHosts.some((h) => h.key === selectedKey)) return;
    if (orderedHosts.length) setSelectedKey(orderedHosts[0].key);
  }, [selectedKey, orderedHosts]);

  const isHostOnline = useCallback((host) => {
    if (!host) return false;
    if (host.key === "main" || host.key === currentKey) {
      return Boolean(mainConnected || host.status === "online");
    }
    return host.status === "online";
  }, [currentKey, mainConnected]);

  const selectedHost = useMemo(
    () => orderedHosts.find((h) => h.key === selectedKey) || null,
    [orderedHosts, selectedKey]
  );

  const hostSessions = useMemo(() => {
    if (!selectedHost) return [];
    const isMain = selectedHost.key === "main" || selectedHost.key === currentKey;
    const raw = isMain ? (mainSessions?.length ? mainSessions : selectedHost.sessions) : selectedHost.sessions;
    return Array.isArray(raw) ? raw : [];
  }, [selectedHost, currentKey, mainSessions]);

  const selectedSessionId = useMemo(() => {
    if (!selectedKey) return "";
    const chosen = targetSessionByHost[selectedKey];
    if (chosen && hostSessions.some((s) => s.id === chosen)) return chosen;
    if (activeSessionId && hostSessions.some((s) => s.id === activeSessionId)) return activeSessionId;
    const agySess = hostSessions.find((s) => s.agent === "antigravity" || s.agent === "agy");
    return agySess?.id || hostSessions[0]?.id || "";
  }, [selectedKey, targetSessionByHost, hostSessions, activeSessionId]);

  const scanHost = useCallback(async (head) => {
    if (!head) return;
    setByHost((prev) => ({
      ...prev,
      [head]: {
        ...(prev[head] || {}),
        loading: true,
        error: null,
        checkingIds: prev[head]?.checkingIds || new Set(),
        checkingAll: Boolean(prev[head]?.checkingAll)
      }
    }));

    try {
      const res = await emitHostQuota(head, "quota:accounts:list", {}, QUOTA_SCAN_TIMEOUT_MS);
      if (!mountedRef.current) return;
      if (!res?.success) {
        setByHost((prev) => ({
          ...prev,
          [head]: { ...(prev[head] || {}), loading: false, error: res?.error || "Scan failed" }
        }));
        return;
      }
      setByHost((prev) => {
        const prevAccs = new Map((prev[head]?.accounts || []).map((a) => [a.id, a]));
        const merged = (res.accounts || []).map((acc) => ({
          ...acc,
          quota: acc.quota || prevAccs.get(acc.id)?.quota || null
        }));
        return {
          ...prev,
          [head]: {
            ...(prev[head] || {}),
            hostInfo: res.hostInfo || null,
            agyAutoSwap: typeof res.agyAutoSwap === "boolean" ? res.agyAutoSwap : true,
            accounts: merged,
            loading: false,
            error: null,
            checkingIds: prev[head]?.checkingIds || new Set(),
            checkingAll: Boolean(prev[head]?.checkingAll)
          }
        };
      });
    } catch (e) {
      if (!mountedRef.current) return;
      const msg = e?.message === "TIMEOUT"
        ? t("terminal.quotaUnsupportedHost")
        : (e?.message || "Scan failed");
      setByHost((prev) => ({
        ...prev,
        [head]: { ...(prev[head] || {}), loading: false, error: msg }
      }));
    }
  }, [t]);

  const selectedOnline = isHostOnline(selectedHost);
  const hostState = selectedKey ? byHost[selectedKey] : null;

  useEffect(() => {
    if (!selectedKey || !selectedOnline) return;
    if (!byHost[selectedKey]?.accounts && !byHost[selectedKey]?.loading && !byHost[selectedKey]?.error) {
      scanHost(selectedKey);
    }
  }, [selectedKey, selectedOnline, byHost, scanHost]);

  const checkOne = async (head, accountId) => {
    vibrate();
    setByHost((prev) => {
      const cur = prev[head] || {};
      const nextSet = new Set(cur.checkingIds || []);
      nextSet.add(accountId);
      return { ...prev, [head]: { ...cur, checkingIds: nextSet } };
    });

    try {
      const res = await emitHostQuota(
        head,
        "quota:accounts:check",
        { id: accountId, force: true },
        QUOTA_CHECK_TIMEOUT_MS
      );
      if (!mountedRef.current) return;
      const result = res?.results?.[accountId] || {
        provider: accountId,
        status: "error",
        error: res?.error || "Check failed"
      };
      setByHost((prev) => {
        const cur = prev[head] || {};
        const nextSet = new Set(cur.checkingIds || []);
        nextSet.delete(accountId);
        const accounts = (cur.accounts || []).map((a) => (
          a.id === accountId ? { ...a, quota: result } : a
        ));
        return { ...prev, [head]: { ...cur, accounts, checkingIds: nextSet } };
      });
    } catch (e) {
      if (!mountedRef.current) return;
      const errText = e?.message === "TIMEOUT" ? "Request timed out" : (e?.message || "Check failed");
      setByHost((prev) => {
        const cur = prev[head] || {};
        const nextSet = new Set(cur.checkingIds || []);
        nextSet.delete(accountId);
        const accounts = (cur.accounts || []).map((a) => (
          a.id === accountId ? { ...a, quota: { provider: accountId, status: "error", error: errText } } : a
        ));
        return { ...prev, [head]: { ...cur, accounts, checkingIds: nextSet } };
      });
    }
  };

  const checkAllOnHost = async (head) => {
    vibrate();
    const accounts = byHost[head]?.accounts || [];
    if (!accounts.length) return;
    setByHost((prev) => {
      const cur = prev[head] || {};
      return {
        ...prev,
        [head]: {
          ...cur,
          checkingAll: true,
          checkingIds: new Set(accounts.map((a) => a.id))
        }
      };
    });

    try {
      const res = await emitHostQuota(
        head,
        "quota:accounts:check",
        { all: true, force: true },
        QUOTA_CHECK_ALL_TIMEOUT_MS
      );
      if (!mountedRef.current) return;
      const results = res?.results || {};
      setByHost((prev) => {
        const cur = prev[head] || {};
        const updated = (cur.accounts || []).map((a) => (
          results[a.id] ? { ...a, quota: results[a.id] } : a
        ));
        return {
          ...prev,
          [head]: { ...cur, accounts: updated, checkingAll: false, checkingIds: new Set() }
        };
      });
    } catch (e) {
      if (!mountedRef.current) return;
      setByHost((prev) => {
        const cur = prev[head] || {};
        return {
          ...prev,
          [head]: {
            ...cur,
            checkingAll: false,
            checkingIds: new Set(),
            error: e?.message === "TIMEOUT" ? "Check all timed out" : (e?.message || "Check all failed")
          }
        };
      });
    }
  };

  const toggleAutoSwap = async (head, nextVal) => {
    vibrate();
    setByHost((prev) => ({
      ...prev,
      [head]: { ...(prev[head] || {}), agyAutoSwap: nextVal }
    }));
    try {
      const res = await emitHostQuota(head, "quota:agy:autoSwap", { enabled: nextVal }, QUOTA_SCAN_TIMEOUT_MS);
      if (!mountedRef.current) return;
      if (res?.success) {
        setByHost((prev) => ({
          ...prev,
          [head]: { ...(prev[head] || {}), agyAutoSwap: Boolean(res.enabled) }
        }));
      }
    } catch {
      // Revert on failure
      if (!mountedRef.current) return;
      setByHost((prev) => ({
        ...prev,
        [head]: { ...(prev[head] || {}), agyAutoSwap: !nextVal }
      }));
    }
  };

  const triggerAgySwap = async (head, targetAccount = null) => {
    vibrate();
    if (!selectedSessionId) {
      setByHost((prev) => ({
        ...prev,
        [head]: {
          ...(prev[head] || {}),
          swapNotice: { ok: false, text: t("terminal.quotaNoSession") }
        }
      }));
      return;
    }

    const marker = targetAccount || "__auto__";
    setByHost((prev) => ({
      ...prev,
      [head]: { ...(prev[head] || {}), swappingTarget: marker, swapNotice: null }
    }));

    try {
      const res = await emitHostQuota(
        head,
        "quota:agy:swap",
        {
          sessionId: selectedSessionId,
          targetAccount,
          excludeCurrent: !targetAccount
        },
        QUOTA_CHECK_ALL_TIMEOUT_MS
      );
      if (!mountedRef.current) return;
      if (res?.success) {
        const msg = t("terminal.quotaSwappedMsg").replace("{email}", res.to || targetAccount || "");
        setByHost((prev) => ({
          ...prev,
          [head]: {
            ...(prev[head] || {}),
            swappingTarget: null,
            swapNotice: { ok: true, text: msg }
          }
        }));
        scanHost(head);
      } else {
        setByHost((prev) => ({
          ...prev,
          [head]: {
            ...(prev[head] || {}),
            swappingTarget: null,
            swapNotice: { ok: false, text: res?.error || "Swap failed" }
          }
        }));
      }
    } catch (e) {
      if (!mountedRef.current) return;
      setByHost((prev) => ({
        ...prev,
        [head]: {
          ...(prev[head] || {}),
          swappingTarget: null,
          swapNotice: { ok: false, text: e?.message === "TIMEOUT" ? "Swap timed out" : (e?.message || "Swap failed") }
        }
      }));
    }
  };

  const groupedAccounts = useMemo(() => {
    const list = hostState?.accounts || [];
    const groups = [];
    for (const g of ACCOUNT_GROUP_ORDER) {
      const items = list.filter((a) => a.group === g);
      if (items.length) groups.push({ group: g, label: ACCOUNT_GROUP_LABELS[g] || g, items });
    }
    const known = new Set(ACCOUNT_GROUP_ORDER);
    const other = list.filter((a) => !known.has(a.group));
    if (other.length) groups.push({ group: "other", label: "Other", items: other });
    return groups;
  }, [hostState?.accounts]);

  if (typeof document === "undefined") return null;

  return createPortal(
    <div className="modal-overlay z-[70] scrim fade-in p-3 sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("terminal.quotaModalTitle")}
        className="card-elev w-full max-w-lg max-h-[86vh] overflow-hidden flex flex-col my-auto pop-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 pt-4 pb-3 flex items-center gap-2.5 border-b border-border-subtle flex-shrink-0">
          <div className="p-1.5 bg-brand-500/10 dark:bg-white/10 rounded-brand flex-shrink-0">
            <Zap className="text-brand-500 dark:text-white w-4 h-4" />
          </div>
          <div className="flex-1 min-w-0">
            <h2 className="text-sm font-semibold text-text truncate">{t("terminal.quotaModalTitle")}</h2>
            <p className="text-[11px] text-text-subtle truncate">{t("terminal.quotaNoSwitchHint")}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("common.cancel")}
            className="text-text-muted hover:text-text shrink-0 p-1"
          >
            <X size={18} />
          </button>
        </div>

        {/* Host / Key selector */}
        <div className="px-4 py-2.5 border-b border-border-subtle flex-shrink-0 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-text-muted">{t("terminal.quotaSelectHost")}</span>
            {selectedKey && selectedOnline && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={hostState?.loading}
                  onClick={() => { vibrate(); scanHost(selectedKey); }}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded-[7px] bg-surface-2 hover:bg-surface-3 text-text-muted hover:text-text border border-border-subtle disabled:opacity-50 transition-colors"
                >
                  <RefreshCw size={12} className={hostState?.loading ? "animate-spin" : ""} />
                  <span>{t("terminal.quotaScan")}</span>
                </button>
                <button
                  type="button"
                  disabled={hostState?.loading || hostState?.checkingAll || !(hostState?.accounts?.length)}
                  onClick={() => checkAllOnHost(selectedKey)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-[7px] bg-brand-500 hover:bg-brand-600 text-white disabled:opacity-50 transition-colors"
                >
                  {hostState?.checkingAll
                    ? <Loader2 size={12} className="animate-spin" />
                    : <Zap size={12} />}
                  <span>{t("terminal.quotaCheckAll")}</span>
                </button>
              </div>
            )}
          </div>

          {!orderedHosts.length ? (
            <div className="text-xs text-text-subtle py-1">{t("terminal.quotaNoHosts")}</div>
          ) : (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {orderedHosts.map((h) => {
                const active = h.key === selectedKey;
                const online = isHostOnline(h);
                const plat = formatPlatform(byHost[h.key]?.hostInfo?.platform || h.platform);
                return (
                  <button
                    key={h.key}
                    type="button"
                    onClick={() => { vibrate(); setSelectedKey(h.key); }}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[8px] text-xs font-medium border flex-shrink-0 transition-colors ${
                      active
                        ? "bg-brand-500/15 border-brand-500 text-text"
                        : "bg-surface-2 border-border-subtle text-text-muted hover:text-text"
                    }`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${online ? "bg-green-500" : "bg-text-subtle/50"}`} />
                    <Monitor size={12} className="flex-shrink-0 opacity-75" />
                    <span className="truncate max-w-[130px]">
                      {h.label || (h.key === "main" ? (byHost[h.key]?.hostInfo?.hostname || "Local") : h.key.slice(0, 8))}
                    </span>
                    {plat && <span className="text-[10px] text-text-subtle">{plat}</span>}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Account list */}
        <div className="flex-1 min-h-0 overflow-y-auto modal-scrollable px-4 py-3 space-y-4">
          {!selectedHost ? (
            <div className="text-xs text-text-muted text-center py-8">{t("terminal.quotaNoHosts")}</div>
          ) : !selectedOnline ? (
            <div className="text-xs text-text-muted text-center py-8">{t("terminal.quotaHostOffline")}</div>
          ) : hostState?.loading && !hostState?.accounts?.length ? (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-text-muted">
              <Loader2 size={16} className="animate-spin" />
              <span>{t("terminal.quotaChecking")}</span>
            </div>
          ) : hostState?.error && !hostState?.accounts?.length ? (
            <div className="flex items-start gap-2 p-3 rounded-[10px] bg-amber-500/10 border border-amber-500/30 text-xs text-amber-500 dark:text-amber-400">
              <AlertCircle size={15} className="mt-0.5 flex-shrink-0" />
              <span>{hostState.error}</span>
            </div>
          ) : !groupedAccounts.length ? (
            <div className="text-xs text-text-muted text-center py-8">{t("terminal.quotaEmpty")}</div>
          ) : (
            <>
              {hostState?.error && (
                <div className="flex items-start gap-2 p-2.5 rounded-[8px] bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-500 dark:text-amber-400">
                  <AlertCircle size={14} className="mt-0.5 flex-shrink-0" />
                  <span>{hostState.error}</span>
                </div>
              )}
              {hostState?.swapNotice && (
                <div className={`flex items-start gap-2 p-2.5 rounded-[8px] border text-[11px] ${
                  hostState.swapNotice.ok
                    ? "bg-green-500/10 border-green-500/30 text-green-500"
                    : "bg-amber-500/10 border-amber-500/30 text-amber-500 dark:text-amber-400"
                }`}>
                  {hostState.swapNotice.ok ? <Check size={14} className="mt-0.5 flex-shrink-0" /> : <AlertCircle size={14} className="mt-0.5 flex-shrink-0" />}
                  <span>{hostState.swapNotice.text}</span>
                </div>
              )}

              {groupedAccounts.map((grp) => (
                <div key={grp.group} className="space-y-2">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-text-subtle">
                      {grp.label} ({grp.items.length})
                    </div>
                    {grp.group === "agy" && (
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-text-muted cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={hostState?.agyAutoSwap !== false}
                          onChange={(e) => toggleAutoSwap(selectedKey, e.target.checked)}
                          className="accent-brand-500 w-3.5 h-3.5 rounded"
                        />
                        <span>{t("terminal.quotaAutoSwap")}</span>
                      </label>
                    )}
                  </div>

                  {grp.group === "agy" && (
                    <div className="flex items-center gap-2 p-2 rounded-[9px] bg-surface-2/80 border border-border-subtle">
                      <select
                        value={selectedSessionId}
                        onChange={(e) => setTargetSessionByHost((prev) => ({ ...prev, [selectedKey]: e.target.value }))}
                        aria-label={t("terminal.quotaTargetSession")}
                        className="flex-1 min-w-0 bg-surface border border-border-subtle rounded-[7px] px-2 py-1 text-[11px] text-text truncate focus:outline-none focus:border-brand-500"
                      >
                        {!hostSessions.length && <option value="">{t("terminal.quotaNoSession")}</option>}
                        {hostSessions.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name || s.id}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={!selectedSessionId || Boolean(hostState?.swappingTarget)}
                        onClick={() => triggerAgySwap(selectedKey, null)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-[7px] bg-brand-500 hover:bg-brand-600 text-white disabled:opacity-50 flex-shrink-0 transition-colors"
                      >
                        {hostState?.swappingTarget === "__auto__"
                          ? <Loader2 size={12} className="animate-spin" />
                          : <Zap size={11} />}
                        <span>{hostState?.swappingTarget === "__auto__" ? t("terminal.quotaSwapping") : t("terminal.quotaSwapBest")}</span>
                      </button>
                    </div>
                  )}

                  <div className="space-y-2">
                    {grp.items.map((acc) => {
                      const isChecking = Boolean(hostState?.checkingIds?.has(acc.id));
                      const agyName = acc.group === "agy" && acc.id.startsWith("agy:") ? acc.id.slice(4) : null;
                      const isSwappingThis = Boolean(agyName && hostState?.swappingTarget === agyName);
                      return (
                        <div
                          key={acc.id}
                          className="p-2.5 rounded-[10px] bg-surface-2 border border-border-subtle"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="text-xs font-medium text-text truncate">{acc.label}</span>
                                {acc.active && (
                                  <span className="px-1.5 py-0.5 text-[10px] font-medium rounded-full bg-green-500/15 text-green-500 flex-shrink-0">
                                    {t("terminal.quotaActive")}
                                  </span>
                                )}
                              </div>
                              {acc.subtitle && (
                                <div className="text-[11px] text-text-subtle truncate">{acc.subtitle}</div>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 flex-shrink-0">
                              {agyName && agyName !== "default" && !acc.active && (
                                <button
                                  type="button"
                                  disabled={!selectedSessionId || Boolean(hostState?.swappingTarget)}
                                  onClick={() => triggerAgySwap(selectedKey, agyName)}
                                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-[7px] bg-brand-500/15 hover:bg-brand-500 text-brand-500 hover:text-white border border-brand-500/30 disabled:opacity-50 transition-colors"
                                >
                                  {isSwappingThis && <Loader2 size={11} className="animate-spin" />}
                                  <span>{isSwappingThis ? t("terminal.quotaSwapping") : t("terminal.quotaSwapTo")}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={isChecking || hostState?.checkingAll}
                                onClick={() => checkOne(selectedKey, acc.id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-[7px] bg-surface-3 hover:bg-brand-500 hover:text-white text-text border border-border-subtle disabled:opacity-50 transition-colors"
                              >
                                {isChecking
                                  ? <Loader2 size={12} className="animate-spin" />
                                  : <RefreshCw size={11} />}
                                <span>{isChecking ? t("terminal.quotaChecking") : t("terminal.quotaCheck")}</span>
                              </button>
                            </div>
                          </div>
                          <QuotaResultBody quota={acc.quota} />
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
