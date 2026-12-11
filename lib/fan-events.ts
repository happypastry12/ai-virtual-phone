/**
 * 小功能（主页、待機所、喫煙所……）发生的事，写进角色的短期记忆时间线，
 * 这样之后在 LINE 里聊天时角色也记得「你在我主页留过言」「你赢过我一次」。
 *
 * 时间线里按「自定义 APP 事件」的形式出现（同一个短期记忆开关控制）。
 */
import { kvGet, kvSet } from "./kv-db";

const FAN_EVENTS_KEY = "ai_phone_fan_events_v1";
const MAX_EVENTS = 400;

export type FanFeatureId = "homepage" | "standby" | "smoking" | "storage" | "birthday" | "pcpeek" | "worldline" | "wardrobe" | "prank" | "otodoke";

export type FanEvent = {
    id: string;
    characterId: string;
    feature: FanFeatureId;
    /** 时间线里的方括号标签，比如「主页」 */
    label: string;
    /** 一句话描述，站在角色视角写（用户叫什么都可以直接写名字） */
    summary: string;
    createdAt: string;
};

function loadAll(): FanEvent[] {
    try {
        const raw = kvGet(FAN_EVENTS_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed.filter(item => item && item.characterId && item.summary) : [];
    } catch {
        return [];
    }
}

/**
 * 写一条事件。传了 id 且已存在时覆盖那一条（并挪到最新），
 * 用来让「这次玩了几局」这种汇总只占一行。
 */
export function recordFanEvent(input: Omit<FanEvent, "id" | "createdAt"> & { id?: string; createdAt?: string }): FanEvent {
    const event: FanEvent = {
        characterId: input.characterId,
        feature: input.feature,
        label: input.label,
        summary: input.summary.trim().slice(0, 600),
        id: input.id || `fan_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        createdAt: input.createdAt || new Date().toISOString(),
    };
    const next = [...loadAll().filter(item => item.id !== event.id), event].slice(-MAX_EVENTS);
    kvSet(FAN_EVENTS_KEY, JSON.stringify(next));
    return event;
}

export function loadFanEvents(characterId?: string, options?: { afterTimestamp?: string }): FanEvent[] {
    return loadAll()
        .filter(event => !characterId || event.characterId === characterId)
        .filter(event => !options?.afterTimestamp || event.createdAt > options.afterTimestamp)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function deleteFanEventsForCharacter(characterId: string, feature?: FanFeatureId): void {
    const next = loadAll().filter(event => event.characterId !== characterId || (feature && event.feature !== feature));
    kvSet(FAN_EVENTS_KEY, JSON.stringify(next));
}
