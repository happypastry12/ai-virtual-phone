/**
 * 角色主页「〇〇の間」的数据：每个角色一份（主题、资料、掲示板、更新履历、访客计数）。
 */
import { kvGet, kvSet } from "../kv-db";

export type HomepageFrequency = "manual" | "daily" | "weekly" | "event";

export const HOMEPAGE_FREQUENCY_LABELS: Record<HomepageFrequency, string> = {
    event: "有大事时",
    daily: "每天",
    weekly: "每周",
    manual: "只在我点更新时",
};

export type HomepageTheme = {
    /** 铺满背景的 1~2 个 emoji */
    motif: string;
    background: string;
    titleFrom: string;
    titleTo: string;
    bandBg: string;
    bandColor: string;
    linkColor: string;
};

export type HomepageField = {
    label: string;
    value: string;
    /** 上一次的值（只保留最近一次改动，用来画删除线） */
    previous?: string;
    changedAt?: string;
};

export type HomepagePost = {
    id: string;
    number: number;
    /** guest：陌生人（比如生日事件里的可疑留言） */
    authorType: "user" | "character" | "guest";
    /** 角色 id；用户留言时为空 */
    authorId?: string;
    authorName: string;
    body: string;
    createdAt: string;
    reply?: { body: string; createdAt: string };
    /** 正在等主人回帖 */
    replyPending?: boolean;
};

export type HomepageLog = { id: string; at: string; text: string };

/** 页面上的固定文字，用角色自己的语言（开设时由模型给出） */
export type HomepageLabels = {
    profile: string;
    bbs: string;
    log: string;
    /** 访客计数那句话，{n} 会换成数字 */
    visitor: string;
};

export const DEFAULT_LABELS: HomepageLabels = {
    profile: "プロフィール",
    bbs: "掲示板",
    log: "更新履歴",
    visitor: "あなたは {n} 人目の訪問者です",
};

export type CharacterHomepage = {
    characterId: string;
    title: string;
    tagline: string;
    theme: HomepageTheme;
    labels?: HomepageLabels;
    fields: HomepageField[];
    posts: HomepagePost[];
    logs: HomepageLog[];
    counter: number;
    frequency: HomepageFrequency;
    /** 自动更新后让角色在 LINE 里来叫你看 */
    notifyOnUpdate: boolean;
    /** 其他角色偶尔来掲示板留言 */
    friendPosts: boolean;
    createdAt: string;
    updatedAt: string;
    lastVisitAt?: string;
};

const KEY = "ai_phone_homepages_v1";
export const HOMEPAGE_UPDATED_EVENT = "homepage-updated";

export const DEFAULT_THEME: HomepageTheme = {
    motif: "⭐",
    background: "#0b0b12",
    titleFrom: "#ff2a4a",
    titleTo: "#3a3aff",
    bandBg: "#2fd0ff",
    bandColor: "#c0203f",
    linkColor: "#4f86ff",
};

function loadMap(): Record<string, CharacterHomepage> {
    try {
        const raw = kvGet(KEY);
        const parsed = raw ? JSON.parse(raw) : {};
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

function saveMap(map: Record<string, CharacterHomepage>): void {
    kvSet(KEY, JSON.stringify(map));
}

export function loadHomepages(): CharacterHomepage[] {
    return Object.values(loadMap());
}

export function loadHomepage(characterId: string): CharacterHomepage | null {
    return loadMap()[characterId] ?? null;
}

export function saveHomepage(page: CharacterHomepage): CharacterHomepage {
    const map = loadMap();
    map[page.characterId] = page;
    saveMap(map);
    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(HOMEPAGE_UPDATED_EVENT, { detail: { characterId: page.characterId } }));
    }
    return page;
}

export function updateHomepage(characterId: string, change: (page: CharacterHomepage) => CharacterHomepage): CharacterHomepage | null {
    const current = loadHomepage(characterId);
    if (!current) return null;
    return saveHomepage(change(current));
}

export function deleteHomepage(characterId: string): void {
    const map = loadMap();
    delete map[characterId];
    saveMap(map);
    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(HOMEPAGE_UPDATED_EVENT, { detail: { characterId } }));
    }
}

export function makeId(prefix: string): string {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/** キリ番：整百、整千，或者全是同一个数字（111、2222……） */
export function isKiriban(count: number): boolean {
    if (count < 100) return false;
    if (count % 100 === 0) return true;
    return /^(\d)\1+$/.test(String(count));
}
