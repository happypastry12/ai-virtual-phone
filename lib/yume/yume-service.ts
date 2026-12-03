/**
 * 夢の跡的后台：每个角色每天最多自动收一件（有新聊天时才调用模型），纪念格子达成后做一件特别的东西。
 * 每轮最多调用一次模型。
 */
import { bgSetInterval } from "../bg-timer";
import { getZonedWallClockDate } from "../character-time";
import { findCharacter } from "../character-task";
import { loadChatMessages, loadChatSessions } from "../chat-storage";
import { autoCollectYume, getYumeMilestones, openYumeMilestone } from "./yume-engine";
import { isYumeAutoCollectOn, loadYumeRoom } from "./yume-storage";

const CHECK_INTERVAL_MS = 15 * 60 * 1000;
const AUTO_GAP_MS = 20 * 3_600_000;
const MIN_NEW_MESSAGES = 6;

let stopTimer: (() => void) | null = null;
let running = false;

function hasEnoughNewMessages(sessionId: string, sinceIso?: string): boolean {
    const since = sinceIso ? new Date(sinceIso).getTime() : Date.now() - 36 * 3_600_000;
    let count = 0;
    for (const message of loadChatMessages(sessionId)) {
        if ((message.role === "user" || message.role === "assistant") && new Date(message.createdAt).getTime() > since) {
            count += 1;
            if (count >= MIN_NEW_MESSAGES) return true;
        }
    }
    return false;
}

export async function checkYume(): Promise<void> {
    if (running) return;
    running = true;
    try {
        const characterIds = Array.from(new Set(loadChatSessions().filter(session => !session.isGroup).map(session => session.contactId)));
        for (const characterId of characterIds) {
            const character = findCharacter(characterId);
            if (!character || !isYumeAutoCollectOn(characterId)) continue;
            if (getYumeMilestones(characterId).some(item => item.unlocked && !item.done)) {
                await openYumeMilestone(characterId);
                return;
            }
            const hour = getZonedWallClockDate(new Date(), character.timeZone).getHours();
            if (hour < 9) continue;
            const room = loadYumeRoom(characterId);
            if (room?.lastAutoAt && Date.now() - new Date(room.lastAutoAt).getTime() < AUTO_GAP_MS) continue;
            const session = loadChatSessions().find(item => !item.isGroup && item.contactId === characterId);
            if (!session || !hasEnoughNewMessages(session.id, room?.lastAutoAt)) continue;
            await autoCollectYume(characterId);
            return;
        }
    } catch (error) {
        console.warn("[yume] check failed", error);
    } finally {
        running = false;
    }
}

export function startYumeService(): void {
    if (stopTimer || typeof window === "undefined") return;
    stopTimer = bgSetInterval(() => { void checkYume(); }, CHECK_INTERVAL_MS);
    window.setTimeout(() => { void checkYume(); }, 60_000);
}

export function stopYumeService(): void {
    stopTimer?.();
    stopTimer = null;
}
