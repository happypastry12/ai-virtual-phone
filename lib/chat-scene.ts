/**
 * 聊天「场景模式」：喫煙所、阳台、便利店门口、末班车站台。
 *
 * 不是新 App，只是给私聊加一个场景：换暗色界面、在提示词末尾加一段场景说明（语速、话题、能不能抽烟），
 * 再加一个倒计时。结束时（可选）让角色留下一句「今夜のひとこと」。
 *
 * 这个文件只放数据和提示词（chat-engine 会引用），调用模型的部分在 chat-scene-engine.ts。
 */
import { getZonedWallClockDate } from "./character-time";
import { kvGet, kvSet } from "./kv-db";

export type ChatSceneId = "smoking" | "veranda" | "konbini" | "lasttrain";
export type ChatScenePace = "slow" | "normal";

export type ChatSceneDef = {
    id: ChatSceneId;
    /** 收进回忆仓库时默认的图标 */
    keepsakeEmoji: string;
    name: string;
    subtitle: string;
    icon: string;
    /** 倒计时的说明，比如「一本吸い終わるまで」 */
    timerLabel: string;
    minutes: number;
    /** 结束画面的标题 */
    endTitle: string;
    /** 角色输入中时显示的动作 */
    ambient: string;
    /** 聊天里的提示：「…和…来到了喫煙所」 */
    arrive: string;
    /** 聊天里的提示：「烟抽完了」 */
    leave: string;
    /** 写给模型的场景描述，{user}/{char}/{when} 会被替换 */
    setting: string;
};

export const CHAT_SCENES: Record<ChatSceneId, ChatSceneDef> = {
    smoking: {
        id: "smoking",
        keepsakeEmoji: "🚬",
        name: "喫煙所",
        subtitle: "壁に向かって、ぼそぼそと",
        icon: "🚬",
        timerLabel: "一本吸い終わるまで",
        minutes: 5,
        endTitle: "吸い終わった",
        ambient: "煙を吐いている",
        arrive: "来到了喫煙所",
        leave: "烟抽完了",
        setting: "{when}，你和{user}在喫煙所。你面朝墙站着，一边抽烟一边说话（抽不抽烟按你的人设来，不抽烟就只是陪着站着）。旁边自动售货机的灯亮着，偶尔有风。",
    },
    veranda: {
        id: "veranda",
        keepsakeEmoji: "🌙",
        name: "ベランダ",
        subtitle: "夜風と、遠くの電車の音",
        icon: "🌙",
        timerLabel: "体が冷えるまで",
        minutes: 8,
        endTitle: "夜風が冷たくなってきた",
        ambient: "手すりにもたれている",
        arrive: "来到了阳台",
        leave: "夜风有点凉了",
        setting: "{when}，你和{user}在阳台上，靠着栏杆。风有点凉，远处有电车的声音。",
    },
    konbini: {
        id: "konbini",
        keepsakeEmoji: "🥟",
        name: "コンビニ前",
        subtitle: "肉まん半分こ",
        icon: "🏪",
        timerLabel: "肉まんが冷めるまで",
        minutes: 6,
        endTitle: "肉まん、食べ終わった",
        ambient: "肉まんをかじっている",
        arrive: "来到了便利店门口",
        leave: "肉まん吃完了",
        setting: "{when}，你和{user}站在便利店门口，分着吃一个肉まん。自动门偶尔开关，店里的光照在地上。",
    },
    lasttrain: {
        id: "lasttrain",
        keepsakeEmoji: "🎫",
        name: "終電のホーム",
        subtitle: "あと7分で最終",
        icon: "🚉",
        timerLabel: "終電まで",
        minutes: 7,
        endTitle: "終電が来た",
        ambient: "線路の向こうを見ている",
        arrive: "来到了末班车的站台",
        leave: "末班车进站了",
        setting: "{when}，你和{user}在末班车的站台上等车，离末班车进站还有几分钟，站台上几乎没有别人。",
    },
};

export const CHAT_SCENE_ORDER: ChatSceneId[] = ["smoking", "veranda", "konbini", "lasttrain"];

export const CHAT_SCENE_PACE_LABELS: Record<ChatScenePace, string> = {
    slow: "慢慢说",
    normal: "平常",
};

export type ActiveChatScene = {
    sessionId: string;
    characterId: string;
    sceneId: ChatSceneId;
    pace: ChatScenePace;
    leaveNote: boolean;
    startedAt: string;
    endsAt: string;
};

export type ChatSceneSettings = {
    /** 只在角色当地 22:00–5:00 开放 */
    nightOnly: boolean;
    /** 结束时留下「今夜のひとこと」 */
    leaveNote: boolean;
    pace: ChatScenePace;
    lastSceneId?: ChatSceneId;
};

/** 结束时留下的那句话 */
export type ChatSceneNote = {
    id: string;
    characterId: string;
    sessionId: string;
    sceneId: ChatSceneId;
    line: string;
    topics: string[];
    /** 这一晚留下的小东西（可以收进回忆仓库） */
    keepsake?: { name: string; emoji: string };
    startedAt: string;
    at: string;
};

/**
 * 结束画面的状态。存在共享数据里（不是组件状态），因为同一个会话可能同时开着两个聊天页
 * （比如迷你聊天窗），谁先收尾都一样，大家看到的是同一份。
 */
export type ChatSceneEnding = {
    sessionId: string;
    sceneId: ChatSceneId;
    characterId: string;
    characterName: string;
    userName: string;
    startedAt: string;
    endedAt: string;
    /** 记忆里那条事件的 id：先写一条没有「ひとこと」的，生成后覆盖 */
    memoryEventId: string;
    status: "loading" | "done" | "error";
    line?: string;
    topics?: string[];
    keepsake?: { name: string; emoji: string };
    /** 收进回忆仓库后的物品 id */
    yumeItemId?: string;
    at?: string;
    error?: string;
};

type ChatSceneStore = {
    active: Record<string, ActiveChatScene>;
    settings: ChatSceneSettings;
    notes: ChatSceneNote[];
    endings: Record<string, ChatSceneEnding>;
};

const CHAT_SCENE_KEY = "ai_phone_chat_scenes_v1";
export const CHAT_SCENE_UPDATED_EVENT = "chat-scene-updated";
const DEFAULT_SETTINGS: ChatSceneSettings = { nightOnly: true, leaveNote: true, pace: "slow" };
const MAX_NOTES = 200;

function loadStore(): ChatSceneStore {
    try {
        const raw = kvGet(CHAT_SCENE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return {
            active: parsed && typeof parsed.active === "object" && parsed.active ? parsed.active : {},
            settings: { ...DEFAULT_SETTINGS, ...(parsed?.settings || {}) },
            notes: Array.isArray(parsed?.notes) ? parsed.notes : [],
            endings: parsed && typeof parsed.endings === "object" && parsed.endings ? parsed.endings : {},
        };
    } catch {
        return { active: {}, settings: { ...DEFAULT_SETTINGS }, notes: [], endings: {} };
    }
}

function saveStore(store: ChatSceneStore): void {
    kvSet(CHAT_SCENE_KEY, JSON.stringify(store));
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(CHAT_SCENE_UPDATED_EVENT));
}

export function loadChatSceneSettings(): ChatSceneSettings {
    return loadStore().settings;
}

export function saveChatSceneSettings(patch: Partial<ChatSceneSettings>): ChatSceneSettings {
    const store = loadStore();
    store.settings = { ...store.settings, ...patch };
    saveStore(store);
    return store.settings;
}

/** 正在进行的场景；默认不返回已经到时间的（到时间后由聊天页收尾）。 */
export function getActiveChatScene(sessionId: string, options?: { includeExpired?: boolean }): ActiveChatScene | null {
    const scene = loadStore().active[sessionId];
    if (!scene || !CHAT_SCENES[scene.sceneId]) return null;
    if (!options?.includeExpired && new Date(scene.endsAt).getTime() <= Date.now()) return null;
    return scene;
}

export function setActiveChatScene(scene: ActiveChatScene): ActiveChatScene {
    const store = loadStore();
    store.active[scene.sessionId] = scene;
    saveStore(store);
    return scene;
}

export function clearActiveChatScene(sessionId: string): void {
    const store = loadStore();
    if (!store.active[sessionId]) return;
    delete store.active[sessionId];
    saveStore(store);
}

export function getChatSceneEnding(sessionId: string): ChatSceneEnding | null {
    const ending = loadStore().endings[sessionId];
    return ending && CHAT_SCENES[ending.sceneId] ? ending : null;
}

export function saveChatSceneEnding(ending: ChatSceneEnding): ChatSceneEnding {
    const store = loadStore();
    store.endings[ending.sessionId] = ending;
    saveStore(store);
    return ending;
}

export function updateChatSceneEnding(sessionId: string, patch: Partial<ChatSceneEnding>): ChatSceneEnding | null {
    const current = getChatSceneEnding(sessionId);
    return current ? saveChatSceneEnding({ ...current, ...patch, sessionId }) : null;
}

export function clearChatSceneEnding(sessionId: string): void {
    const store = loadStore();
    if (!store.endings[sessionId]) return;
    delete store.endings[sessionId];
    saveStore(store);
}

export function saveChatSceneNote(note: ChatSceneNote): ChatSceneNote {
    const store = loadStore();
    store.notes = [note, ...store.notes.filter(item => item.id !== note.id)].slice(0, MAX_NOTES);
    saveStore(store);
    return note;
}

export function loadChatSceneNotes(characterId?: string): ChatSceneNote[] {
    return loadStore().notes.filter(note => !characterId || note.characterId === characterId);
}

// ── 从别的地方（比如主页链接）打开选场景面板 ───────────────

export const CHAT_SCENE_PICKER_EVENT = "chat-scene-picker-request";
let pendingPicker: { sessionId: string; at: number } | null = null;

export function requestChatScenePicker(sessionId: string): void {
    pendingPicker = { sessionId, at: Date.now() };
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(CHAT_SCENE_PICKER_EVENT, { detail: { sessionId } }));
}

/** 聊天页挂载时取走请求（几秒内有效）。 */
export function consumeChatScenePickerRequest(sessionId: string): boolean {
    if (!pendingPicker || pendingPicker.sessionId !== sessionId || Date.now() - pendingPicker.at > 5000) return false;
    pendingPicker = null;
    return true;
}

// ── 时间 ─────────────────────────────────────────────

export function sceneLocalDate(timeZone?: string | null, at: Date = new Date()): Date {
    return getZonedWallClockDate(at, timeZone);
}

export function formatClock(date: Date): string {
    return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** 按角色当地的钟点说「深夜 / 清晨 / 白天 / 晚上」 */
export function sceneTimeWord(hour: number): string {
    if (hour >= 22 || hour < 5) return "深夜";
    if (hour < 10) return "清晨";
    if (hour < 17) return "白天";
    return "晚上";
}

export function isSceneNightHour(hour: number): boolean {
    return hour >= 22 || hour < 5;
}

/** 场景现在开不开：只开深夜时看角色当地钟点。 */
export function getSceneOpenStatus(timeZone: string | null | undefined, nightOnly: boolean, at: Date = new Date()): { open: boolean; localClock: string } {
    const local = sceneLocalDate(timeZone, at);
    return { open: !nightOnly || isSceneNightHour(local.getHours()), localClock: formatClock(local) };
}

// ── 提示词 ───────────────────────────────────────────

/** 场景进行中时加在提示词末尾的一段说明；没有场景时返回空字符串。 */
export function buildChatScenePrompt(
    sessionId: string,
    names: { characterName: string; userName: string; timeZone?: string | null },
    now: Date = new Date(),
): string {
    const scene = getActiveChatScene(sessionId);
    if (!scene) return "";
    const def = CHAT_SCENES[scene.sceneId];
    const hour = sceneLocalDate(names.timeZone, now).getHours();
    const remaining = Math.max(1, Math.ceil((new Date(scene.endsAt).getTime() - now.getTime()) / 60_000));
    const fill = (text: string) => text
        .replace(/\{user\}/g, names.userName)
        .replace(/\{char\}/g, names.characterName)
        .replace(/\{when\}/g, sceneTimeWord(hour));
    return [
        `【场景：${def.name}】`,
        fill(def.setting),
        `${names.userName}就在你旁边，你们是当面在说话，每条消息就是说出口的一句话。`,
        scene.pace === "slow"
            ? "- 说话很慢：短句，多停顿（……），一次只说一两句。可以沉默，也可以只回一个「……ん」。"
            : "- 按平时的节奏说话。",
        "- 话题偏向回顾和真心话：最近的事、这一年、平时不好意思说出口的话。不用硬找话题。",
        "- 可以用括号写一点动作或周围的样子，比如（煙を吐く）。",
        "- 这种时候不发表情包、红包、转账、照片之类的东西。",
        `- 在这里大约还能待 ${remaining} 分钟。`,
    ].join("\n");
}
