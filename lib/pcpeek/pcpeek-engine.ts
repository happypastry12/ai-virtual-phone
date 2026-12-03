/**
 * PC拝見：生成 / 小改角色的电脑，算「被发现的概率」，被发现时让角色马上在 LINE 上找用户。
 */
import { asColor, asText, findCharacter, parseJsonObject, resolveTaskUserName, runCharacterTask } from "../character-task";
import { getZonedWallClockDate } from "../character-time";
import { loadChatSessions, pushChatMessage } from "../chat-storage";
import { findDirectSession } from "../fan-card";
import { recordFanEvent } from "../fan-events";
import { requestBackgroundChatReply } from "../follow-up-service";
import {
    PC_FILE_KINDS,
    PC_WALLPAPER_STYLES,
    loadPcSnapshot,
    makePcId,
    savePcSnapshot,
    type PcBrowserEntry,
    type PcFile,
    type PcFileKind,
    type PcSnapshot,
    type PcWallpaperStyle,
} from "./pcpeek-storage";

const TAGS = ["pcpeek"];
const LABEL = "PC拝見";
const MAX_DESKTOP = 10;
/** 距离上次超过这么久，再偷看时电脑会有一点变化 */
export const PC_REFRESH_MS = 6 * 3_600_000;

// ── 解析 ───────────────────────────────────────────

function normalizeFile(value: unknown, depth = 0): PcFile | null {
    if (!value || typeof value !== "object") return null;
    const item = value as Record<string, unknown>;
    const name = asText(item.name, 30);
    if (!name) return null;
    const kind: PcFileKind = PC_FILE_KINDS.includes(item.kind as PcFileKind) ? item.kind as PcFileKind : "text";
    const children = kind === "folder" && depth === 0 && Array.isArray(item.children)
        ? item.children.map(child => normalizeFile(child, 1)).filter((child): child is PcFile => Boolean(child && child.kind !== "folder")).slice(0, 8)
        : undefined;
    return {
        id: makePcId("file"),
        name,
        kind,
        content: asText(item.content, 400) || undefined,
        caption: asText(item.caption, 80) || undefined,
        trap: item.trap === true || undefined,
        locked: item.locked === true || undefined,
        children,
    };
}

function normalizeBrowser(value: unknown): PcBrowserEntry[] {
    if (!Array.isArray(value)) return [];
    return value.map(entry => {
        if (!entry || typeof entry !== "object") return null;
        const item = entry as Record<string, unknown>;
        const title = asText(item.title, 60);
        if (!title) return null;
        return { id: makePcId("web"), title, url: asText(item.url, 80) || "" };
    }).filter((entry): entry is PcBrowserEntry => Boolean(entry));
}

function normalizeSticky(value: unknown): PcSnapshot["sticky"] | null {
    if (!value || typeof value !== "object") return null;
    const item = value as Record<string, unknown>;
    const lines = (Array.isArray(item.lines) ? item.lines : []).map(line => asText(line, 30)).filter(Boolean).slice(0, 6);
    if (!lines.length) return null;
    return { title: asText(item.title, 16) || "TODO", lines };
}

function normalizeWeather(value: unknown): PcSnapshot["weather"] | null {
    if (!value || typeof value !== "object") return null;
    const item = value as Record<string, unknown>;
    const temp = asText(item.temp, 14);
    return temp ? { temp, text: asText(item.text, 8) || "" } : null;
}

/** 确保有浏览器和回收站、陷阱最多一个，桌面最多 10 个。 */
function finishDesktop(files: PcFile[]): PcFile[] {
    let traps = 0;
    const cleaned = files.map(file => {
        const children = file.children?.map(child => {
            if (!child.trap) return child;
            traps += 1;
            return traps > 1 ? { ...child, trap: undefined } : child;
        });
        if (file.trap) {
            traps += 1;
            if (traps > 1) return { ...file, trap: undefined, children };
        }
        return { ...file, children };
    });
    const special = (kind: PcFileKind, name: string) => cleaned.find(file => file.kind === kind) ?? { id: makePcId("file"), name, kind };
    const browser = special("browser", "ブラウザ");
    const trash = special("trash", "ごみ箱");
    const rest = cleaned.filter(file => file.kind !== "browser" && file.kind !== "trash").slice(0, MAX_DESKTOP - 2);
    return [...rest.slice(0, 3), browser, ...rest.slice(3), trash];
}

const SCHEMA_LINES = [
    "{",
    '  "wallpaper": {"style": "sunset / night / ocean / forest / city / pastel / space / plain 选一个", "accent": "#rrggbb", "title": "壁纸是什么（10 字以内）"},',
    '  "weather": {"temp": "任务栏天气的温度，可以玩梗", "text": "天气（4 字以内）"},',
    '  "sticky": {"title": "便签标题", "lines": ["便签上的 3~5 行"]},',
    '  "desktop": [',
    '    {"name": "文件或文件夹名", "kind": "folder / text / image / video / zip / doc / browser / trash",',
    '     "content": "text、doc 的正文（100 字以内）", "caption": "image、video 的画面是什么（30 字以内）",',
    '     "trap": false, "locked": false,',
    '     "children": [同样的结构，只有文件夹才有，2~5 个，不再嵌套文件夹]}',
    "  ],",
    '  "browser": [{"title": "网页标题", "url": "网址"}]',
    "}",
];

// ── 生成 / 小改 ────────────────────────────────────

async function generateFullSnapshot(characterId: string): Promise<PcSnapshot> {
    const userName = resolveTaskUserName(characterId);
    const instruction = [
        "【任务：PC拝見·生成你的电脑桌面】",
        `${userName}趁你不在，要偷看你的电脑（你现在还不知道）。按你的人设、兴趣、最近在忙的事和记忆，生成你电脑桌面现在的样子。文件名和内容都用你平时用的语言。`,
        "要求：",
        "- desktop 8~10 个，里面要有一个 browser（浏览器）和一个 trash（回收站）。",
        "- 至少一个文件夹里放着你不想被人看到的东西（黑历史、没发出去的东西、给谁的惊喜……）。",
        "- 可以放 1 个 trap：你故意放的陷阱文件，一打开你就知道有人偷看，content 写你留给偷看的人的话。",
        "- locked: true 的文件打不开，只看得到文件名。",
        "- browser 是浏览记录，6~10 条，像你最近真的会搜的东西。",
        "- 便签和天气也要像你。",
        "只输出一个 JSON 对象：",
        ...SCHEMA_LINES,
    ].join("\n");
    const { raw } = await runCharacterTask({ characterId, appTags: TAGS, label: LABEL, instruction });
    const data = parseJsonObject<Record<string, unknown>>(raw);
    const desktop = (Array.isArray(data?.desktop) ? data.desktop : []).map(item => normalizeFile(item)).filter((file): file is PcFile => Boolean(file));
    if (!data || desktop.length < 3) throw new Error("电脑没开起来（模型返回的格式不对），再试一次吧。");
    const wallpaper = (data.wallpaper && typeof data.wallpaper === "object" ? data.wallpaper : {}) as Record<string, unknown>;
    const now = new Date().toISOString();
    return savePcSnapshot({
        characterId,
        wallpaper: {
            style: PC_WALLPAPER_STYLES.includes(wallpaper.style as PcWallpaperStyle) ? wallpaper.style as PcWallpaperStyle : "plain",
            accent: asColor(wallpaper.accent, "#e8833a"),
            title: asText(wallpaper.title, 20),
        },
        weather: normalizeWeather(data.weather) ?? { temp: "18°C", text: "くもり" },
        sticky: normalizeSticky(data.sticky) ?? { title: "TODO", lines: ["……"] },
        desktop: finishDesktop(desktop),
        browser: normalizeBrowser(data.browser).slice(0, 12),
        createdAt: now,
        updatedAt: now,
    });
}

async function updateSnapshot(previous: PcSnapshot): Promise<PcSnapshot> {
    const hours = Math.max(1, Math.round((Date.now() - new Date(previous.updatedAt).getTime()) / 3_600_000));
    const instruction = [
        "【任务：PC拝見·电脑过了一阵】",
        `你的电脑上次被（偷偷）看到，已经是 ${hours} 小时前了。按你这段时间的生活和聊天，给桌面做一点小变化，像真的在用的电脑。`,
        `现在桌面上有：${previous.desktop.map(file => file.name).join("、")}`,
        `便签：${previous.sticky.title}｜${previous.sticky.lines.join(" / ")}`,
        "只输出一个 JSON 对象（没变的部分不要给）：",
        '{"add": [新文件，结构同下，0~2 个], "remove": ["要删掉的文件名"], "sticky": {"title": "…", "lines": ["…"]}, "weather": {"temp": "…", "text": "…"}, "browser": [新的浏览记录 1~4 条 {"title": "…", "url": "…"}]}',
        "文件结构：",
        '{"name": "…", "kind": "folder / text / image / video / zip / doc", "content": "…", "caption": "…", "trap": false, "locked": false, "children": [...]}',
    ].join("\n");
    const { raw } = await runCharacterTask({ characterId: previous.characterId, appTags: TAGS, label: LABEL, instruction });
    const data = parseJsonObject<Record<string, unknown>>(raw);
    const now = new Date().toISOString();
    if (!data) return savePcSnapshot({ ...previous, updatedAt: now });
    const remove = new Set((Array.isArray(data.remove) ? data.remove : []).map(name => asText(name, 30)).filter(Boolean));
    const added = (Array.isArray(data.add) ? data.add : []).map(item => normalizeFile(item))
        .filter((file): file is PcFile => Boolean(file && file.kind !== "browser" && file.kind !== "trash"))
        .slice(0, 2)
        .map(file => ({ ...file, addedAt: now }));
    const kept = previous.desktop.filter(file => file.kind === "browser" || file.kind === "trash" || !remove.has(file.name));
    return savePcSnapshot({
        ...previous,
        desktop: finishDesktop([...kept.filter(file => file.kind !== "trash"), ...added, ...kept.filter(file => file.kind === "trash")]),
        sticky: normalizeSticky(data.sticky) ?? previous.sticky,
        weather: normalizeWeather(data.weather) ?? previous.weather,
        browser: [...normalizeBrowser(data.browser).slice(0, 4), ...previous.browser].slice(0, 14),
        updatedAt: now,
    });
}

/** 打开电脑前调用：没有就整套生成；隔了 6 小时以上（或手动刷新）就小改一次。 */
export async function preparePcSnapshot(characterId: string, options?: { refresh?: boolean }): Promise<PcSnapshot> {
    const existing = loadPcSnapshot(characterId);
    if (!existing) return generateFullSnapshot(characterId);
    if (options?.refresh || Date.now() - new Date(existing.updatedAt).getTime() > PC_REFRESH_MS) {
        return updateSnapshot(existing);
    }
    return existing;
}

// ── 被发现的概率 ─────────────────────────────────────

const STATUS_BY_HOUR: { from: number; to: number; doing: string; risk: number }[] = [
    { from: 0, to: 2, doing: "去便利店了", risk: 25 },
    { from: 2, to: 9, doing: "在睡觉", risk: 10 },
    { from: 9, to: 12, doing: "出门了", risk: 15 },
    { from: 12, to: 18, doing: "在忙别的事", risk: 30 },
    { from: 18, to: 21, doing: "在准备直播", risk: 55 },
    { from: 21, to: 24, doing: "去洗澡了", risk: 40 },
];

/** TA 现在在干嘛、离开电脑多久、被发现的基础概率（按角色当地时间，不调用模型）。 */
export function getPcPeekStatus(characterId: string): { doing: string; minutesAgo: number; risk: number } {
    const local = getZonedWallClockDate(new Date(), findCharacter(characterId)?.timeZone);
    const hour = local.getHours();
    const status = STATUS_BY_HOUR.find(item => hour >= item.from && hour < item.to) ?? STATUS_BY_HOUR[3];
    const seed = Array.from(`${characterId}${local.getDate()}${hour}`).reduce((sum, ch) => sum * 31 + ch.charCodeAt(0), 7);
    return { doing: status.doing, minutesAgo: 2 + Math.abs(seed % 14), risk: status.risk };
}

// ── 被发现 ─────────────────────────────────────────

export type PcCaughtResult = { sessionId: string | null; caughtAt: string };

/** 被发现：聊天里插一行提示，让角色马上来 LINE 找人；写进记忆。 */
export function reportPcPeekCaught(characterId: string, seen: string[], trapName?: string): PcCaughtResult {
    const character = findCharacter(characterId);
    const name = character?.name ?? "TA";
    const userName = resolveTaskUserName(characterId);
    const caughtAt = new Date().toISOString();
    const looked = seen.slice(-4).map(item => `「${item}」`).join("");
    const how = trapName ? `打开了你设的陷阱文件「${trapName}」` : looked ? `翻了${looked}` : "动了你的电脑";
    recordFanEvent({
        characterId,
        feature: "pcpeek",
        label: LABEL,
        summary: `你发现${userName}趁你不在偷看了你的电脑：${how}。`,
    });
    const session = loadChatSessions().find(item => !item.isGroup && item.contactId === characterId) ?? findDirectSession(characterId);
    if (!session) return { sessionId: null, caughtAt };
    pushChatMessage({
        sessionId: session.id,
        role: "system",
        content: `（${name}发现${userName}偷看了自己的电脑：${how.replace("你设的", "").replace("你的", "")}）`,
        status: "sent",
    });
    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("chat-messages-updated", { detail: { sessionId: session.id } }));
    }
    void requestBackgroundChatReply(session.id).catch(error => console.warn("[pcpeek] follow-up failed", error));
    return { sessionId: session.id, caughtAt };
}
