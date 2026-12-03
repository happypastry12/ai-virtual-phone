/**
 * 主页定时更新：按每个主页的频率（每天 / 每周）挑白天的时候更新，
 * 「有大事时」由其他功能调用 requestHomepageEventUpdate 触发。
 */
import { bgSetInterval } from "../bg-timer";
import { getZonedWallClockDate } from "../character-time";
import { findCharacter } from "../character-task";
import { loadHomepage, loadHomepages, type CharacterHomepage } from "./homepage-storage";
import { updateHomepageContent } from "./homepage-engine";

const CHECK_INTERVAL_MS = 10 * 60 * 1000;
const DUE_MS: Partial<Record<CharacterHomepage["frequency"], number>> = {
    daily: 20 * 3_600_000,
    weekly: 6.5 * 24 * 3_600_000,
};

let stopTimer: (() => void) | null = null;
let running = false;

/** 角色当地时间 9 点到 23 点之间才自动更新 */
function isAwake(characterId: string): boolean {
    const character = findCharacter(characterId);
    const hour = getZonedWallClockDate(new Date(), character?.timeZone).getHours();
    return hour >= 9 && hour < 23;
}

async function checkDueHomepages(): Promise<void> {
    if (running) return;
    const now = Date.now();
    const due = loadHomepages().find(page => {
        const interval = DUE_MS[page.frequency];
        if (!interval) return false;
        return now - new Date(page.updatedAt).getTime() >= interval && isAwake(page.characterId);
    });
    if (!due) return;
    running = true;
    try {
        await updateHomepageContent(due.characterId, { auto: true });
    } catch (error) {
        console.warn("[homepage] scheduled update failed", error);
    } finally {
        running = false;
    }
}

export function startHomepageService(): void {
    if (stopTimer || typeof window === "undefined") return;
    stopTimer = bgSetInterval(() => { void checkDueHomepages(); }, CHECK_INTERVAL_MS);
    window.setTimeout(() => { void checkDueHomepages(); }, 30_000);
}

export function stopHomepageService(): void {
    stopTimer?.();
    stopTimer = null;
}

/**
 * 其他功能遇到「大事」（生日、新衣装……）时调用：主页频率不是「只在我点更新时」就更新一次。
 */
export async function requestHomepageEventUpdate(characterId: string, reason: string): Promise<void> {
    const page = loadHomepage(characterId);
    if (!page || page.frequency === "manual" || running) return;
    running = true;
    try {
        await updateHomepageContent(characterId, { auto: true, reason });
    } catch (error) {
        console.warn("[homepage] event update failed", error);
    } finally {
        running = false;
    }
}
