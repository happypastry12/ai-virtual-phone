// 交给云端的回复：等它从回传箱拉回来之前，聊天室一直显示「正在输入」。
// 切后台把本地请求掐断 → generateChatCompletion 把这条回复交给云端 → 这里登记并轮询回传箱，
// 合并到了就收尾；云端报错或迟迟不到，就在聊天里留一句说明，不让用户干等。

import { kvGet, kvSet } from "./kv-db";
import { pushChatMessage } from "./chat-storage";
import { getRelayJob } from "./cloud-relay";

export type PendingCloudReply = {
    sessionId: string;
    triggerKey: string;
    armAt: string;
    backend: "relay" | "supabase";
    since: number;
};

const STORE_KEY = "ai_phone_cloud_reply_pending_v1";
// Supabase 版要等每分钟一次的扫描，再加生成时间；中继是立即执行
const GIVE_UP_MS: Record<PendingCloudReply["backend"], number> = {
    relay: 6 * 60_000,
    supabase: 7 * 60_000,
};
const FAST_POLL_MS = 2_500;
const SLOW_POLL_MS = 8_000;
const FAST_PHASE_MS = 2 * 60_000;

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let polling = false;
const doneSeenAt = new Map<string, number>();

function loadAll(): PendingCloudReply[] {
    if (typeof window === "undefined") return [];
    try {
        const raw = kvGet(STORE_KEY);
        const parsed = raw ? JSON.parse(raw) as PendingCloudReply[] : [];
        return Array.isArray(parsed)
            ? parsed.filter(item => item && typeof item.sessionId === "string" && typeof item.triggerKey === "string")
            : [];
    } catch {
        return [];
    }
}

function saveAll(list: PendingCloudReply[]): void {
    kvSet(STORE_KEY, JSON.stringify(list));
}

function dispatch(name: "followup-started" | "followup-fired", sessionId: string): void {
    window.dispatchEvent(new CustomEvent(name, { detail: { sessionId } }));
}

export function isCloudReplyPending(sessionId: string): boolean {
    return loadAll().some(item => item.sessionId === sessionId);
}

export function markCloudReplyPending(input: Omit<PendingCloudReply, "since">): void {
    if (typeof window === "undefined") return;
    const list = loadAll().filter(item => item.sessionId !== input.sessionId);
    list.push({ ...input, since: Date.now() });
    saveAll(list);
    doneSeenAt.delete(input.sessionId);
    // 晚一拍再发「正在输入」：聊天室这一轮生成的收尾会先把生成状态复位
    window.setTimeout(() => dispatch("followup-started", input.sessionId), 80);
    schedulePoll(FAST_POLL_MS);
}

/** 云端回复已合并 / 用户另起一轮 / 放弃等待：移除登记。notify=true 时让聊天室刷新并收起正在输入。 */
export function clearCloudReplyPending(sessionId: string, options: { notify?: boolean } = {}): void {
    if (typeof window === "undefined") return;
    const list = loadAll();
    const next = list.filter(item => item.sessionId !== sessionId);
    if (next.length === list.length) return;
    saveAll(next);
    doneSeenAt.delete(sessionId);
    if (options.notify !== false) dispatch("followup-fired", sessionId);
}

function giveUp(item: PendingCloudReply, notice: string | null): void {
    clearCloudReplyPending(item.sessionId, { notify: false });
    if (notice) {
        pushChatMessage({ sessionId: item.sessionId, role: "system", content: notice });
    }
    dispatch("followup-fired", item.sessionId);
}

function schedulePoll(delayMs: number): void {
    if (typeof window === "undefined" || pollTimer !== null) return;
    pollTimer = setTimeout(() => {
        pollTimer = null;
        void pollOnce();
    }, delayMs);
}

async function pollOnce(): Promise<void> {
    if (polling) return;
    if (loadAll().length === 0) return;
    // 后台时不空转：回前台时回传箱消费者会强制拉一次，这里随后续上
    if (document.hidden) {
        schedulePoll(SLOW_POLL_MS);
        return;
    }
    polling = true;
    try {
        const { consumeServerOutbox } = await import("./push-outbox-client");
        await consumeServerOutbox({ force: true });
        const now = Date.now();
        for (const item of loadAll()) {
            const age = now - item.since;
            if (item.backend === "relay") {
                const job = await getRelayJob(item.triggerKey).catch(() => null);
                if (job?.status === "failed") {
                    giveUp(item, `⚠️ 云端也没能生成这条回复：${job.note || "原因不明"}。可以点「重新生成」再试一次。`);
                    continue;
                }
                if (job?.status === "cancelled" || (!job && age > 30_000)) {
                    giveUp(item, null);
                    continue;
                }
                if (job?.status === "done") {
                    // 已生成但回传箱里没找到（多半被另一台设备先拉走了）：再给一轮机会后收尾
                    const seen = doneSeenAt.get(item.sessionId) ?? now;
                    doneSeenAt.set(item.sessionId, seen);
                    if (now - seen > 15_000) giveUp(item, null);
                    continue;
                }
            }
            if (age > GIVE_UP_MS[item.backend]) {
                giveUp(item, "⚠️ 云端没有按时送回这条回复，可以点「重新生成」再试一次。");
            }
        }
    } catch (error) {
        console.warn("[CloudReplyPending] poll failed:", error);
    } finally {
        polling = false;
        const remaining = loadAll();
        if (remaining.length > 0) {
            const youngest = Math.min(...remaining.map(item => Date.now() - item.since));
            schedulePoll(youngest < FAST_PHASE_MS ? FAST_POLL_MS : SLOW_POLL_MS);
        }
    }
}

/** 启动时调用：上次关掉 App 前还有没等到的云端回复，就接着等（太久远的直接清掉）。 */
export function resumeCloudReplyPolling(): void {
    if (typeof window === "undefined") return;
    const now = Date.now();
    const list = loadAll();
    const fresh = list.filter(item => now - item.since < GIVE_UP_MS[item.backend] + 5 * 60_000);
    if (fresh.length !== list.length) saveAll(fresh);
    if (fresh.length > 0) schedulePoll(1_000);
}
