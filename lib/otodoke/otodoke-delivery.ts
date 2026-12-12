/**
 * 「おとどけ」的配送：按收件人（角色）当地时间排送达时间和物流节点。
 * 时间线在下单时一次排好，到点自动推进；送达时刻一到，到货处理（道谢、评价……）才开始。
 */
import { normalizeTimeZone, getSystemTimeZone } from "../character-time";
import {
    OTODOKE_STAGE_LABELS,
    OTODOKE_TIME_SLOTS,
    type OtodokeAddress,
    type OtodokeDeliveryOption,
    type OtodokeTrackingEvent,
} from "./otodoke-types";

const MINUTE = 60_000;
const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

type ZonedParts = { year: number; month: number; day: number; hour: number; minute: number; weekday: number };

function zonedParts(ms: number, timeZone: string): ZonedParts {
    const formatter = new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
        weekday: "short",
        hourCycle: "h23",
    });
    const parts: Record<string, string> = {};
    for (const part of formatter.formatToParts(new Date(ms))) parts[part.type] = part.value;
    const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday);
    return {
        year: Number(parts.year),
        month: Number(parts.month),
        day: Number(parts.day),
        hour: Number(parts.hour) % 24,
        minute: Number(parts.minute),
        weekday: weekday < 0 ? 0 : weekday,
    };
}

/** 某个时区的当地年月日时分 → UTC 毫秒（夏令时边界再校正一次）。 */
function zonedToUtc(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): number {
    const guess = Date.UTC(year, month - 1, day, hour, minute);
    const offsetAt = (ms: number) => {
        const p = zonedParts(ms, timeZone);
        return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(ms / MINUTE) * MINUTE;
    };
    const first = guess - offsetAt(guess);
    return guess - offsetAt(first);
}

/** 当地日期往后挪 n 天（按当地日历，不受时差影响）。 */
function shiftLocalDay(parts: ZonedParts, days: number): { year: number; month: number; day: number } {
    const base = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
    return { year: base.getUTCFullYear(), month: base.getUTCMonth() + 1, day: base.getUTCDate() };
}

function randomBetween(min: number, max: number): number {
    return min + Math.random() * Math.max(0, max - min);
}

export function resolveDeliveryTimeZone(timeZone?: string | null): string {
    return normalizeTimeZone(timeZone) || getSystemTimeZone();
}

export function formatLocalDate(ms: number, timeZone: string): string {
    const p = zonedParts(ms, timeZone);
    return `${p.month}月${p.day}日(${WEEKDAYS[p.weekday]})`;
}

export function formatLocalDateTime(ms: number, timeZone: string): string {
    const p = zonedParts(ms, timeZone);
    return `${p.month}/${p.day}(${WEEKDAYS[p.weekday]}) ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

export function formatLocalMonthDay(ms: number, timeZone: string): string {
    const p = zonedParts(ms, timeZone);
    return `${p.month}/${p.day}`;
}

export function formatLocalClock(ms: number, timeZone: string): string {
    const p = zonedParts(ms, timeZone);
    return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

/** 收件人那边和这台手机不在一个时区时，给时间加个「現地時間」的提示。 */
export function isForeignTimeZone(timeZone: string, nowMs = Date.now()): boolean {
    const here = zonedParts(nowMs, getSystemTimeZone());
    const there = zonedParts(nowMs, timeZone);
    return here.hour !== there.hour || here.day !== there.day || here.minute !== there.minute;
}

export type ScheduleDay = { offset: number; label: string };

/** 日時指定可选的日子：明天起 7 天。 */
export function listScheduleDays(timeZone: string, nowMs = Date.now()): ScheduleDay[] {
    const today = zonedParts(nowMs, timeZone);
    return Array.from({ length: 7 }, (_, index) => {
        const offset = index + 1;
        const date = shiftLocalDay(today, offset);
        const ms = zonedToUtc(date.year, date.month, date.day, 12, 0, timeZone);
        return { offset, label: formatLocalDate(ms, timeZone) };
    });
}

/** 商品页上的「最短 本日 17時までにお届け」（按收件人当地时间）。 */
export function describeFastestDelivery(timeZone: string, nowMs = Date.now()): string {
    const now = zonedParts(nowMs, timeZone);
    if (now.hour >= 8 && now.hour < 19) return `最短 本日 ${Math.min(now.hour + 3, 21)}時までにお届け`;
    return now.hour < 8 ? "最短 本日 午前中にお届け" : "最短 明日 午前中にお届け";
}

export type DeliveryPlan = {
    eta: number;
    promisedLabel: string;
};

/** 按配送方式和收件人当地时间排送达时刻。 */
export function planDelivery(
    option: OtodokeDeliveryOption,
    timeZone: string,
    schedule?: { dayOffset: number; slotId: string },
    nowMs = Date.now(),
): DeliveryPlan {
    const now = zonedParts(nowMs, timeZone);
    const at = (dayOffset: number, hour: number, minute = 0) => {
        const date = shiftLocalDay(now, dayOffset);
        return zonedToUtc(date.year, date.month, date.day, hour, minute, timeZone);
    };

    if (option === "express") {
        // お急ぎ便：当地 8〜19 点下单当天送到（1〜2.5 小时，最晚 21 点）；太晚或太早就排到最近的上午
        if (now.hour >= 8 && now.hour < 19) {
            const latest = at(0, 21);
            const eta = Math.min(nowMs + randomBetween(60, 150) * MINUTE, latest - 10 * MINUTE);
            const hour = zonedParts(eta, timeZone).hour;
            return { eta, promisedLabel: `本日 ${formatLocalDate(eta, timeZone)} ${hour}〜${hour + 2}時` };
        }
        const dayOffset = now.hour < 8 ? 0 : 1;
        const eta = at(dayOffset, 9) + randomBetween(5, 110) * MINUTE;
        return { eta, promisedLabel: `${dayOffset === 0 ? "本日" : "明日"} ${formatLocalDate(eta, timeZone)} 9〜11時` };
    }

    if (option === "scheduled" && schedule) {
        const slot = OTODOKE_TIME_SLOTS.find(item => item.id === schedule.slotId) ?? OTODOKE_TIME_SLOTS[0];
        const dayOffset = Math.min(Math.max(1, Math.round(schedule.dayOffset)), 7);
        const start = at(dayOffset, slot.start) + 10 * MINUTE;
        const end = at(dayOffset, slot.end) - 15 * MINUTE;
        const eta = randomBetween(start, end);
        return { eta, promisedLabel: `${formatLocalDate(eta, timeZone)} ${slot.label}` };
    }

    // 明日お届け：第二天上午
    const eta = at(1, 9) + randomBetween(0, 170) * MINUTE;
    return { eta, promisedLabel: `明日 ${formatLocalDate(eta, timeZone)} 午前中` };
}

const HANDOFFS = ["玄関前に置き配しました", "ご本人様に手渡しでお届けしました", "宅配ボックスにお届けしました"];

export function pickHandoff(): string {
    return HANDOFFS[Math.floor(Math.random() * HANDOFFS.length)];
}

/** 下单时排好整条物流时间线（到点自动推进）。 */
export function buildTracking(nowMs: number, etaMs: number, address: OtodokeAddress, handoff: string): OtodokeTrackingEvent[] {
    const span = Math.max(etaMs - nowMs, 20 * MINUTE);
    const preparing = nowMs + Math.min(3 * MINUTE, span * 0.05);
    const shipped = nowMs + Math.max(6 * MINUTE, span * 0.3);
    const outForDelivery = etaMs - Math.min(80 * MINUTE, span * 0.25);
    const city = address.city || address.region || "お届け先";
    return [
        { stage: "ordered", at: new Date(nowMs).toISOString(), label: "ご注文を承りました" },
        { stage: "preparing", at: new Date(preparing).toISOString(), label: "商品を梱包しています" },
        { stage: "shipped", at: new Date(Math.min(shipped, outForDelivery - MINUTE)).toISOString(), label: OTODOKE_STAGE_LABELS.shipped, place: "おとどけ物流センター" },
        { stage: "out_for_delivery", at: new Date(outForDelivery).toISOString(), label: "お届け先の近くの配送拠点を出発しました", place: `${city} 配送ステーション` },
        { stage: "delivered", at: new Date(etaMs).toISOString(), label: handoff },
    ];
}
