const WEEKDAY_NAMES = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];

function padTwo(n: number): string {
    return n < 10 ? `0${n}` : `${n}`;
}

export function formatChatUiTime(dateStr: string): string {
    const date = new Date(dateStr);
    if (Number.isNaN(date.getTime())) return "";

    const now = new Date();
    const hhmm = `${padTwo(date.getHours())}:${padTwo(date.getMinutes())}`;

    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yesterdayStart = new Date(todayStart.getTime() - 86400000);

    if (date.getTime() >= todayStart.getTime()) {
        return hhmm;
    }
    if (date.getTime() >= yesterdayStart.getTime()) {
        return `昨天 ${hhmm}`;
    }

    const sevenDaysAgo = new Date(todayStart.getTime() - 6 * 86400000);
    if (date.getTime() >= sevenDaysAgo.getTime()) {
        return `${WEEKDAY_NAMES[date.getDay()]} ${hhmm}`;
    }

    if (date.getFullYear() === now.getFullYear()) {
        return `${date.getMonth() + 1}月${date.getDate()}日 ${hhmm}`;
    }

    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${hhmm}`;
}

const JA_WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

/**
 * 日本 LINE 风格的时间显示（只给聊天界面用，提示词等其他地方仍用 formatChatUiTime）。
 * list：列表右侧 → 9:41 / 昨日 / 水曜日 / 11/26 / 2025/11/26
 * room：聊天室时间条 → 9:41 / 昨日 9:41 / 11/26(水) 9:41 / 2025/11/26(水) 9:41
 */
export function formatLineTime(dateStr: string, place: "list" | "room" = "room"): string {
    const date = new Date(dateStr);
    if (Number.isNaN(date.getTime())) return "";

    const now = new Date();
    const hm = `${date.getHours()}:${padTwo(date.getMinutes())}`;
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const dayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const daysAgo = Math.round((todayStart.getTime() - dayStart.getTime()) / 86400000);
    const md = `${date.getMonth() + 1}/${date.getDate()}`;
    const ymd = date.getFullYear() === now.getFullYear() ? md : `${date.getFullYear()}/${md}`;
    const weekday = JA_WEEKDAYS[date.getDay()];

    if (daysAgo <= 0) return hm;
    if (daysAgo === 1) return place === "list" ? "昨日" : `昨日 ${hm}`;
    if (place === "list") return daysAgo < 7 ? `${weekday}曜日` : ymd;
    return `${ymd}(${weekday}) ${hm}`;
}
