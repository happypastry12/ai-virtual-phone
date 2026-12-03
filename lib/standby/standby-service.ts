/**
 * 配信待機所的「约再战」：用户赢了以后，输掉的那个版本过一阵（角色当地白天）来 LINE 发卡片，
 * 角色本人再接一句。
 */
import { bgSetInterval } from "../bg-timer";
import { getZonedWallClockDate } from "../character-time";
import { findCharacter, resolveTaskUserName } from "../character-task";
import { postFanCard } from "../fan-card";
import { loadStandbyRecords, loadStandbySettings, updateStandbyRecord } from "./standby-storage";

const CHECK_INTERVAL_MS = 5 * 60 * 1000;

let stopTimer: (() => void) | null = null;
let running = false;

/** 角色当地 10 点到 23 点之间才来约 */
function isAwake(characterId: string): boolean {
    const hour = getZonedWallClockDate(new Date(), findCharacter(characterId)?.timeZone).getHours();
    return hour >= 10 && hour < 23;
}

export async function checkStandbyRematches(): Promise<void> {
    if (running || !loadStandbySettings().rematch) return;
    const now = Date.now();
    const due = loadStandbyRecords().find(record => record.rematch
        && new Date(record.rematch.dueAt).getTime() <= now
        && isAwake(record.characterId));
    if (!due?.rematch) return;
    running = true;
    try {
        const variant = due.variants.find(item => item.id === due.rematch?.variantId) ?? due.variants[0];
        updateStandbyRecord(due.characterId, record => ({ ...record, rematch: null }));
        if (!variant) return;
        const userName = resolveTaskUserName(due.characterId);
        const line = variant.rematch || "もう一回勝負しろ";
        await postFanCard({
            characterId: due.characterId,
            feature: "standby",
            title: "リベンジマッチ",
            body: `${variant.name}：${line}`,
            footer: "去配信待機所应战",
            appId: "standby",
            launch: { characterId: due.characterId },
            historyText: `[配信待機所] 之前在抢频道权小游戏里输给${userName}的「${variant.name}」（另一个版本的你）还不服气，借你的 LINE 约${userName}再战一局：「${line}」`,
            followUp: true,
        });
    } catch (error) {
        console.warn("[standby] rematch failed", error);
    } finally {
        running = false;
    }
}

export function startStandbyService(): void {
    if (stopTimer || typeof window === "undefined") return;
    stopTimer = bgSetInterval(() => { void checkStandbyRematches(); }, CHECK_INTERVAL_MS);
    window.setTimeout(() => { void checkStandbyRematches(); }, 45_000);
}

export function stopStandbyService(): void {
    stopTimer?.();
    stopTimer = null;
}
