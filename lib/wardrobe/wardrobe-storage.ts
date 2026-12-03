/**
 * 衣装柜的数据：每个角色的衣装（立绘由用户自己上传，App 不生成图片）。
 *
 * 衣装 = 名字 + 文字描述 + 部件开关（帽子 かぶる/とる……）+ 每种组合的立绘（可选）。
 * 立绘存在媒体库里（media-store://），这里只记引用。生日事件、待機所等功能可以直接解锁一套。
 */
import { kvGet, kvSet } from "../kv-db";

export type WardrobePart = {
    id: string;
    label: string;
    /** 当前是不是「开」的那一边 */
    on: boolean;
    /** 两边的叫法，比如 かぶる / とる；不写就是「有 / 无」 */
    onLabel?: string;
    offLabel?: string;
};

export type WardrobeOutfit = {
    id: string;
    characterId: string;
    name: string;
    description: string;
    /** 默认立绘（某个组合没有图时用它） */
    image?: string;
    /** 每种部件组合的立绘：key 见 comboKey */
    images?: Record<string, string>;
    /** 撮影会里各个姿势的立绘（可选） */
    poseImages?: Record<string, string>;
    /** 从哪来的：生日事件、待機所、手动添加…… */
    source: string;
    unlockedAt: string;
    /** 正在穿 */
    wearing?: boolean;
    /** 可切换的部件（比如 帽子 / 袖 / 发型） */
    parts?: WardrobePart[];
    /** 「通常」：平时的样子，穿着它时不往提示词里写衣装 */
    isDefault?: boolean;
    /** 用户在衣装柜里看过了（没看过的显示 NEW） */
    seen?: boolean;
    /** 聊到这些话题时自动换上 */
    auto?: { enabled: boolean; keywords: string[] };
    lastWornAt?: string;
    firstWornAt?: string;
};

export type ShootScript = {
    opening: string;
    poses: Record<string, string>;
    /** 部件 id → [换成「开」时说的, 换成「关」时说的] */
    parts: Record<string, [string, string]>;
    framing: Record<string, string>;
    shutter: string[];
    card: string;
    createdAt: string;
};

type WardrobeStore = {
    outfits: Record<string, WardrobeOutfit[]>;
    /** 撮影会台词：outfitId → 台词（生成一次就留着） */
    scripts?: Record<string, ShootScript>;
    /** 换装后让角色发 LINE 给你看，默认开 */
    announce?: boolean;
};

const WARDROBE_KEY = "ai_phone_wardrobe_v1";
export const WARDROBE_UPDATED_EVENT = "wardrobe-updated";
export const DEFAULT_OUTFIT_NAME = "通常";

function loadStore(): WardrobeStore {
    try {
        const raw = kvGet(WARDROBE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return {
            outfits: parsed?.outfits && typeof parsed.outfits === "object" ? parsed.outfits : {},
            scripts: parsed?.scripts && typeof parsed.scripts === "object" ? parsed.scripts : {},
            announce: typeof parsed?.announce === "boolean" ? parsed.announce : true,
        };
    } catch {
        return { outfits: {}, scripts: {}, announce: true };
    }
}

function saveStore(store: WardrobeStore): void {
    kvSet(WARDROBE_KEY, JSON.stringify(store));
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(WARDROBE_UPDATED_EVENT));
}

export function makeWardrobeId(prefix: string): string {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function loadOutfits(characterId: string): WardrobeOutfit[] {
    return loadStore().outfits[characterId] ?? [];
}

export function loadAllOutfits(): Record<string, WardrobeOutfit[]> {
    return loadStore().outfits;
}

export function findOutfit(characterId: string, outfitId: string): WardrobeOutfit | null {
    return loadOutfits(characterId).find(item => item.id === outfitId) ?? null;
}

export function saveOutfit(outfit: WardrobeOutfit): WardrobeOutfit {
    const store = loadStore();
    const list = store.outfits[outfit.characterId] ?? [];
    const index = list.findIndex(item => item.id === outfit.id);
    store.outfits[outfit.characterId] = index >= 0 ? list.map(item => (item.id === outfit.id ? outfit : item)) : [...list, outfit];
    saveStore(store);
    return outfit;
}

export function updateOutfit(characterId: string, outfitId: string, updater: (outfit: WardrobeOutfit) => WardrobeOutfit): WardrobeOutfit | null {
    const current = findOutfit(characterId, outfitId);
    return current ? saveOutfit(updater(current)) : null;
}

export function deleteOutfit(characterId: string, outfitId: string): void {
    const store = loadStore();
    store.outfits[characterId] = (store.outfits[characterId] ?? []).filter(item => item.id !== outfitId);
    if (store.scripts) delete store.scripts[outfitId];
    saveStore(store);
}

/** 现在穿的那套（没换过就是 null） */
export function getWearingOutfit(characterId: string): WardrobeOutfit | null {
    return loadOutfits(characterId).find(item => item.wearing) ?? null;
}

/** 换上一套：其他的都脱下。 */
export function setWearingOutfit(characterId: string, outfitId: string): WardrobeOutfit | null {
    const store = loadStore();
    const list = store.outfits[characterId] ?? [];
    if (!list.some(item => item.id === outfitId)) return null;
    const now = new Date().toISOString();
    store.outfits[characterId] = list.map(item => (item.id === outfitId
        ? { ...item, wearing: true, seen: true, lastWornAt: now, firstWornAt: item.firstWornAt ?? now }
        : { ...item, wearing: false }));
    saveStore(store);
    return store.outfits[characterId].find(item => item.id === outfitId) ?? null;
}

/** 没有「通常」时补一套（衣装柜第一次打开时）。 */
export function ensureDefaultOutfit(characterId: string): WardrobeOutfit {
    const existing = loadOutfits(characterId).find(item => item.isDefault);
    if (existing) return existing;
    const outfit: WardrobeOutfit = {
        id: makeWardrobeId("outfit"),
        characterId,
        name: DEFAULT_OUTFIT_NAME,
        description: "平时的样子",
        source: "默认",
        unlockedAt: new Date().toISOString(),
        isDefault: true,
        seen: true,
        wearing: !loadOutfits(characterId).some(item => item.wearing),
    };
    const store = loadStore();
    store.outfits[characterId] = [outfit, ...(store.outfits[characterId] ?? [])];
    saveStore(store);
    return outfit;
}

/** 解锁一套衣装（同名的只解锁一次）。 */
export function unlockOutfit(input: {
    characterId: string;
    name: string;
    description: string;
    source: string;
    parts?: (string | { label: string; onLabel?: string; offLabel?: string })[];
}): WardrobeOutfit {
    const existing = loadOutfits(input.characterId).find(item => item.name === input.name);
    if (existing) return existing;
    return saveOutfit({
        id: makeWardrobeId("outfit"),
        characterId: input.characterId,
        name: input.name,
        description: input.description,
        source: input.source,
        unlockedAt: new Date().toISOString(),
        parts: input.parts?.map((part, index) => (typeof part === "string"
            ? { id: `part_${index}`, label: part, on: true }
            : { id: `part_${index}`, label: part.label, onLabel: part.onLabel, offLabel: part.offLabel, on: true })),
    });
}

// ── 部件组合 ───────────────────────────────────────

export function partStateLabel(part: WardrobePart, on = part.on): string {
    return on ? (part.onLabel?.trim() || "有") : (part.offLabel?.trim() || "无");
}

/** 部件组合的 key：同一套部件、同样的开关 → 同一张图 */
export function comboKey(parts: WardrobePart[] | undefined): string {
    return (parts ?? []).map(part => `${part.id}:${part.on ? 1 : 0}`).join("|");
}

/** 当前组合的立绘：有对应的图就用，没有就用默认立绘 */
export function outfitImage(outfit: WardrobeOutfit): { ref?: string; exact: boolean } {
    const exact = outfit.images?.[comboKey(outfit.parts)];
    if (exact) return { ref: exact, exact: true };
    return { ref: outfit.image, exact: !(outfit.parts?.length) && Boolean(outfit.image) };
}

export function describeParts(outfit: WardrobeOutfit): string {
    return (outfit.parts ?? []).map(part => `${part.label}：${partStateLabel(part)}`).join("、");
}

/**
 * 写进提示词的「现在的衣装」（聊天、主页、回忆仓库……所有走预设装配的调用都会带上）。
 * 穿着「通常」或者没换过时不写。
 */
export function formatWearingForPrompt(characterId: string): string {
    const outfit = getWearingOutfit(characterId);
    if (!outfit || outfit.isDefault) return "";
    const parts = describeParts(outfit);
    return [
        `【现在的衣装】你现在穿着「${outfit.name}」：${outfit.description}${parts ? `（${parts}）` : ""}。`,
        "这是{{user}}在衣装柜里给你换上的；被问到或者话题相关时自然地提起，不用每句都说。",
    ].join("\n");
}

// ── 撮影会台词 ─────────────────────────────────────

export function loadShootScript(outfitId: string): ShootScript | null {
    return loadStore().scripts?.[outfitId] ?? null;
}

export function saveShootScript(outfitId: string, script: ShootScript): void {
    const store = loadStore();
    store.scripts = { ...(store.scripts || {}), [outfitId]: script };
    saveStore(store);
}

// ── 设置 ───────────────────────────────────────────

export function isWardrobeAnnounceOn(): boolean {
    return loadStore().announce !== false;
}

export function setWardrobeAnnounce(on: boolean): void {
    const store = loadStore();
    store.announce = on;
    saveStore(store);
}
