/**
 * 夢の跡的物品图标：从一套 emoji 里挑（模型只能从这里选），显示时用 pixel-emoji 画成像素风。
 */

export const YUME_EMOJI: string[] = [
    // 吃的喝的
    "🍜", "🍙", "🍱", "🍰", "🎂", "🍺", "🍵", "☕", "🥤", "🍫", "🍬", "🍡", "🥟", "🍕", "🍔", "🍟", "🍳", "🍓", "🍑", "🍎", "🍋", "🍦",
    // 穿戴
    "☂️", "🌂", "🎩", "🧢", "👟", "🧣", "🧤", "👓", "🕶️", "👕", "🎒",
    // 玩的
    "🎮", "🕹️", "🎲", "🃏", "🏆", "🥇", "🎯", "🎳", "⚽", "🏀", "🧩",
    // 纸、声音、影像
    "✉️", "💌", "📝", "📖", "📓", "📷", "📼", "💿", "📻", "🎧", "🎤", "🎸", "🎹", "🥁", "🎵",
    // 小东西
    "📱", "💻", "⌚", "⏰", "🔑", "🗝️", "🔦", "🕯️", "💡", "🧸", "🎁", "🎀", "🎈", "🎉", "🎆", "🧨", "✂️", "🖊️",
    // 自然
    "🌵", "🌸", "🌻", "🌹", "🍀", "🌙", "⭐", "☀️", "⛄", "🌈", "🔥", "💧", "❄️", "🐚",
    // 出门
    "🚬", "🎫", "🎟️", "🚃", "🗺️", "🧭", "⛺", "🏖️", "🪁",
    // 动物
    "🐱", "🐶", "🐟", "🦋", "🐦",
    // 特别的
    "💍", "👑", "💎", "🩹", "💊", "🧪", "🪞", "🛋️",
];

const YUME_EMOJI_SET = new Set(YUME_EMOJI.map(item => item.replace(/️/g, "")));

export type YumeCategory = "moment" | "gift" | "promise" | "secret" | "embarrassing";

export const YUME_CATEGORIES: YumeCategory[] = ["moment", "gift", "promise", "secret", "embarrassing"];

export const YUME_CATEGORY_LABELS: Record<YumeCategory, string> = {
    moment: "名场面",
    gift: "礼物",
    promise: "约定",
    secret: "秘密",
    embarrassing: "黑历史",
};

const FALLBACK_EMOJI: Record<YumeCategory, string> = {
    moment: "⭐",
    gift: "🎁",
    promise: "📝",
    secret: "🗝️",
    embarrassing: "📼",
};

export function normalizeYumeCategory(value: unknown): YumeCategory {
    return YUME_CATEGORIES.includes(value as YumeCategory) ? value as YumeCategory : "moment";
}

/** 模型给的 emoji 不在列表里时，按类别给一个默认的。 */
export function normalizeYumeEmoji(value: unknown, category: YumeCategory): string {
    if (typeof value === "string") {
        const trimmed = value.trim();
        const bare = trimmed.replace(/️/g, "");
        if (YUME_EMOJI_SET.has(bare)) return YUME_EMOJI.find(item => item.replace(/️/g, "") === bare) ?? trimmed;
    }
    return FALLBACK_EMOJI[category];
}
