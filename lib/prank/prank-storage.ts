/**
 * ムフフ链接：角色偶尔丢来一个「可疑链接」，点开是平成「ブラクラ」式的整人弹窗（只有文字和动画）。
 * 这里存每个角色的频率设置和发过的链接。
 */
import { kvGet, kvSet } from "../kv-db";

export type PrankFrequency = "off" | "rare" | "sometimes" | "often";

export const PRANK_FREQUENCY_LABELS: Record<PrankFrequency, string> = {
    off: "关",
    rare: "偶尔",
    sometimes: "有时",
    often: "经常",
};

export type PrankScript = {
    /** 发链接前说的一句 */
    intro: string;
    /** 链接标题，比如「【閲覧注意】ムフフ画像.jpg」 */
    title: string;
    /** 红字警告，比如「※未成年閲覧禁止」 */
    warning: string;
    /** 假网址 */
    url: string;
    /** 弹窗里那句，比如「佐伯イッテツに騙されました。」 */
    trap: string;
    /** 大字，比如「ひっかかったな？」 */
    shout: string;
    /** 画面那头的反应 */
    laugh: string;
};

export type PrankRecord = {
    id: string;
    characterId: string;
    sessionId?: string;
    messageId?: string;
    script: PrankScript;
    createdAt: string;
    openedAt?: string;
};

type PrankStore = {
    frequency: Record<string, PrankFrequency>;
    pranks: PrankRecord[];
    lastAt: Record<string, string>;
};

const PRANK_KEY = "ai_phone_prank_v1";
const MAX_PRANKS = 60;
export const PRANK_UPDATED_EVENT = "prank-updated";
/** 打开整人弹窗：detail = { prankId } 或 { characterId, script, source: "homepage" } */
export const PRANK_OPEN_EVENT = "prank-open";
export const DEFAULT_PRANK_FREQUENCY: PrankFrequency = "rare";

function loadStore(): PrankStore {
    try {
        const raw = kvGet(PRANK_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return {
            frequency: parsed?.frequency && typeof parsed.frequency === "object" ? parsed.frequency : {},
            pranks: Array.isArray(parsed?.pranks) ? parsed.pranks : [],
            lastAt: parsed?.lastAt && typeof parsed.lastAt === "object" ? parsed.lastAt : {},
        };
    } catch {
        return { frequency: {}, pranks: [], lastAt: {} };
    }
}

function saveStore(store: PrankStore): void {
    kvSet(PRANK_KEY, JSON.stringify(store));
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(PRANK_UPDATED_EVENT));
}

export function loadPrankFrequency(characterId: string): PrankFrequency {
    return loadStore().frequency[characterId] ?? DEFAULT_PRANK_FREQUENCY;
}

export function savePrankFrequency(characterId: string, frequency: PrankFrequency): void {
    const store = loadStore();
    store.frequency = { ...store.frequency, [characterId]: frequency };
    saveStore(store);
}

export function loadPranks(characterId?: string): PrankRecord[] {
    return loadStore().pranks.filter(item => !characterId || item.characterId === characterId);
}

export function findPrank(prankId: string): PrankRecord | null {
    return loadStore().pranks.find(item => item.id === prankId) ?? null;
}

export function savePrank(record: PrankRecord): PrankRecord {
    const store = loadStore();
    store.pranks = [...store.pranks.filter(item => item.id !== record.id), record].slice(-MAX_PRANKS);
    store.lastAt = { ...store.lastAt, [record.characterId]: record.createdAt };
    saveStore(store);
    return record;
}

export function markPrankOpened(prankId: string): PrankRecord | null {
    const store = loadStore();
    const record = store.pranks.find(item => item.id === prankId);
    if (!record || record.openedAt) return record ?? null;
    record.openedAt = new Date().toISOString();
    saveStore(store);
    return record;
}

export function lastPrankAt(characterId: string): number {
    const value = loadStore().lastAt[characterId];
    return value ? new Date(value).getTime() : 0;
}

export function latestPrank(characterId: string): PrankRecord | null {
    const list = loadPranks(characterId);
    return list[list.length - 1] ?? null;
}
