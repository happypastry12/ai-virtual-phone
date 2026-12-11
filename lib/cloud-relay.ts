// Cloudflare 云端中继（cloud-relay/）的客户端：地址/密钥存储、请求封装、连通性检测。
// 中继是聊天离线任务（回复接管、追问、冷场重连、定时唤醒、经期关怀）的另一个执行后端：
// 启用后这些任务改走中继；现实桥、屏幕速聊、快捷动作、微信仍走个人 Supabase。

import { kvGet, kvSet } from "./kv-db";

const RELAY_CONFIG_KEY = "ai_phone_cloud_relay_v1";

export const RELAY_PUSH_SW_SCOPE = "/relay-push/";
export const RELAY_SOURCE_URL = "https://github.com/happypastry12/ai-virtual-phone/tree/main/cloud-relay";
export const RELAY_DEPLOY_URL = `https://deploy.workers.cloudflare.com/?url=${RELAY_SOURCE_URL}`;

export type CloudRelayConfig = {
    url: string;
    secret: string;
    enabled: boolean;
    /** 最近一次测试通过的时间与中继版本，只用于设置页展示 */
    verifiedAt?: number;
    version?: string;
};

export type RelayHealth = {
    ok: boolean;
    error?: string;
    version?: string;
    capabilities?: string[];
    stats?: {
        pending: number;
        running: number;
        todayGenerated: number;
        dailyCap: number;
        subscriptions: number;
        unreadOutbox: number;
    };
};

export type RelayJobSummary = {
    id: string;
    triggerKey: string;
    kind: string;
    status: "pending" | "running" | "done" | "failed" | "cancelled";
    executeAt: string;
    note: string;
    attempts: number;
    createdAt: string;
    updatedAt: string;
};

const EMPTY_CONFIG: CloudRelayConfig = { url: "", secret: "", enabled: false };

/** 去空白、补 https://、去掉结尾斜杠和查询串，方便用户直接粘贴面板里的地址。 */
export function normalizeRelayUrl(value: string): string {
    let text = (value || "").trim();
    if (!text) return "";
    if (!/^https?:\/\//i.test(text)) text = `https://${text}`;
    try {
        const url = new URL(text);
        return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
    } catch {
        return "";
    }
}

export function loadCloudRelayConfig(): CloudRelayConfig {
    if (typeof window === "undefined") return { ...EMPTY_CONFIG };
    try {
        const raw = kvGet(RELAY_CONFIG_KEY);
        const parsed = raw ? JSON.parse(raw) as Partial<CloudRelayConfig> : null;
        if (!parsed || typeof parsed !== "object") return { ...EMPTY_CONFIG };
        return {
            url: normalizeRelayUrl(typeof parsed.url === "string" ? parsed.url : ""),
            secret: typeof parsed.secret === "string" ? parsed.secret.trim() : "",
            enabled: parsed.enabled === true,
            verifiedAt: typeof parsed.verifiedAt === "number" ? parsed.verifiedAt : undefined,
            version: typeof parsed.version === "string" ? parsed.version : undefined,
        };
    } catch {
        return { ...EMPTY_CONFIG };
    }
}

export function saveCloudRelayConfig(patch: Partial<CloudRelayConfig>): CloudRelayConfig {
    const next = { ...loadCloudRelayConfig(), ...patch };
    next.url = normalizeRelayUrl(next.url);
    next.secret = (next.secret || "").trim();
    kvSet(RELAY_CONFIG_KEY, JSON.stringify(next));
    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("cloud-relay-changed", { detail: next }));
    }
    return next;
}

/** 启用且地址、密钥齐全才算启用；任何一项缺失都不往中继发任务。 */
export function isCloudRelayActive(): boolean {
    const config = loadCloudRelayConfig();
    return config.enabled && Boolean(config.url) && Boolean(config.secret);
}

export function generateRelaySecret(): string {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    let raw = "";
    for (const byte of bytes) raw += String.fromCharCode(byte);
    return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function relayRequestUrl(base: string, action: string, params?: Record<string, string>): string {
    const query = new URLSearchParams({ action, ...(params || {}) });
    return `${base}/?${query.toString()}`;
}

export async function relayFetch(
    action: string,
    init: RequestInit = {},
    params?: Record<string, string>,
    override?: { url: string; secret: string },
): Promise<Response> {
    const config = override ?? loadCloudRelayConfig();
    const base = normalizeRelayUrl(config.url);
    if (!base || !config.secret) throw new Error("云端中继还没有填好地址和密钥。");
    const headers = new Headers(init.headers);
    headers.set("x-ai-phone-service-key", config.secret.trim());
    headers.set("x-ai-phone-origin", typeof window !== "undefined" ? window.location.origin : "");
    if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    return fetch(relayRequestUrl(base, action, params), { ...init, headers, cache: "no-store" });
}

/** 设置页「测试连接」：带密钥打健康检查，顺便拿到任务统计。 */
export async function probeCloudRelay(url: string, secret: string): Promise<RelayHealth> {
    const base = normalizeRelayUrl(url);
    if (!base) return { ok: false, error: "中继地址格式不对。" };
    if (!secret.trim()) return { ok: false, error: "请填写中继密钥。" };
    let response: Response;
    try {
        response = await relayFetch("health", {}, undefined, { url: base, secret });
    } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return {
            ok: false,
            error: `连不上中继（${detail}）。确认地址无误；如果你的网络打不开 *.workers.dev，需要在 Cloudflare 给这个 Worker 绑定自己的域名。`,
        };
    }
    const data = await response.json().catch(() => ({})) as RelayHealth & { service?: string; authed?: boolean; code?: string };
    if (response.status === 401) return { ok: false, error: "中继密钥不对：要和部署时填的 RELAY_SECRET 完全一致。" };
    if (data.code === "no_secret") return { ok: false, error: data.error || "中继还没设置 RELAY_SECRET。" };
    if (!response.ok || data.ok !== true || data.service !== "ai-phone-relay") {
        return { ok: false, error: data.error || `这个地址不是小手机中继（HTTP ${response.status}）。` };
    }
    return { ok: true, version: data.version, capabilities: data.capabilities, stats: data.stats };
}

/**
 * 切后台的瞬间请中继立刻接管。sendBeacon 发的是不带自定义头的简单请求（不触发预检），
 * 页面被冻结前最有可能送出去；不支持时退回 keepalive fetch。
 */
export function sendRelayRunNow(triggerKey: string): boolean {
    const config = loadCloudRelayConfig();
    const base = normalizeRelayUrl(config.url);
    if (!base || !config.secret) return false;
    const url = relayRequestUrl(base, "runnow");
    const body = JSON.stringify({ secret: config.secret, triggerKey });
    try {
        if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
            const blob = new Blob([body], { type: "text/plain;charset=UTF-8" });
            if (navigator.sendBeacon(url, blob)) return true;
        }
    } catch {
        // fall through to keepalive fetch
    }
    void fetch(url, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=UTF-8" },
        body,
        keepalive: true,
        cache: "no-store",
    }).catch(() => undefined);
    return true;
}

export async function listRelayJobs(limit = 30): Promise<RelayJobSummary[]> {
    const response = await relayFetch("jobs", {}, { limit: String(limit) });
    const data = await response.json().catch(() => ({})) as { ok?: boolean; jobs?: RelayJobSummary[]; error?: string };
    if (!response.ok || !data.ok) throw new Error(data.error || `读取任务记录失败（HTTP ${response.status}）`);
    return Array.isArray(data.jobs) ? data.jobs : [];
}

export async function getRelayJob(triggerKey: string): Promise<RelayJobSummary | null> {
    const response = await relayFetch("jobs", {}, { triggerKey });
    const data = await response.json().catch(() => ({})) as { ok?: boolean; job?: RelayJobSummary | null };
    if (!response.ok || !data.ok) return null;
    return data.job ?? null;
}

/** 任务记录里给人看的类别名。 */
export function describeRelayTriggerKey(triggerKey: string): string {
    if (triggerKey.startsWith("reply:")) return "回复接管";
    if (triggerKey.startsWith("followup:")) return "追问";
    if (triggerKey.startsWith("idle:")) return triggerKey.endsWith("+") ? "冷场重连 · 续发" : "冷场重连";
    if (triggerKey.startsWith("timedwake:")) return "定时主动消息";
    if (triggerKey.startsWith("periodcare:")) return "经期关怀";
    if (triggerKey.startsWith("test:")) return "测试推送";
    return "云端任务";
}
