/**
 * 世界線ラボ：从现有角色派生出的「另一条世界线的 TA」。
 *
 * 派生角色是一张独立的角色卡（同名同生日，人设由用户的想象生成），聊天和记忆都单独存。
 * 同一家人（本线 + 各条世界线）不会出现在同一个群里，也不会互相留言。
 */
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
};

type WorldlineStore = {
    records: WorldlineRecord[];
    /** 「大家想象中的 TA」：按本线角色缓存的关键词 */
    chips?: Record<string, string[]>;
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
