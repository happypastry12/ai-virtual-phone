/**
 * 生日事件的后台：生日前一天写好脚本，生日当天（角色当地 9 点后）开始事件。每轮最多调用一次模型。
 */
import { bgSetInterval } from "../bg-timer";
import { findCharacter } from "../character-task";
import { characterLocalNow, daysUntilBirthday, prepareBirthdayScript, startBirthdayEvent } from "./birthday-engine";
import { loadActiveBirthdayEvent, loadBirthdayEvents, loadBirthdays, loadPreparedScript } from "./birthday-storage";

const CHECK_INTERVAL_MS = 10 * 60 * 1000;

let stopTimer: (() => void) | null = null;
let running = false;

export async function checkBirthdays(): Promise<void> {
    if (running) return;
    running = true;
    try {
        for (const characterId of Object.keys(loadBirthdays())) {
            if (!findCharacter(characterId)) continue;
            const days = daysUntilBirthday(characterId);
            if (days === null || days > 1) continue;
            const local = characterLocalNow(characterId);
            if (days === 1) {
                const year = new Date(local.getFullYear(), local.getMonth(), local.getDate() + 1).getFullYear();
                if (!loadPreparedScript(characterId, year)) {
                    await prepareBirthdayScript(characterId, year);
                    return;
                }
                continue;
            }
            const year = local.getFullYear();
            const doneThisYear = loadBirthdayEvents(characterId).some(event => event.year === year && !event.rehearsal);
            if (!doneThisYear && !loadActiveBirthdayEvent(characterId) && local.getHours() >= 9) {
                await startBirthdayEvent(characterId);
                return;
            }
        }
    } catch (error) {
        console.warn("[birthday] check failed", error);
    } finally {
        running = false;
    }
}

export function startBirthdayService(): void {
    if (stopTimer || typeof window === "undefined") return;
    stopTimer = bgSetInterval(() => { void checkBirthdays(); }, CHECK_INTERVAL_MS);
    window.setTimeout(() => { void checkBirthdays(); }, 40_000);
}

export function stopBirthdayService(): void {
    stopTimer?.();
    stopTimer = null;
}
