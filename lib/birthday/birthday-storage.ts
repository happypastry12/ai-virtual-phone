/**
 * 生日事件的数据：每个角色的生日、提前写好的事件脚本、进行中 / 通关的事件。
 */
import { kvGet, kvSet } from "../kv-db";

export type BirthdayStepId = "pc" | "bbs" | "standby" | "gate" | "finale";
export const BIRTHDAY_INVESTIGATION_STEPS: BirthdayStepId[] = ["pc", "bbs", "standby"];
export const BIRTHDAY_STEPS: BirthdayStepId[] = ["pc", "bbs", "standby", "gate", "finale"];

export type BirthdayScript = {
    title: string;
    item: { name: string; emoji: string; reveal: string };
    outfit: { name: string; description: string } | null;
    kickoff: string[];
    friends: { characterId: string; name: string; line: string }[];
    pc: { fileName: string; content: string; found: string };
    bbs: { author: string; post: string; found: string };
    standby: { line: string; found: string };
    gate: { place: string; speaker: string; lines: string[]; choices: { label: string; result: string }[] };
    finale: { line: string };
};

export type BirthdayEvent = {
    id: string;
    characterId: string;
    year: number;
    /** 生日当天（角色当地日期）YYYY-MM-DD */
    day: string;
    startedAt: string;
    /** 「配信開始」的时间：过了也能继续，只是文字会变 */
    deadline: string;
    status: "active" | "cleared";
    rehearsal?: boolean;
    script: BirthdayScript;
    steps: Partial<Record<BirthdayStepId, string>>;
    choice?: number;
    card?: { text: string; at: string };
    rewards?: { yumeItemIds: string[]; outfitId?: string };
    clearedAt?: string;
};

type BirthdayStore = {
    birthdays: Record<string, { month: number; day: number }>;
    /** 提前一天写好的脚本：角色 → { year, script } */
    prepared: Record<string, { year: number; script: BirthdayScript; at: string }>;
    events: Record<string, BirthdayEvent[]>;
};

const BIRTHDAY_KEY = "ai_phone_birthday_v1";
export const BIRTHDAY_UPDATED_EVENT = "birthday-updated";

function loadStore(): BirthdayStore {
    try {
        const raw = kvGet(BIRTHDAY_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return {
            birthdays: parsed?.birthdays && typeof parsed.birthdays === "object" ? parsed.birthdays : {},
            prepared: parsed?.prepared && typeof parsed.prepared === "object" ? parsed.prepared : {},
            events: parsed?.events && typeof parsed.events === "object" ? parsed.events : {},
        };
    } catch {
        return { birthdays: {}, prepared: {}, events: {} };
    }
}

function saveStore(store: BirthdayStore): void {
    kvSet(BIRTHDAY_KEY, JSON.stringify(store));
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(BIRTHDAY_UPDATED_EVENT));
}

export function loadBirthday(characterId: string): { month: number; day: number } | null {
    return loadStore().birthdays[characterId] ?? null;
}

export function loadBirthdays(): Record<string, { month: number; day: number }> {
    return loadStore().birthdays;
}

export function saveBirthday(characterId: string, value: { month: number; day: number } | null): void {
    const store = loadStore();
    if (value) store.birthdays[characterId] = value;
    else delete store.birthdays[characterId];
    saveStore(store);
}

export function loadPreparedScript(characterId: string, year: number): BirthdayScript | null {
    const prepared = loadStore().prepared[characterId];
    return prepared && prepared.year === year ? prepared.script : null;
}

export function savePreparedScript(characterId: string, year: number, script: BirthdayScript): void {
    const store = loadStore();
    store.prepared[characterId] = { year, script, at: new Date().toISOString() };
    saveStore(store);
}

export function loadBirthdayEvents(characterId: string): BirthdayEvent[] {
    return loadStore().events[characterId] ?? [];
}

/** 进行中的事件（每个角色同时只有一个）。 */
export function loadActiveBirthdayEvent(characterId: string): BirthdayEvent | null {
    return loadBirthdayEvents(characterId).find(event => event.status === "active") ?? null;
}

export function loadAllActiveBirthdayEvents(): BirthdayEvent[] {
    return Object.values(loadStore().events).flat().filter(event => event.status === "active");
}

export function loadLatestBirthdayEvent(characterId: string): BirthdayEvent | null {
    const events = loadBirthdayEvents(characterId);
    return events.length ? events[events.length - 1] : null;
}

export function saveBirthdayEvent(event: BirthdayEvent): BirthdayEvent {
    const store = loadStore();
    const list = store.events[event.characterId] ?? [];
    const index = list.findIndex(item => item.id === event.id);
    store.events[event.characterId] = index >= 0 ? list.map(item => (item.id === event.id ? event : item)) : [...list, event].slice(-10);
    saveStore(store);
    return event;
}

export function updateBirthdayEvent(characterId: string, eventId: string, updater: (event: BirthdayEvent) => BirthdayEvent): BirthdayEvent | null {
    const current = loadBirthdayEvents(characterId).find(item => item.id === eventId);
    return current ? saveBirthdayEvent(updater(current)) : null;
}

export function deleteBirthdayEvent(characterId: string, eventId: string): void {
    const store = loadStore();
    store.events[characterId] = (store.events[characterId] ?? []).filter(item => item.id !== eventId);
    saveStore(store);
}
