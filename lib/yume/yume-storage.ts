/**
 * 回忆仓库「夢の跡」的数据：每个角色一间像素物置，里面是由回忆变成的物品。
 *
 * 房间位置（slot）：0~3 是墙上的架子，4~23 是地板（5 列 × 4 行）。没有 slot 的物品收在图鉴里。
 */
import { kvGet, kvSet } from "../kv-db";
import type { YumeCategory } from "./yume-icons";

export const YUME_SHELF_SLOTS = 4;
export const YUME_FLOOR_COLS = 5;
export const YUME_FLOOR_ROWS = 4;
export const YUME_SLOT_COUNT = YUME_SHELF_SLOTS + YUME_FLOOR_COLS * YUME_FLOOR_ROWS;
/** 自动摆放时的顺序：从中间往外，架子穿插其中 */
const PLACE_ORDER = [12, 1, 9, 16, 2, 6, 19, 14, 0, 11, 21, 7, 3, 17, 13, 4, 22, 8, 18, 10, 23, 5, 20, 15];

export type YumeSourceKind = "chat" | "standby" | "scene" | "homepage" | "milestone" | "birthday" | "wardrobe" | "worldline" | "otodoke";

export type YumeItem = {
    id: string;
    characterId: string;
    name: string;
    emoji: string;
    category: YumeCategory;
    /** 角色用自己的口吻写的说明 */
    description: string;
    /** 收进来时角色说的一句话 */
    comment?: string;
    sourceKind: YumeSourceKind;
    /** 比如「来自 11/14 深夜的聊天」「12/01 配信待機所」 */
    sourceLabel: string;
    sourceSessionId?: string;
    sourceMessageId?: string;
    sourceAt?: string;
    /** 当时那条消息的原文（节选） */
    quote?: string;
    slot?: number;
    createdAt: string;
    seenAt?: string;
    mentionedAt?: string;
    auto?: boolean;
    /** 同一来源只收一次 */
    dedupeKey?: string;
    milestone?: string;
};

export type YumeRoom = {
    characterId: string;
    items: YumeItem[];
    /** 上一次自动收藏（不管有没有收到东西） */
    lastAutoAt?: string;
    /** 已经开过的纪念格子：id → 时间 */
    milestones: Record<string, string>;
    createdAt: string;
    updatedAt: string;
};

type YumeStore = {
    rooms: Record<string, YumeRoom>;
    /** 每个角色的「每天自动收一件」开关，默认开 */
    autoCollect: Record<string, boolean>;
};

const YUME_KEY = "ai_phone_yume_v1";
export const YUME_UPDATED_EVENT = "yume-updated";

function loadStore(): YumeStore {
    try {
        const raw = kvGet(YUME_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return {
            rooms: parsed && typeof parsed.rooms === "object" && parsed.rooms ? parsed.rooms : {},
            autoCollect: parsed && typeof parsed.autoCollect === "object" && parsed.autoCollect ? parsed.autoCollect : {},
        };
    } catch {
        return { rooms: {}, autoCollect: {} };
    }
}

function saveStore(store: YumeStore): void {
    kvSet(YUME_KEY, JSON.stringify(store));
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(YUME_UPDATED_EVENT));
}

function emptyRoom(characterId: string): YumeRoom {
    const now = new Date().toISOString();
    return { characterId, items: [], milestones: {}, createdAt: now, updatedAt: now };
}

export function loadYumeRooms(): YumeRoom[] {
    return Object.values(loadStore().rooms);
}

export function loadYumeRoom(characterId: string): YumeRoom | null {
    return loadStore().rooms[characterId] ?? null;
}

export function saveYumeRoom(room: YumeRoom): YumeRoom {
    const store = loadStore();
    const next = { ...room, updatedAt: new Date().toISOString() };
    store.rooms[room.characterId] = next;
    saveStore(store);
    return next;
}

export function updateYumeRoom(characterId: string, updater: (room: YumeRoom) => YumeRoom): YumeRoom {
    return saveYumeRoom(updater(loadYumeRoom(characterId) ?? emptyRoom(characterId)));
}

export function makeYumeId(prefix = "yume"): string {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function firstFreeSlot(items: YumeItem[]): number | undefined {
    const used = new Set(items.map(item => item.slot).filter((slot): slot is number => typeof slot === "number"));
    return PLACE_ORDER.find(slot => !used.has(slot));
}

export type NewYumeItem = Omit<YumeItem, "id" | "createdAt" | "slot" | "seenAt" | "mentionedAt">;

/** 收进一件东西：自动摆进房间（满了就只进图鉴）。同一个 dedupeKey 只收一次，重复时返回 null。 */
export function addYumeItem(input: NewYumeItem): YumeItem | null {
    let created: YumeItem | null = null;
    updateYumeRoom(input.characterId, room => {
        if (input.dedupeKey && room.items.some(item => item.dedupeKey === input.dedupeKey)) return room;
        created = {
            ...input,
            id: makeYumeId("item"),
            createdAt: new Date().toISOString(),
            slot: firstFreeSlot(room.items),
        };
        return { ...room, items: [...room.items, created] };
    });
    return created;
}

export function updateYumeItem(characterId: string, itemId: string, patch: Partial<YumeItem>): YumeItem | null {
    let updated: YumeItem | null = null;
    updateYumeRoom(characterId, room => ({
        ...room,
        items: room.items.map(item => {
            if (item.id !== itemId) return item;
            updated = { ...item, ...patch, id: item.id, characterId: item.characterId };
            return updated;
        }),
    }));
    return updated;
}

/** 挪位置：目标格有东西就互换。slot 为 undefined 表示收起来（只留在图鉴里）。 */
export function moveYumeItem(characterId: string, itemId: string, slot: number | undefined): void {
    updateYumeRoom(characterId, room => {
        const moving = room.items.find(item => item.id === itemId);
        if (!moving) return room;
        if (slot === undefined) {
            return { ...room, items: room.items.map(item => (item.id === itemId ? { ...item, slot: undefined } : item)) };
        }
        const occupant = room.items.find(item => item.slot === slot && item.id !== itemId);
        return {
            ...room,
            items: room.items.map(item => {
                if (item.id === itemId) return { ...item, slot };
                if (occupant && item.id === occupant.id) return { ...item, slot: moving.slot };
                return item;
            }),
        };
    });
}

/** 把收起来的东西摆回房间（放第一个空格；满了返回 false）。 */
export function placeYumeItem(characterId: string, itemId: string): boolean {
    const room = loadYumeRoom(characterId);
    if (!room) return false;
    const slot = firstFreeSlot(room.items.filter(item => item.id !== itemId));
    if (slot === undefined) return false;
    moveYumeItem(characterId, itemId, slot);
    return true;
}

export function isYumeAutoCollectOn(characterId: string): boolean {
    return loadStore().autoCollect[characterId] !== false;
}

export function setYumeAutoCollect(characterId: string, on: boolean): void {
    const store = loadStore();
    store.autoCollect[characterId] = on;
    saveStore(store);
}
