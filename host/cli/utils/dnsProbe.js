import dns from "dns";
import { execFile } from "child_process";
import { browserFetch } from "../../lib/constants.js";

const PROBE_DNS_TIMEOUT_MS = 2000;
const PROBE_FETCH_TIMEOUT_MS = 5000;

// Some networks (e.g. the VNPT office LAN) drop ~1/4 of queries to 1.1.1.1 while 8.8.8.8 answers
// every time; with 1.1.1.1 first and a 2s budget the probe then reads a healthy tunnel as
// "unreachable" for a minute or two. Google first, Cloudflare as fallback; override with
// NREMOTE_PROBE_DNS="ip,ip,...".
export const PROBE_DNS_SERVERS = (process.env.NREMOTE_PROBE_DNS || "8.8.8.8,1.1.1.1,8.8.4.4")
  .split(",").map((s) => s.trim()).filter(Boolean);
const dnsResolver = new dns.promises.Resolver({ timeout: 800, tries: 1 });
dnsResolver.setServers(PROBE_DNS_SERVERS);

// Win DNS negative cache holds ENOTFOUND past Cloudflare publish — flush so query hits upstream
export function flushWinDns() {
  if (process.platform !== "win32") return;
  execFile("ipconfig", ["/flushdns"], { windowsHide: true }, () => {});
}

export async function resolveTunnelDns(hostname, timeoutMs = PROBE_DNS_TIMEOUT_MS) {
  const t0 = Date.now();
  try {
    const queryDual = async () => {
      const [res4, res6] = await Promise.allSettled([
        dnsResolver.resolve4(hostname),
        dnsResolver.resolve6(hostname),
      ]);
      if (res4.status === "fulfilled" && res4.value?.length) return res4.value;
      if (res6.status === "fulfilled" && res6.value?.length) return res6.value;
      throw res4.reason || res6.reason || Object.assign(new Error("DNS query failed"), { code: "ENOTFOUND" });
    };

    const addrs = await Promise.race([
      queryDual(),
      new Promise((_, reject) =>
        setTimeout(() => reject(Object.assign(new Error("DNS timeout"), { code: "ETIMEOUT" })), timeoutMs)
      ),
    ]);
    return { ok: true, addrs, elapsedMs: Date.now() - t0 };
  } catch (err) {
    return { ok: false, code: err.code || err.message, elapsedMs: Date.now() - t0 };
  }
}

/**
 * Single tunnel-health probe: DNS resolve via 1.1.1.1 → fetch /api/health.
 * Returns { ok, dnsCode?, httpStatus?, elapsedMs }.
 */
export async function probeTunnelOnce(url, { flushDns = false } = {}) {
  const t0 = Date.now();
  let hostname = null;
  try { hostname = new URL(url).hostname; } catch {}

  if (flushDns) flushWinDns();

  if (hostname) {
    const dnsRes = await resolveTunnelDns(hostname);
    if (!dnsRes.ok) {
      flushWinDns();
      return { ok: false, dnsCode: dnsRes.code, elapsedMs: Date.now() - t0 };
    }
  }

  try {
    const res = await browserFetch(`${url}/api/health`, {
      signal: AbortSignal.timeout(PROBE_FETCH_TIMEOUT_MS),
    });
    return { ok: res.ok, httpStatus: res.status, elapsedMs: Date.now() - t0 };
  } catch (err) {
    const code = err.name === "TimeoutError" ? "ETIMEOUT" : err.cause?.code || err.code || err.message;
    return { ok: false, dnsCode: code, elapsedMs: Date.now() - t0 };
  }
}
