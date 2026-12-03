/**
 * 衣装柜的数据：每个角色解锁的衣装（立绘由用户自己上传）。
 * 生日事件通关时会解锁新衣装；衣装柜 App 本身在之后的功能里。
 */
import { kvGet, kvSet } from "../kv-db";

export type WardrobeOutfit = {
    id: string;
    characterId: string;
    name: string;
    description: string;
    /** 用户上传的立绘（data URL 或资源地址） */
    image?: string;
    /** 从哪来的：生日事件、手动添加…… */
    source: string;
    unlockedAt: string;
    /** 正在穿 */
    wearing?: boolean;
    /** 可切换的部件（比如 帽子 / 袖 / 发型） */
    parts?: { id: string; label: string; on: boolean }[];
};

type WardrobeStore = { outfits: Record<string, WardrobeOutfit[]> };

const WARDROBE_KEY = "ai_phone_wardrobe_v1";
export const WARDROBE_UPDATED_EVENT = "wardrobe-updated";

function loadStore(): WardrobeStore {
    try {
        const raw = kvGet(WARDROBE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return { outfits: parsed?.outfits && typeof parsed.outfits === "object" ? parsed.outfits : {} };
    } catch {
        return { outfits: {} };
    }
}

function saveStore(store: WardrobeStore): void {
    kvSet(WARDROBE_KEY, JSON.stringify(store));
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(WARDROBE_UPDATED_EVENT));
}

export function loadOutfits(characterId: string): WardrobeOutfit[] {
    return loadStore().outfits[characterId] ?? [];
}

export function loadAllOutfits(): Record<string, WardrobeOutfit[]> {
    return loadStore().outfits;
}

export function saveOutfit(outfit: WardrobeOutfit): WardrobeOutfit {
    const store = loadStore();
    const list = store.outfits[outfit.characterId] ?? [];
    const index = list.findIndex(item => item.id === outfit.id);
    store.outfits[outfit.characterId] = index >= 0 ? list.map(item => (item.id === outfit.id ? outfit : item)) : [...list, outfit];
    saveStore(store);
    return outfit;
}

export function deleteOutfit(characterId: string, outfitId: string): void {
    const store = loadStore();
    store.outfits[characterId] = (store.outfits[characterId] ?? []).filter(item => item.id !== outfitId);
    saveStore(store);
}

/** 解锁一套衣装（同名的只解锁一次）。 */
export function unlockOutfit(input: { characterId: string; name: string; description: string; source: string; parts?: string[] }): WardrobeOutfit {
    const existing = loadOutfits(input.characterId).find(item => item.name === input.name);
    if (existing) return existing;
    return saveOutfit({
        id: `outfit_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        characterId: input.characterId,
        name: input.name,
        description: input.description,
        source: input.source,
        unlockedAt: new Date().toISOString(),
        parts: input.parts?.map((label, index) => ({ id: `part_${index}`, label, on: true })),
    });
}
