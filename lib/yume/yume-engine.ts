/**
 * 夢の跡：把回忆变成物品。
 *
 * - 手动：聊天里长按消息「收进仓库」→ 调用一次模型，角色给这件东西起名、选图标、用自己的口吻写说明。
 * - 自动：每天最多一件，角色从最近的聊天里挑一个瞬间（调用一次模型；没有值得收的就跳过）。
 * - 其他功能送来的纪念品（待機所的情報、喫煙所的今夜のひとこと、主页的キリ番……）直接收，不调用模型。
 * - 「はなしにだす」：角色在 LINE 里拿出这件东西聊起来。
 * - 纪念格子：认识一周年、收满 10 件时，角色做一件特别的东西。
 */
import { asText, findCharacter, parseJsonObject, resolveTaskUserName, runCharacterTask } from "../character-task";
import { sceneLocalDate, sceneTimeWord } from "../chat-scene";
import { getChatMessagePreview, loadChatContacts, loadChatMessages, loadChatSessions, type ChatMessage } from "../chat-storage";
import { postFanCard } from "../fan-card";
import { recordFanEvent } from "../fan-events";
import { YUME_EMOJI, normalizeYumeCategory, normalizeYumeEmoji, type YumeCategory } from "./yume-icons";
import {
    addYumeItem,
    loadYumeRoom,
    updateYumeItem,
    updateYumeRoom,
    type NewYumeItem,
    type YumeItem,
} from "./yume-storage";

const TAGS = ["yume"];
const LABEL = "夢の跡";
const ANNIVERSARY_MS = 365 * 24 * 3_600_000;
const TEN_ITEMS = 10;

function truncate(text: string, limit: number): string {
    const chars = Array.from(text.replace(/\s+/g, " ").trim());
    return chars.length > limit ? `${chars.slice(0, limit).join("")}…` : chars.join("");
}

function messageText(message: ChatMessage): string {
    if (!message.mediaType && message.content.trim()) return message.content;
    return getChatMessagePreview(message) || message.content || "";
}

function speakerOf(message: ChatMessage, userName: string, characterName: string): string {
    return message.role === "user" ? userName : characterName;
}

/** 「11/14 深夜」：按角色当地时间 */
export function yumeDayLabel(iso: string, timeZone?: string | null): string {
    const local = sceneLocalDate(timeZone, new Date(iso));
    return `${local.getMonth() + 1}/${local.getDate()} ${sceneTimeWord(local.getHours())}`;
}

export function yumeDateLabel(iso: string, timeZone?: string | null): string {
    const local = sceneLocalDate(timeZone, new Date(iso));
    return `${local.getMonth() + 1}/${String(local.getDate()).padStart(2, "0")}`;
}

function itemSchema(userName: string): string[] {
    return [
        "- name：这件东西的名字（用你平时说话的语言，12 字以内），要是一个具体的物品，像「冷めたカップ麺」「ずぶ濡れの傘」「書きかけの手紙」。",
        `- emoji：从这些里选一个最像它的：${YUME_EMOJI.join(" ")}`,
        "- category：moment（名场面）/ gift（礼物）/ promise（约定）/ secret（秘密）/ embarrassing（黑历史）选一个。",
        "- description：用你的口吻写的说明，像 RPG 里调查物品时出来的文字，1~2 句，40 字以内。",
        `- comment：把它收进物置时，你对${userName}说的一句话（20 字以内）。`,
    ];
}

type ItemFields = { name: string; emoji: string; category: YumeCategory; description: string; comment: string };

function readItemFields(data: Record<string, unknown> | null): ItemFields | null {
    if (!data) return null;
    const name = asText(data.name, 20);
    const description = asText(data.description, 90);
    if (!name || !description) return null;
    const category = normalizeYumeCategory(data.category);
    return { name, description, category, emoji: normalizeYumeEmoji(data.emoji, category), comment: asText(data.comment, 40) };
}

function directSessionOf(characterId: string) {
    return loadChatSessions().find(session => !session.isGroup && session.contactId === characterId) ?? null;
}

function rememberCollected(characterId: string, item: YumeItem, userName: string, byUser: boolean): void {
    recordFanEvent({
        characterId,
        feature: "storage",
        label: LABEL,
        summary: byUser
            ? `${userName}把你们聊天里的一刻收进了你的物置「夢の跡」：「${item.name}」——${item.description}`
            : `你把和${userName}聊天里的一刻收进了物置「夢の跡」：「${item.name}」——${item.description}`,
    });
}

// ── 手动：长按消息收进仓库 ─────────────────────────────

export async function collectChatMessageToYume(characterId: string, sessionId: string, messageId: string): Promise<YumeItem> {
    const character = findCharacter(characterId);
    if (!character) throw new Error("找不到这个角色。");
    const messages = loadChatMessages(sessionId).filter(message => (message.role === "user" || message.role === "assistant") && !message.isRetracted);
    const index = messages.findIndex(message => message.id === messageId);
    if (index < 0) throw new Error("找不到这条消息。");
    const target = messages[index];
    const existing = loadYumeRoom(characterId)?.items.find(item => item.sourceMessageId === messageId);
    if (existing) return existing;
    const userName = resolveTaskUserName(characterId);
    const lines = messages.slice(Math.max(0, index - 6), index + 3).map(message => (
        `${message.id === messageId ? "→ " : "  "}${speakerOf(message, userName, character.name)}：${truncate(messageText(message), 120)}`
    ));
    const instruction = [
        "【任务：夢の跡·把这一刻收进物置】",
        `你有一个叫「夢の跡」的物置，专门收你和${userName}之间值得纪念的东西。${userName}想把下面这一刻收进去（→ 标出的那条）：`,
        ...lines,
        "把这一刻变成物置里的一件「东西」：",
        ...itemSchema(userName),
        "只输出一个 JSON 对象：",
        '{"name": "…", "emoji": "…", "category": "…", "description": "…", "comment": "…"}',
    ].join("\n");
    const { raw } = await runCharacterTask({ characterId, appTags: TAGS, label: LABEL, instruction, includeRecent: false });
    const fields = readItemFields(parseJsonObject(raw));
    if (!fields) throw new Error("TA 没想好这件东西叫什么，再试一次吧。");
    const item = addYumeItem({
        characterId,
        ...fields,
        sourceKind: "chat",
        sourceLabel: `来自 ${yumeDayLabel(target.createdAt, character.timeZone)}的聊天`,
        sourceSessionId: sessionId,
        sourceMessageId: messageId,
        sourceAt: target.createdAt,
        quote: truncate(`${speakerOf(target, userName, character.name)}：${messageText(target)}`, 120),
        dedupeKey: `msg_${messageId}`,
    });
    if (!item) throw new Error("这条已经收过了。");
    rememberCollected(characterId, item, userName, true);
    return item;
}

// ── 自动：每天最多一件 ───────────────────────────────

/** 角色从上次之后的聊天里挑一个瞬间收进物置；没有新聊天或没有值得收的就返回 null。 */
export async function autoCollectYume(characterId: string): Promise<YumeItem | null> {
    const character = findCharacter(characterId);
    const session = directSessionOf(characterId);
    if (!character || !session) return null;
    const room = loadYumeRoom(characterId);
    const since = room?.lastAutoAt ? new Date(room.lastAutoAt).getTime() : Date.now() - 36 * 3_600_000;
    const recent = loadChatMessages(session.id)
        .filter(message => (message.role === "user" || message.role === "assistant")
            && !message.isRetracted
            && new Date(message.createdAt).getTime() > since)
        .slice(-60);
    updateYumeRoom(characterId, current => ({ ...current, lastAutoAt: new Date().toISOString() }));
    if (recent.length < 6) return null;
    const userName = resolveTaskUserName(characterId);
    const instruction = [
        "【任务：夢の跡·今天收一件东西】",
        `你有一个叫「夢の跡」的物置，专门收你和${userName}之间值得纪念的东西。下面是你们最近的聊天（带编号）：`,
        ...recent.map((message, i) => `[${i + 1}] ${speakerOf(message, userName, character.name)}：${truncate(messageText(message), 100)}`),
        "从里面挑出最值得纪念的一个瞬间（名场面、约定、收到的礼物、秘密、对方的黑历史……），变成物置里的一件「东西」。",
        '如果没有特别值得纪念的，就只输出 {"skip": true}。',
        ...itemSchema(userName),
        "- index：它对应的是哪一条聊天（填编号）。",
        "只输出一个 JSON 对象：",
        '{"name": "…", "emoji": "…", "category": "…", "description": "…", "comment": "…", "index": 3}',
    ].join("\n");
    const { raw } = await runCharacterTask({ characterId, appTags: TAGS, label: LABEL, instruction, includeRecent: false });
    const data = parseJsonObject<Record<string, unknown>>(raw);
    if (!data || data.skip === true) return null;
    const fields = readItemFields(data);
    if (!fields) return null;
    const indexValue = typeof data.index === "number" ? data.index : Number(data.index);
    const source = recent[Math.min(recent.length, Math.max(1, Number.isFinite(indexValue) ? Math.round(indexValue) : recent.length)) - 1];
    const item = addYumeItem({
        characterId,
        ...fields,
        sourceKind: "chat",
        sourceLabel: `来自 ${yumeDayLabel(source.createdAt, character.timeZone)}的聊天`,
        sourceSessionId: session.id,
        sourceMessageId: source.id,
        sourceAt: source.createdAt,
        quote: truncate(`${speakerOf(source, userName, character.name)}：${messageText(source)}`, 120),
        auto: true,
        dedupeKey: `msg_${source.id}`,
    });
    if (item) rememberCollected(characterId, item, userName, false);
    return item;
}

// ── 其他功能送来的纪念品（不调用模型） ─────────────────────

export function addYumeKeepsake(input: Omit<NewYumeItem, "emoji" | "category"> & { emoji?: string; category?: YumeCategory }): YumeItem | null {
    const category = input.category ?? "moment";
    return addYumeItem({ ...input, category, emoji: normalizeYumeEmoji(input.emoji, category) });
}

// ── はなしにだす ───────────────────────────────────

export async function bringUpYumeItem(characterId: string, itemId: string): Promise<void> {
    const character = findCharacter(characterId);
    const item = loadYumeRoom(characterId)?.items.find(entry => entry.id === itemId);
    if (!character || !item) throw new Error("找不到这件东西。");
    const userName = resolveTaskUserName(characterId);
    const message = await postFanCard({
        characterId,
        feature: "storage",
        title: item.name,
        body: item.description,
        footer: "去夢の跡看看",
        appId: "yume",
        launch: { characterId, itemId },
        historyText: `[夢の跡] 我从物置里翻出了「${item.name}」（${item.sourceLabel}）。我写的说明是：「${item.description}」。想跟${userName}聊聊这件事。`,
        followUp: true,
    });
    if (!message) throw new Error(`还没加 ${character.name} 的 LINE 好友，TA 没法来聊。`);
    updateYumeItem(characterId, itemId, { mentionedAt: new Date().toISOString() });
}

// ── 纪念格子 ───────────────────────────────────────

export type YumeMilestoneStatus = {
    id: "anniversary" | "ten";
    label: string;
    hint: string;
    unlocked: boolean;
    done: boolean;
};

export function getYumeMilestones(characterId: string): YumeMilestoneStatus[] {
    const room = loadYumeRoom(characterId);
    const contact = loadChatContacts().find(item => item.characterId === characterId);
    const result: YumeMilestoneStatus[] = [];
    if (contact?.addedAt) {
        const unlockAt = new Date(contact.addedAt).getTime() + ANNIVERSARY_MS;
        const date = new Date(unlockAt);
        result.push({
            id: "anniversary",
            label: "1周年で開く",
            hint: `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`,
            unlocked: Date.now() >= unlockAt,
            done: Boolean(room?.milestones.anniversary),
        });
    }
    const count = room?.items.filter(item => !item.milestone).length ?? 0;
    result.push({ id: "ten", label: "条件：？？？", hint: `${count}/${TEN_ITEMS}`, unlocked: count >= TEN_ITEMS, done: Boolean(room?.milestones.ten) });
    return result;
}

/** 开一个已经达成、还没开过的纪念格子（调用一次模型）。 */
export async function openYumeMilestone(characterId: string): Promise<YumeItem | null> {
    const character = findCharacter(characterId);
    if (!character) return null;
    const milestone = getYumeMilestones(characterId).find(item => item.unlocked && !item.done);
    if (!milestone) return null;
    const userName = resolveTaskUserName(characterId);
    const items = loadYumeRoom(characterId)?.items.filter(item => !item.milestone).slice(-20) ?? [];
    const intro = milestone.id === "anniversary"
        ? `你和${userName}在 LINE 上认识整整一年了。做一件一周年的纪念品，放进物置「夢の跡」。`
        : `物置「夢の跡」里已经收了 ${items.length} 件东西。做一件特别的东西，代表你们到现在为止的这些回忆。`;
    const instruction = [
        `【任务：夢の跡·${milestone.id === "anniversary" ? "一周年" : "第十件之后"}】`,
        intro,
        items.length ? "物置里现在有：" : "",
        ...items.map(item => `- ${item.name}：${item.description}`),
        ...itemSchema(userName),
        "只输出一个 JSON 对象：",
        '{"name": "…", "emoji": "…", "category": "…", "description": "…", "comment": "…"}',
    ].filter(Boolean).join("\n");
    const { raw } = await runCharacterTask({ characterId, appTags: TAGS, label: LABEL, instruction });
    const fields = readItemFields(parseJsonObject(raw));
    // 没生成成功就不标记，下一轮再试
    if (!fields) return null;
    updateYumeRoom(characterId, room => ({ ...room, milestones: { ...room.milestones, [milestone.id]: new Date().toISOString() } }));
    const item = addYumeItem({
        characterId,
        ...fields,
        sourceKind: "milestone",
        sourceLabel: milestone.id === "anniversary" ? "认识一周年" : `收满 ${TEN_ITEMS} 件`,
        milestone: milestone.id,
        dedupeKey: `milestone_${milestone.id}`,
    });
    if (item) {
        recordFanEvent({
            characterId,
            feature: "storage",
            label: LABEL,
            summary: `${milestone.id === "anniversary" ? `你和${userName}认识一周年，` : "物置里的东西攒够了，"}你做了一件特别的纪念品放进「夢の跡」：「${item.name}」——${item.description}`,
        });
    }
    return item;
}
