/**
 * PC拝見：角色电脑的样子（壁纸、天气、便签、桌面文件、浏览记录）和偷看记录。
 * 第一次偷看时整套生成，之后每次只在旧内容上小改。
 */
import { kvGet, kvSet } from "../kv-db";

export type PcFileKind = "folder" | "text" | "image" | "video" | "zip" | "doc" | "browser" | "trash";
export const PC_FILE_KINDS: PcFileKind[] = ["folder", "text", "image", "video", "zip", "doc", "browser", "trash"];

export type PcFile = {
    id: string;
    name: string;
    kind: PcFileKind;
    /** 记事本、文档的正文 */
    content?: string;
    /** 图片、视频：画面是什么 */
    caption?: string;
    /** 角色故意放的陷阱：一打开就被发现 */
    trap?: boolean;
    /** 打不开（只看得到文件名） */
    locked?: boolean;
    /** 文件夹里的东西（只有一层） */
    children?: PcFile[];
    /** 后来新出现的文件 */
    addedAt?: string;
};

export type PcWallpaperStyle = "sunset" | "night" | "ocean" | "forest" | "city" | "pastel" | "space" | "plain";
export const PC_WALLPAPER_STYLES: PcWallpaperStyle[] = ["sunset", "night", "ocean", "forest", "city", "pastel", "space", "plain"];

export type PcBrowserEntry = { id: string; title: string; url: string };

export type PcSnapshot = {
    characterId: string;
    wallpaper: { style: PcWallpaperStyle; accent: string; title: string };
    weather: { temp: string; text: string };
    sticky: { title: string; lines: string[] };
    desktop: PcFile[];
    browser: PcBrowserEntry[];
    createdAt: string;
    updatedAt: string;
};

export type PcPeekLog = {
    peeks: number;
    caught: number;
    lastPeekAt?: string;
};

type PcPeekStore = {
    snapshots: Record<string, PcSnapshot>;
    logs: Record<string, PcPeekLog>;
};

const PCPEEK_KEY = "ai_phone_pcpeek_v1";

function loadStore(): PcPeekStore {
    try {
        const raw = kvGet(PCPEEK_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return {
            snapshots: parsed && typeof parsed.snapshots === "object" && parsed.snapshots ? parsed.snapshots : {},
            logs: parsed && typeof parsed.logs === "object" && parsed.logs ? parsed.logs : {},
        };
    } catch {
        return { snapshots: {}, logs: {} };
    }
}

function saveStore(store: PcPeekStore): void {
    kvSet(PCPEEK_KEY, JSON.stringify(store));
}

export function loadPcSnapshot(characterId: string): PcSnapshot | null {
    return loadStore().snapshots[characterId] ?? null;
}

export function savePcSnapshot(snapshot: PcSnapshot): PcSnapshot {
    const store = loadStore();
    store.snapshots[snapshot.characterId] = snapshot;
    saveStore(store);
    return snapshot;
}

export function deletePcSnapshot(characterId: string): void {
    const store = loadStore();
    delete store.snapshots[characterId];
    saveStore(store);
}

export function loadPcPeekLog(characterId: string): PcPeekLog {
    return loadStore().logs[characterId] ?? { peeks: 0, caught: 0 };
}

export function recordPcPeek(characterId: string, caught: boolean): PcPeekLog {
    const store = loadStore();
    const current = store.logs[characterId] ?? { peeks: 0, caught: 0 };
    const next = { peeks: current.peeks + 1, caught: current.caught + (caught ? 1 : 0), lastPeekAt: new Date().toISOString() };
    store.logs[characterId] = next;
    saveStore(store);
    return next;
}

export function makePcId(prefix = "pc"): string {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/** 「桌面 9 项 · 记事本 3 篇 · 浏览记录 12 条」 */
export function countPcSnapshot(snapshot: PcSnapshot): { desktop: number; notes: number; history: number } {
    const all = snapshot.desktop.flatMap(file => [file, ...(file.children ?? [])]);
    return {
        desktop: snapshot.desktop.length,
        notes: all.filter(file => file.kind === "text" || file.kind === "doc").length,
        history: snapshot.browser.length,
    };
}
