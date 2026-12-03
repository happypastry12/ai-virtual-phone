// lib/phone-peek.ts
// 反向「スマホ拝見」：把用户手机里的一部分内容给角色看。
//
// A. 你把手机递给 TA：私聊「+」→「手机给TA看」，当场勾选范围 → 一条 phone_peek 消息 → TA 接着反应。
// B. TA 来偷看：在私聊的聊天信息里授权并规定范围 → TA 的回复里写 [偷看手机] →
//    私聊里留一张「偷看了你的手机」卡片 → TA 在后台接着反应。冷却时间内不能再看。
//
// 快照存在那条消息的 mediaData 里；进提示词时只有最近 12 条消息内的快照展开全文，
// 更早的只剩一行摘要（省 token，也避免旧内容被反复提起）。经期记录等敏感数据从不纳入。

import {
    getChatMessagePreview,
    isSystemInstructionMessage,
    loadChatMessages,
    loadChatSessions,
    pushChatMessage,
    type ChatMessage,
    type ChatSession,
} from "./chat-storage";
import { loadCharacters } from "./character-storage";
import { getZonedWallClockDate } from "./character-time";
import type { Character } from "./character-types";
import { loadMomentComments, loadMomentPosts } from "./moments-storage";
import { canCharacterSeeMomentPost } from "./character-world-storage";
import { loadAllTracks } from "./music-storage";
import { loadOwnerCalendarPlans } from "./calendar-storage";
import { resolveUserIdentity } from "./settings-storage";
import { stripStateAndInnerForPrompt } from "./prompt-sanitizer";
import { kvGet, kvSet } from "./kv-db";
import { requestBackgroundChatReply } from "./follow-up-service";
import { waitForSessionIdle } from "./character-group-create";
import type { ActionContext, ActionTag } from "./action-parser";
import { isWorldlineSessionHidden } from "./worldline/worldline-storage";

// ── 范围与设置 ──────────────────────────────────────────────

export type PhonePeekScopes = {
    chatList: boolean;
    chatLogs: boolean;
    moments: boolean;
    music: boolean;
    calendar: boolean;
};

export type PhonePeekScopeKey = keyof PhonePeekScopes;

export const PHONE_PEEK_SCOPE_ORDER: PhonePeekScopeKey[] = ["chatList", "chatLogs", "moments", "music", "calendar"];

export const PHONE_PEEK_SCOPE_LABELS: Record<PhonePeekScopeKey, string> = {
    chatList: "聊天列表",
    chatLogs: "聊天记录",
    moments: "朋友圈",
    music: "最近听的歌",
    calendar: "日程",
};

export type PhonePeekMode = "handed" | "peek";

export type PhonePeekSettings = {
    /** B：允许 TA 偷看我的手机 */
    allowPeek: boolean;
    /** B：TA 偷看时能看到的范围（聊天记录 = 最近活跃的 3 个聊天） */
    peekScopes: PhonePeekScopes;
    /** B：两次偷看至少间隔多少小时 */
    peekCooldownHours: number;
    /** A/B：不给 TA 看的聊天（聊天列表里也不出现） */
    hiddenSessionIds: string[];
    /** A：上次递手机时勾的范围 */
    lastHandScopes?: PhonePeekScopes;
};

export const PHONE_PEEK_COOLDOWN_OPTIONS = [1, 3, 6, 12, 24] as const;
/** B 模式下「聊天记录」最多看几个聊天、每个看几条 */
const PEEK_LOG_SESSIONS = 3;
const LOG_MESSAGES_PER_SESSION = 20;
const CHAT_LIST_LIMIT = 15;
const MESSAGE_TEXT_LIMIT = 120;
const SNAPSHOT_CHAR_LIMIT = 7000;
/** 只有最近这么多条消息里的快照会在提示词里展开全文 */
const PROMPT_EXPAND_RECENT = 12;

const DEFAULT_HAND_SCOPES: PhonePeekScopes = { chatList: true, chatLogs: false, moments: false, music: false, calendar: false };
const DEFAULT_SETTINGS: PhonePeekSettings = {
    allowPeek: false,
    peekScopes: { chatList: true, chatLogs: false, moments: true, music: true, calendar: true },
    peekCooldownHours: 6,
    hiddenSessionIds: [],
};

const SETTINGS_KEY = "ai_phone_phone_peek_settings_v1";
const PEEK_LOG_KEY = "ai_phone_phone_peek_log_v1";

function readJsonRecord<T>(key: string): Record<string, T> {
    if (typeof window === "undefined") return {};
    try {
        const raw = kvGet(key);
        const parsed = raw ? JSON.parse(raw) : {};
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

function normalizeScopes(raw: unknown, fallback: PhonePeekScopes): PhonePeekScopes {
    const source = raw && typeof raw === "object" ? raw as Partial<Record<PhonePeekScopeKey, unknown>> : {};
    const result = { ...fallback };
    for (const key of PHONE_PEEK_SCOPE_ORDER) {
        if (typeof source[key] === "boolean") result[key] = source[key] as boolean;
    }
    return result;
}

export function loadPhonePeekSettings(characterId: string): PhonePeekSettings {
    const raw = readJsonRecord<Partial<PhonePeekSettings>>(SETTINGS_KEY)[characterId] || {};
    const cooldown = typeof raw.peekCooldownHours === "number" && Number.isFinite(raw.peekCooldownHours)
        ? Math.max(1, Math.min(24 * 7, Math.round(raw.peekCooldownHours)))
        : DEFAULT_SETTINGS.peekCooldownHours;
    return {
        allowPeek: raw.allowPeek === true,
        peekScopes: normalizeScopes(raw.peekScopes, DEFAULT_SETTINGS.peekScopes),
        peekCooldownHours: cooldown,
        hiddenSessionIds: Array.isArray(raw.hiddenSessionIds)
            ? raw.hiddenSessionIds.filter((id): id is string => typeof id === "string")
            : [],
        lastHandScopes: raw.lastHandScopes ? normalizeScopes(raw.lastHandScopes, DEFAULT_HAND_SCOPES) : undefined,
    };
}

export function savePhonePeekSettings(characterId: string, patch: Partial<PhonePeekSettings>): PhonePeekSettings {
    const all = readJsonRecord<PhonePeekSettings>(SETTINGS_KEY);
    all[characterId] = { ...loadPhonePeekSettings(characterId), ...patch };
    if (typeof window !== "undefined") kvSet(SETTINGS_KEY, JSON.stringify(all));
    return loadPhonePeekSettings(characterId);
}

export function getDefaultHandScopes(characterId: string): PhonePeekScopes {
    return loadPhonePeekSettings(characterId).lastHandScopes ?? { ...DEFAULT_HAND_SCOPES };
}

function getLastPeekAt(characterId: string): number {
    const value = readJsonRecord<number>(PEEK_LOG_KEY)[characterId];
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function recordPeek(characterId: string, at: number): void {
    if (typeof window === "undefined") return;
    const log = readJsonRecord<number>(PEEK_LOG_KEY);
    log[characterId] = at;
    kvSet(PEEK_LOG_KEY, JSON.stringify(log));
}

function isPeekCoolingDown(characterId: string, settings: PhonePeekSettings, now = Date.now()): boolean {
    return now - getLastPeekAt(characterId) < settings.peekCooldownHours * 60 * 60 * 1000;
}

export function hasAnyScope(scopes: PhonePeekScopes): boolean {
    return PHONE_PEEK_SCOPE_ORDER.some(key => scopes[key]);
}

// ── 会话列表（给弹窗/设置页用） ─────────────────────────────

export type PhonePeekSessionOption = { id: string; label: string; preview: string; updatedAt: string };

function sessionLabel(session: ChatSession, characters: Character[]): string {
    if (session.isGroup) return `群聊「${session.groupName || "群聊"}」${session.isSpectator ? "（围观）" : ""}`;
    return characters.find(character => character.id === session.contactId)?.name || "";
}

/** 手机里的聊天（不含已隐藏的；excludeSessionId 用来去掉当前这段私聊）。 */
export function listPhonePeekSessions(options?: { excludeSessionId?: string; includeHidden?: boolean; characterId?: string }): PhonePeekSessionOption[] {
    const characters = loadCharacters();
    const hidden = new Set(!options?.includeHidden && options?.characterId
        ? loadPhonePeekSettings(options.characterId).hiddenSessionIds
        : []);
    return loadChatSessions()
        .filter(session => session.id !== options?.excludeSessionId && !hidden.has(session.id)
            // 对消灭防止：和另一条世界线的 TA 的聊天，这位看不到
            && !(options?.characterId && isWorldlineSessionHidden(session, options.characterId)))
        .map(session => {
            const label = sessionLabel(session, characters);
            if (!label) return null;
            const last = lastVisibleMessage(loadChatMessages(session.id));
            return {
                id: session.id,
                label,
                preview: last ? truncate(oneLine(messageText(last)), 40) : "",
                updatedAt: session.updatedAt,
            };
        })
        .filter((item): item is PhonePeekSessionOption => Boolean(item))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

// ── 快照 ───────────────────────────────────────────────────

function pad2(value: number): string {
    return String(value).padStart(2, "0");
}

/** 快照里的时间按「看手机的角色」当地时间写，和提示词其他地方是同一套钟 */
function formatStamp(iso: string, timeZone?: string): string {
    const date = getZonedWallClockDate(new Date(iso), timeZone);
    if (Number.isNaN(date.getTime())) return "";
    return `${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function oneLine(text: string): string {
    return text.replace(/\s+/g, " ").trim();
}

function truncate(text: string, limit: number): string {
    const chars = Array.from(text);
    return chars.length > limit ? `${chars.slice(0, limit).join("")}…` : text;
}

function messageText(message: ChatMessage): string {
    if (message.isRetracted) return "（撤回了一条消息）";
    if (message.mediaType) return getChatMessagePreview(message) || "";
    return stripStateAndInnerForPrompt(message.content || "");
}

function isVisibleMessage(message: ChatMessage): boolean {
    if (message.role !== "user" && message.role !== "assistant") return false;
    if (isSystemInstructionMessage(message)) return false;
    if (message.mediaType === "tool_call" || message.mediaType === "tool_result") return false;
    return Boolean(oneLine(messageText(message)));
}

function lastVisibleMessage(messages: ChatMessage[]): ChatMessage | undefined {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        if (isVisibleMessage(messages[index])) return messages[index];
    }
    return undefined;
}

function speakerName(message: ChatMessage, session: ChatSession, characters: Character[], userName: string): string {
    if (message.role === "user") return userName;
    return message.senderName
        || characters.find(character => character.id === (message.senderCharacterId || session.contactId))?.name
        || "对方";
}

function buildChatListSection(sessions: ChatSession[], viewer: Character, characters: Character[], userName: string): string {
    const rows = sessions.slice(0, CHAT_LIST_LIMIT).map(session => {
        const label = sessionLabel(session, characters);
        const last = lastVisibleMessage(loadChatMessages(session.id));
        const isViewer = !session.isGroup && session.contactId === viewer.id;
        // 私聊只在最后一条是用户发的时候标出说话人；群聊总是标出
        const speaker = last && (session.isGroup || last.role === "user")
            ? `${speakerName(last, session, characters, userName)}：`
            : "";
        const preview = last ? `${speaker}${truncate(oneLine(messageText(last)), 50)}` : "（还没有消息）";
        const unread = session.unreadCount > 0 ? `，${session.unreadCount}条未读` : "";
        const pinned = session.isPinned ? "【置顶】" : "";
        return `- ${pinned}${label}${isViewer ? "（就是你）" : ""}：${preview}（${last ? formatStamp(last.createdAt, viewer.timeZone) : "—"}${unread}）`;
    });
    return rows.length > 0 ? `【聊天列表】\n${rows.join("\n")}` : "【聊天列表】\n（空的）";
}

function buildChatLogSection(session: ChatSession, characters: Character[], userName: string, timeZone?: string): string {
    const lines = loadChatMessages(session.id)
        .filter(isVisibleMessage)
        .slice(-LOG_MESSAGES_PER_SESSION)
        .map(message => `[${formatStamp(message.createdAt, timeZone)}] ${speakerName(message, session, characters, userName)}：${truncate(oneLine(messageText(message)), MESSAGE_TEXT_LIMIT)}`);
    const title = session.isGroup ? sessionLabel(session, characters) : `和${sessionLabel(session, characters)}的聊天`;
    return `【${title}（最近${lines.length}条）】\n${lines.length > 0 ? lines.join("\n") : "（没有消息）"}`;
}

function buildMomentsSection(viewer: Character): string {
    const posts = loadMomentPosts()
        .filter(post => post.authorType === "user")
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 8);
    if (posts.length === 0) return "【朋友圈】\n（最近没发过）";
    const rows = posts.map(post => {
        const notes: string[] = [];
        if (post.photoDescription || post.photoUrl) notes.push(`配图：${post.photoDescription ? truncate(oneLine(post.photoDescription), 40) : "照片"}`);
        if (post.location) notes.push(`定位：${post.location}`);
        const comments = loadMomentComments(post.id).length;
        notes.push(`${post.likes?.length || 0}个赞，${comments}条评论`);
        // 平时设了可见范围、TA 本来看不到的那条，在手机上照样看得到
        if (!canCharacterSeeMomentPost(post, viewer.id)) notes.push("这条设置了对你不可见");
        return `- [${formatStamp(post.createdAt, viewer.timeZone)}] ${truncate(oneLine(post.content || ""), 80) || "（只有图片）"}（${notes.join("；")}）`;
    });
    return `【朋友圈（${posts.length}条）】\n${rows.join("\n")}`;
}

async function buildMusicSection(timeZone?: string): Promise<string> {
    const tracks = await loadAllTracks().catch(() => []);
    if (tracks.length === 0) return "【最近听的歌】\n（本地曲库是空的）";
    const played = tracks
        .filter(track => track.lastPlayedAt)
        .sort((a, b) => (b.lastPlayedAt || "").localeCompare(a.lastPlayedAt || ""))
        .slice(0, 8);
    const list = played.length > 0
        ? played.map(track => `- ${track.title} - ${track.artist}（${formatStamp(track.lastPlayedAt!, timeZone)} 播放过${track.liked ? "，收藏了" : ""}）`)
        : tracks.filter(track => track.liked).slice(0, 5).map(track => `- ${track.title} - ${track.artist}（收藏）`);
    return `【最近听的歌】\n${list.length > 0 ? list.join("\n") : "（最近没听歌）"}`;
}

function buildCalendarSection(): string {
    const today = new Date();
    const from = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    const to = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 14);
    const toKey = (date: Date) => `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
    const fromKey = toKey(from);
    const toKeyValue = toKey(to);
    const items = loadOwnerCalendarPlans("user", "self")
        .flatMap(plan => plan.items)
        .filter(item => item.date >= fromKey && item.date <= toKeyValue)
        .sort((a, b) => `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`))
        .slice(0, 12);
    if (items.length === 0) return "【日程】\n（最近两周没有日程）";
    return `【日程】（对方手机上的当地时间）\n${items.map(item => `- ${item.date.slice(5).replace("-", "/")}（${item.weekday}）${item.startTime}-${item.endTime}${item.location ? ` @${item.location}` : ""} ${item.title}`).join("\n")}`;
}

export type PhonePeekSnapshot = {
    /** 看到的范围，如「聊天列表」「和赤城ウェン的聊天记录」 */
    parts: string[];
    /** 各栏目正文（不含说明），存进消息，也在卡片里展开给用户看 */
    sections: string;
};

export async function buildPhonePeekSnapshot(params: {
    characterId: string;
    mode: PhonePeekMode;
    scopes: PhonePeekScopes;
    /** A：用户点名给看的聊天 */
    chatSessionIds?: string[];
}): Promise<PhonePeekSnapshot> {
    const characters = loadCharacters();
    const viewer = characters.find(character => character.id === params.characterId);
    if (!viewer) return { parts: [], sections: "" };
    const settings = loadPhonePeekSettings(viewer.id);
    const hidden = new Set(settings.hiddenSessionIds);
    const userName = resolveUserIdentity(viewer.id, "chat")?.name?.trim() || "用户";
    const sessions = loadChatSessions()
        .filter(session => !hidden.has(session.id) && Boolean(sessionLabel(session, characters)) && !isWorldlineSessionHidden(session, viewer.id))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    const parts: string[] = [];
    const sections: string[] = [];
    if (params.scopes.chatList) {
        parts.push(PHONE_PEEK_SCOPE_LABELS.chatList);
        sections.push(buildChatListSection(sessions, viewer, characters, userName));
    }
    if (params.scopes.chatLogs) {
        const ownSessionId = sessions.find(session => !session.isGroup && session.contactId === viewer.id)?.id;
        const picked = params.mode === "handed"
            ? (params.chatSessionIds || [])
                .map(id => loadChatSessions().find(session => session.id === id))
                .filter((session): session is ChatSession => Boolean(session && sessionLabel(session, characters) && !isWorldlineSessionHidden(session, viewer.id)))
            : sessions
                .filter(session => session.id !== ownSessionId && lastVisibleMessage(loadChatMessages(session.id)))
                .slice(0, PEEK_LOG_SESSIONS);
        for (const session of picked) {
            parts.push(session.isGroup ? `${sessionLabel(session, characters)}的聊天记录` : `和${sessionLabel(session, characters)}的聊天记录`);
            sections.push(buildChatLogSection(session, characters, userName, viewer.timeZone));
        }
    }
    if (params.scopes.moments) {
        parts.push(PHONE_PEEK_SCOPE_LABELS.moments);
        sections.push(buildMomentsSection(viewer));
    }
    if (params.scopes.music) {
        parts.push(PHONE_PEEK_SCOPE_LABELS.music);
        sections.push(await buildMusicSection(viewer.timeZone));
    }
    if (params.scopes.calendar) {
        parts.push(PHONE_PEEK_SCOPE_LABELS.calendar);
        sections.push(buildCalendarSection());
    }
    let text = sections.join("\n\n");
    if (Array.from(text).length > SNAPSHOT_CHAR_LIMIT) text = `${truncate(text, SNAPSHOT_CHAR_LIMIT)}\n（后面的内容太长，没看完）`;
    return { parts, sections: text };
}

export function buildPhonePeekSummary(mode: PhonePeekMode, parts: string[], userName: string): string {
    const list = parts.join("、") || "手机";
    return mode === "handed" ? `[把手机给你看了：${list}]` : `[偷看了${userName}的手机：${list}]`;
}

function wrapSnapshotForPrompt(mode: PhonePeekMode, parts: string[], sections: string, userName: string): string {
    const intro = mode === "handed"
        ? `${userName}把手机递给你，让你看了：${parts.join("、")}。下面是你在TA手机上看到的内容。`
        : `你趁${userName}不注意拿起了TA的手机，看了：${parts.join("、")}。下面是你看到的内容；${userName}会在聊天里看到你偷看过的痕迹。`;
    return [
        "<user_phone_snapshot>",
        intro,
        sections,
        "</user_phone_snapshot>",
        "看完后按你的性格和你们的关系自然地反应：可以吐槽、好奇追问、吃醋、调侃，或者装作没看见。挑一两个你最在意的地方说，不要逐条复述，也不要编造手机里没有的内容。",
    ].join("\n");
}

/** 提示词历史里展开最近的手机快照（只改副本，不动存储）。 */
export function expandPhonePeekForPrompt(history: ChatMessage[], userName: string): ChatMessage[] {
    if (!history.some(message => message.mediaType === "phone_peek")) return history;
    return history.map((message, index) => {
        if (message.mediaType !== "phone_peek") return message;
        const data = message.mediaData;
        if (index < history.length - PROMPT_EXPAND_RECENT || !data?.phonePeekSections) return message;
        const mode: PhonePeekMode = data.phonePeekMode === "peek" ? "peek" : "handed";
        return {
            ...message,
            content: `${message.content}\n${wrapSnapshotForPrompt(mode, data.phonePeekParts || [], data.phonePeekSections, userName)}`,
        };
    });
}

// ── A：用户把手机递给 TA ─────────────────────────────────────

export async function preparePhoneHandover(params: {
    characterId: string;
    scopes: PhonePeekScopes;
    chatSessionIds: string[];
}): Promise<{ content: string; mediaData: ChatMessage["mediaData"] } | null> {
    savePhonePeekSettings(params.characterId, { lastHandScopes: params.scopes });
    const snapshot = await buildPhonePeekSnapshot({
        characterId: params.characterId,
        mode: "handed",
        scopes: params.scopes,
        chatSessionIds: params.chatSessionIds,
    });
    if (snapshot.parts.length === 0) return null;
    const userName = resolveUserIdentity(params.characterId, "chat")?.name?.trim() || "用户";
    return {
        content: buildPhonePeekSummary("handed", snapshot.parts, userName),
        mediaData: {
            label: snapshot.parts.join("、"),
            phonePeekMode: "handed",
            phonePeekParts: snapshot.parts,
            phonePeekSections: snapshot.sections,
        },
    };
}

// ── B：TA 偷看 ──────────────────────────────────────────────

/** 私聊提示词片段：授权了、不在冷却里时才告诉 TA 可以偷看。 */
export function buildPhonePeekPromptHint(characterId: string): string {
    if (typeof window === "undefined") return "";
    try {
        const settings = loadPhonePeekSettings(characterId);
        if (!settings.allowPeek || !hasAnyScope(settings.peekScopes)) return "";
        if (isPeekCoolingDown(characterId, settings)) return "";
        const userName = resolveUserIdentity(characterId, "chat")?.name?.trim() || "用户";
        const labels = PHONE_PEEK_SCOPE_ORDER
            .filter(key => settings.peekScopes[key])
            .map(key => key === "chatLogs" ? "最近的几段聊天记录" : PHONE_PEEK_SCOPE_LABELS[key]);
        return [
            "",
            "",
            "### 偷看手机",
            "[偷看手机]",
            `- ${userName}允许你偷看TA的手机，能看到：${labels.join("、")}。`,
            `- 只在你真的想知道${userName}在干什么、在和谁聊天、吃醋或者起疑心的时候用，单独占一行；用了之后会把你看到的内容告诉你，你再接着反应。`,
            `- ${userName}会在聊天里看到你偷看过的痕迹。不要频繁使用。`,
            "",
        ].join("\n");
    } catch {
        return "";
    }
}

const PEEK_TOKEN_RE = /\[偷看手机(?:[:：][^\]\n]*)?\](?:\s*\[\/偷看手机\])?/g;

/** 从回复里拿掉 [偷看手机]，返回是否出现过。 */
export function extractPhonePeekToken(text: string): { text: string; found: boolean } {
    let found = false;
    const cleaned = text.replace(PEEK_TOKEN_RE, () => {
        found = true;
        return "";
    });
    return { text: found ? cleaned.replace(/\n{3,}/g, "\n\n") : text, found };
}

export async function dispatchPhonePeekAction(_action: ActionTag, context: ActionContext): Promise<void> {
    if (context.sourceEngine !== "chat" && context.sourceEngine !== "followup") return;
    const characterId = context.characterId;
    const settings = loadPhonePeekSettings(characterId);
    if (!settings.allowPeek || !hasAnyScope(settings.peekScopes)) {
        console.log("[PhonePeek] SKIP: peeking is not allowed for this character");
        return;
    }
    const now = Date.now();
    if (isPeekCoolingDown(characterId, settings, now)) {
        console.log("[PhonePeek] SKIP: cooling down");
        return;
    }
    const sessionId = context.sessionId
        || loadChatSessions().find(session => !session.isGroup && session.contactId === characterId)?.id;
    if (!sessionId) return;
    // 先记下时间：同一段回复被重复派发、或接下来的反应回复里再写一次，都不会再看
    recordPeek(characterId, now);

    void (async () => {
        try {
            await waitForSessionIdle(sessionId);
            const snapshot = await buildPhonePeekSnapshot({ characterId, mode: "peek", scopes: settings.peekScopes });
            if (snapshot.parts.length === 0) return;
            const userName = resolveUserIdentity(characterId, "chat")?.name?.trim() || "用户";
            pushChatMessage({
                sessionId,
                role: "assistant",
                content: buildPhonePeekSummary("peek", snapshot.parts, userName),
                mediaType: "phone_peek",
                mediaData: {
                    label: snapshot.parts.join("、"),
                    phonePeekMode: "peek",
                    phonePeekParts: snapshot.parts,
                    phonePeekSections: snapshot.sections,
                },
            });
            if (typeof window !== "undefined") {
                window.dispatchEvent(new CustomEvent("chat-messages-updated", { detail: { sessionId } }));
            }
            console.log(`[PhonePeek] Character ${characterId} peeked: ${snapshot.parts.join("、")}`);
            await requestBackgroundChatReply(sessionId);
        } catch (error) {
            console.warn("[PhonePeek] Failed:", error);
        }
    })();
}
