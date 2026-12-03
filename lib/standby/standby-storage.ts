/**
 * 配信待機所（抢频道权小游戏）的数据：每个角色一份对手名单（各种不同版本的 TA）和战绩。
 */
import { kvGet, kvSet } from "../kv-db";

export type StandbySpeed = "fast" | "normal" | "slow" | "moody" | "jumpy";

export const STANDBY_SPEEDS: StandbySpeed[] = ["fast", "normal", "slow", "moody", "jumpy"];

export const STANDBY_SPEED_LABELS: Record<StandbySpeed, string> = {
    fast: "手快",
    normal: "普通",
    slow: "慢吞吞",
    moody: "看心情",
    jumpy: "急性子，会抢跑",
};

export type StandbyVariant = {
    id: string;
    /** 比如「1年目の佐伯」 */
    name: string;
    /** 一句话说明是哪种 TA */
    tag: string;
    emoji: string;
    color: string;
    speed: StandbySpeed;
    /** 开局前的垃圾话 */
    trash: string;
    /** 赢了以后嘲讽用户 */
    win: string[];
    /** 输给用户时 */
    lose: string;
    /** 输了以后来 LINE 约再战 */
    rematch: string;
    /** 这一局参不参加 */
    enabled: boolean;
};

/** 赢了以后输家透露的「情報」 */
export type StandbyInfo = {
    id: string;
    variantName: string;
    title: string;
    line: string;
    /** 用户那一局的反应时间（毫秒） */
    ms: number;
    at: string;
};

export type StandbySession = {
    /** 对应短期记忆里那条汇总事件 */
    eventId: string;
    startedAt: string;
    updatedAt: string;
    wins: number;
    losses: number;
    best?: number;
    /** 各个版本赢了用户几次 */
    rivalWins: Record<string, number>;
};

export type StandbyRecord = {
    characterId: string;
    variants: StandbyVariant[];
    wins: number;
    losses: number;
    /** 用户本地日期（比如 2026-12-03），跨天时清零当日战绩 */
    day: string;
    dayWins: number;
    dayLosses: number;
    /** 当前连败次数 */
    streak: number;
    best?: number;
    /** 最近几局用户的反应时间（毫秒），对手的速度跟着它调整 */
    recent: number[];
    infos: StandbyInfo[];
    session?: StandbySession | null;
    /** 赢了以后，输家过一阵来 LINE 约再战 */
    rematch?: { dueAt: string; variantId: string } | null;
    createdAt: string;
    updatedAt: string;
};

export type StandbySettings = {
    /** 连输 5 局后，对手偷偷放水 */
    mercy: boolean;
    /** 赢了以后，输家过一阵来 LINE 约再战 */
    rematch: boolean;
};

type StandbyStore = {
    records: Record<string, StandbyRecord>;
    settings: StandbySettings;
};

const STANDBY_KEY = "ai_phone_standby_v1";
export const STANDBY_UPDATED_EVENT = "standby-updated";
export const DEFAULT_STANDBY_SETTINGS: StandbySettings = { mercy: true, rematch: true };

function loadStore(): StandbyStore {
    try {
        const raw = kvGet(STANDBY_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return {
            records: parsed && typeof parsed.records === "object" && parsed.records ? parsed.records : {},
            settings: { ...DEFAULT_STANDBY_SETTINGS, ...(parsed?.settings || {}) },
        };
    } catch {
        return { records: {}, settings: { ...DEFAULT_STANDBY_SETTINGS } };
    }
}

function saveStore(store: StandbyStore): void {
    kvSet(STANDBY_KEY, JSON.stringify(store));
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(STANDBY_UPDATED_EVENT));
}

export function localDayKey(date = new Date()): string {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 跨天后把当日战绩归零（只影响显示，不写回）。 */
function withToday(record: StandbyRecord): StandbyRecord {
    const today = localDayKey();
    return record.day === today ? record : { ...record, day: today, dayWins: 0, dayLosses: 0 };
}

export function loadStandbyRecords(): StandbyRecord[] {
    return Object.values(loadStore().records).map(withToday);
}

export function loadStandbyRecord(characterId: string): StandbyRecord | null {
    const record = loadStore().records[characterId];
    return record ? withToday(record) : null;
}

export function saveStandbyRecord(record: StandbyRecord): StandbyRecord {
    const store = loadStore();
    const next = { ...record, updatedAt: new Date().toISOString() };
    store.records[record.characterId] = next;
    saveStore(store);
    return next;
}

export function updateStandbyRecord(characterId: string, updater: (record: StandbyRecord) => StandbyRecord): StandbyRecord | null {
    const current = loadStandbyRecord(characterId);
    if (!current) return null;
    return saveStandbyRecord(updater(current));
}

export function deleteStandbyRecord(characterId: string): void {
    const store = loadStore();
    delete store.records[characterId];
    saveStore(store);
}

export function loadStandbySettings(): StandbySettings {
    return loadStore().settings;
}

export function saveStandbySettings(patch: Partial<StandbySettings>): StandbySettings {
    const store = loadStore();
    store.settings = { ...store.settings, ...patch };
    saveStore(store);
    return store.settings;
}

export function makeStandbyId(prefix: string): string {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function emptyStandbyRecord(characterId: string, variants: StandbyVariant[]): StandbyRecord {
    const now = new Date().toISOString();
    return {
        characterId,
        variants,
        wins: 0,
        losses: 0,
        day: localDayKey(),
        dayWins: 0,
        dayLosses: 0,
        streak: 0,
        recent: [],
        infos: [],
        session: null,
        rematch: null,
        createdAt: now,
        updatedAt: now,
    };
}

/** 秒数显示：0.158 */
export function formatSeconds(ms: number): string {
    return (ms / 1000).toFixed(3);
}
