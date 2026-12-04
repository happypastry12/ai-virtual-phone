/**
 * 世界線ラボ：从现有角色派生出的「另一条世界线的 TA」。
 *
 * 派生角色是一张独立的角色卡（同名同生日，人设由用户的想象生成），聊天和记忆都单独存。
 * 同一家人（本线 + 各条世界线）不会出现在同一个群里，也不会互相留言。
 */
import type { ChatMessage } from "../chat-storage";
import { kvGet, kvSet } from "../kv-db";

export type WorldlineDiff = { aspect: string; original: string; main: string };

export type WorldlineRecord = {
    id: string;
    /** 本线角色 */
    baseId: string;
    /** 派生出来的角色 */
    characterId: string;
    /** 派生角色单独住的「世界」（角色档案里的世界分组）：和本线互相看不到朋友圈 */
    worldId?: string;
    /** 和派生角色的私聊 */
    sessionId?: string;
    /** β、γ、δ…… */
    label: string;
    /** 比如「原作」「ヴィラン」 */
    title: string;
    chips: string[];
    free: string;
    shift: number;
    profile: {
        kana: string;
        romaji: string;
        tagline: string;
        fanName: string;
        diffs: WorldlineDiff[];
        score: number;
        firstLine: string;
    };
    createdAt: string;
    /** 越境便开通的时间：开通后两边可以跨世界线互相寄小东西 */
    deliveryAt?: string;
};

/** 收下越境便的记录（按消息 id） */
export type ParcelReceipt = { receivedAt: string; yumeItemId?: string };

type WorldlineStore = {
    records: WorldlineRecord[];
    /** 「大家想象中的 TA」：按本线角色缓存的关键词 */
    chips?: Record<string, string[]>;
    /** 越境便：哪些包裹已经收下了 */
    parcels?: Record<string, ParcelReceipt>;
};

const WORLDLINE_KEY = "ai_phone_worldline_v1";
export const WORLDLINE_UPDATED_EVENT = "worldline-updated";
export const WORLDLINE_LABELS = ["β", "γ", "δ", "ε", "ζ", "η", "θ", "ι", "κ", "λ"];

function loadStore(): WorldlineStore {
    try {
        const raw = kvGet(WORLDLINE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return {
            records: Array.isArray(parsed?.records) ? parsed.records : [],
            chips: parsed?.chips && typeof parsed.chips === "object" ? parsed.chips : {},
            parcels: parsed?.parcels && typeof parsed.parcels === "object" ? parsed.parcels : {},
        };
    } catch {
        return { records: [] };
    }
}

function saveStore(store: WorldlineStore): void {
    kvSet(WORLDLINE_KEY, JSON.stringify(store));
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(WORLDLINE_UPDATED_EVENT));
}

export function loadWorldlines(baseId?: string): WorldlineRecord[] {
    return loadStore().records.filter(record => !baseId || record.baseId === baseId);
}

export function saveWorldline(record: WorldlineRecord): WorldlineRecord {
    const store = loadStore();
    store.records = [...store.records.filter(item => item.id !== record.id), record];
    saveStore(store);
    return record;
}

export function loadWorldlineChips(baseId: string): string[] {
    return loadStore().chips?.[baseId] ?? [];
}

export function saveWorldlineChips(baseId: string, chips: string[]): void {
    const store = loadStore();
    store.chips = { ...(store.chips || {}), [baseId]: chips };
    saveStore(store);
}

export function removeWorldline(id: string): void {
    const store = loadStore();
    store.records = store.records.filter(item => item.id !== id);
    saveStore(store);
}

/** 这个角色是不是某条世界线派生出来的。 */
export function getWorldlineOf(characterId: string): WorldlineRecord | null {
    return loadStore().records.find(record => record.characterId === characterId) ?? null;
}

/** 列表里区分同名的另一条世界线：比如「（原作）」；本线返回空串。 */
export function worldlineSuffix(characterId: string): string {
    const record = getWorldlineOf(characterId);
    return record ? `（${record.title}）` : "";
}

/** 同一家人：本线 + 它所有的世界线。 */
export function worldlineFamily(characterId: string): Set<string> {
    const records = loadStore().records;
    const base = records.find(record => record.characterId === characterId)?.baseId ?? characterId;
    const family = new Set<string>([base]);
    records.filter(record => record.baseId === base).forEach(record => family.add(record.characterId));
    return family;
}

/** 两个角色是不是不同世界线的同一个人（对消灭防止：不能同框、不能互相发消息）。 */
export function isWorldlineConflict(a: string, b: string): boolean {
    if (a === b) return false;
    const family = worldlineFamily(a);
    return family.size > 1 && family.has(b);
}

/** 从成员里去掉会撞上的人（先到先得）。 */
export function filterWorldlineConflicts(ids: string[]): string[] {
    const kept: string[] = [];
    for (const id of ids) {
        if (!kept.some(other => isWorldlineConflict(id, other))) kept.push(id);
    }
    return kept;
}

/** 私聊对象是不是 viewer 另一条世界线的自己（这段聊天对 viewer 不可见）。 */
export function isWorldlineSessionHidden(session: { isGroup?: boolean; contactId: string }, viewerId: string): boolean {
    return !session.isGroup && isWorldlineConflict(session.contactId, viewerId);
}

export function nextWorldlineLabel(baseId: string): string {
    const used = new Set(loadWorldlines(baseId).map(record => record.label));
    return WORLDLINE_LABELS.find(label => !used.has(label)) ?? `Ω${used.size}`;
}

// ── 越境便：跨世界线互相寄小东西 ────────────────────────

/** 东西名前面的表情符号拆出来（没有就用 📦） */
export function splitParcelItem(raw: string): { emoji: string; name: string } {
    const text = raw.trim();
    const match = text.match(/^(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)\s*/u);
    if (!match) return { emoji: "📦", name: text };
    return { emoji: match[1], name: text.slice(match[0].length).trim() || text };
}

/** 越境便的消息：内容就是标签本身（模型在历史里看到的和它要写的一样），卡片数据放在 mediaData */
export function buildParcelPart(rawItem: string, rawNote?: string): { content: string; mediaType: ChatMessage["mediaType"]; mediaData: ChatMessage["mediaData"] } {
    const item = rawItem.trim().slice(0, 40);
    const note = (rawNote ?? "").trim().slice(0, 80);
    const { emoji, name } = splitParcelItem(item);
    return {
        content: `[越境便:${item}${note ? `:${note}` : ""}]`,
        mediaType: "fan_card",
        mediaData: {
            fanFeature: "worldline",
            fanTitle: name,
            fanBody: note,
            fanLaunch: { parcel: "1", emoji },
            label: "越境便",
        },
    };
}

export function isParcelMessage(message: Pick<ChatMessage, "mediaType" | "mediaData">): boolean {
    return message.mediaType === "fan_card" && message.mediaData?.fanFeature === "worldline" && message.mediaData?.fanLaunch?.parcel === "1";
}

export function loadParcelReceipt(messageId: string): ParcelReceipt | null {
    return loadStore().parcels?.[messageId] ?? null;
}

export function saveParcelReceipt(messageId: string, receipt: ParcelReceipt): void {
    const store = loadStore();
    store.parcels = { ...(store.parcels || {}), [messageId]: receipt };
    saveStore(store);
}

/**
 * 写进世界线角色提示词的「越境便」说明（开通以后才有）：告诉 TA 可以寄东西、怎么写。
 * 放在角色描述后面，所以开通之前就派生出来的角色也能用。
 */
export function formatWorldlineForPrompt(characterId: string): string {
    const record = getWorldlineOf(characterId);
    if (!record?.deliveryAt) return "";
    return [
        "【越境便】{{user}}做出了能跨世界线寄东西的「越境便」，从此你们可以互相寄小东西：吃的、喝的、小物件、信、照片都行；人和活物寄不了，太大的也不行。",
        "想寄给{{user}}的时候，单独一行写：[越境便:东西:一句留言]。东西前面可以加一个表情符号；东西和留言都用你平时说话的语言，例如 [越境便:🍙饭团:做多了]。",
        "不用每次都寄，像平时分东西给人那样，想分享的时候再寄。{{user}}寄来的东西会以 [越境便:东西:留言] 的样子出现在{{user}}的消息里。",
    ].join("\n");
}
