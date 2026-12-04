/**
 * 世界線ラボ：观测另一条世界线的 TA。
 *
 * 用本线角色自己的那套调用（人设、世界书、记忆都在）生成另一条世界线的版本，再派生出一张独立的角色卡：
 * 同名同生日，单独的私聊和记忆，住在单独的「世界」里——本线的 TA 看不到那边的朋友圈和聊天，
 * 两边也永远不会被拉进同一个群（对消灭防止）。
 */
import { removeCharacterChatReferences } from "../character-chat-cleanup";
import { createCharacter, loadCharacters, saveCharacters } from "../character-storage";
import { asText, findCharacter, parseJsonObject, resolveTaskUserName, runCharacterTask } from "../character-task";
import type { Character } from "../character-types";
import {
    createCharacterWorldGroup,
    deleteCharacterWorldGroup,
    moveCharacterToWorld,
    renameCharacterWorldGroup,
    updateCharacterWorldDescription,
} from "../character-world-storage";
import {
    addChatContact,
    createOrGetSession,
    loadChatContacts,
    loadChatMessages,
    loadChatSessions,
    pushChatMessage,
    saveChatContacts,
    saveChatSessions,
    type ChatMessage,
} from "../chat-storage";
import { recordFanEvent } from "../fan-events";
import { requestBackgroundChatReply } from "../follow-up-service";
import { deleteCharacterMemories } from "../memory-storage";
import { loadMomentsConfig, saveMomentsConfig } from "../moments-storage";
import { getCharacterBinding, loadBindingConfig, saveBindingConfig, setCharacterBinding } from "../settings-storage";
import { addYumeItem } from "../yume/yume-storage";
import type { BindingSlot } from "../settings-types";
import { makeGlitchAvatar } from "./glitch-avatar";
import {
    buildParcelPart,
    getWorldlineOf,
    isParcelMessage,
    loadParcelReceipt,
    loadWorldlines,
    nextWorldlineLabel,
    removeWorldline,
    saveParcelReceipt,
    saveWorldline,
    saveWorldlineChips,
    type WorldlineDiff,
    type WorldlineRecord,
} from "./worldline-storage";

const TAGS = ["worldline"];
const LABEL = "世界線ラボ";

/** 没让 TA 自己列的时候先用这些 */
export const WORLDLINE_DEFAULT_CHIPS = ["寡言", "话痨", "高冷", "爱撒娇", "天才", "笨蛋", "有钱人", "穷学生", "反派", "没当主播", "从不迟到", "说敬语"];

export type WorldlineInput = {
    baseId: string;
    chips: string[];
    free: string;
    /** 偏移程度 0~100 */
    shift: number;
};

type Observation = {
    title: string;
    kana: string;
    romaji: string;
    tagline: string;
    fanName: string;
    personality: string;
    persona: string;
    diffs: WorldlineDiff[];
    score: number;
    firstLine: string;
};

export function describeShift(shift: number): string {
    if (shift <= 25) return "只有关键词说到的地方不一样，其他几乎和本线一样";
    if (shift <= 55) return "明显不一样，但熟悉本线的人一眼能认出是同一个人";
    if (shift <= 80) return "很多地方都反过来了，只剩名字、生日和最核心的东西";
    return "完全是另一个人，只有名字和生日一样";
}

export function worldlineDisplayName(record: Pick<WorldlineRecord, "title">, name: string): string {
    return `${record.title}の${name}`;
}

export function worldlineAlias(record: Pick<WorldlineRecord, "title">, name: string): string {
    return `${name}（${record.title}）`;
}

function normalizeDiffs(value: unknown): WorldlineDiff[] {
    if (!Array.isArray(value)) return [];
    return value
        .map(item => {
            const row = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
            return { aspect: asText(row.aspect, 12), original: asText(row.original, 28), main: asText(row.main, 28) };
        })
        .filter(row => row.aspect && (row.original || row.main))
        .slice(0, 6);
}

async function observe(base: Character, input: WorldlineInput): Promise<Observation> {
    const chips = input.chips.map(chip => chip.trim()).filter(Boolean);
    const free = input.free.trim();
    const shift = Math.max(0, Math.min(100, Math.round(input.shift)));
    const instruction = [
        "【任务：世界线偏移·观测另一条世界线的你】",
        `这次不用你的口吻说话：你是「世界線ラボ」的观测装置，要根据上面关于${base.name}（本线）的全部资料，观测另一条世界线上的${base.name}。`,
        `用户想象中的那条世界线的${base.name}：`,
        `- 关键词：${chips.length ? chips.join("、") : "（没选）"}`,
        `- 补充：${free || "（没写）"}`,
        `- 偏移程度：${shift}%（${describeShift(shift)}）`,
        "规则：",
        `- 同名、同生日；关键词和补充里说到的地方一定要和本线不一样，其余按偏移程度决定变多少。`,
        `- 资料页仿官方个人页的口吻；tagline、diffs 两列、firstLine 用${base.name}平时说话的语言（本线说日语就写日语）。`,
        `- 那条世界线的${base.name}还不认识用户；用户是从本线连过去的。`,
        "只输出 JSON：",
        "{",
        `  "title": "这条世界线的叫法，2~6 字，比如：原作、ヴィラン、社畜",`,
        `  "kana": "名字的假名读音（没有就留空）",`,
        `  "romaji": "名字的罗马字",`,
        `  "tagline": "官方个人页式的简介，2~3 句",`,
        `  "fanName": "那条世界线的粉丝名",`,
        `  "personality": "性格关键词，逗号分隔",`,
        `  "persona": "那条世界线的${base.name}的完整人设（第三人称，300~700 字）：身份、经历、性格、说话方式、口头禅、喜欢和讨厌的东西、和本线最不一样的地方",`,
        `  "diffs": [{"aspect": "比较项（2~4 个中文字）", "original": "那条世界线（10 字以内）", "main": "本线（10 字以内）"}],`,
        `  "score": 和本线差多少（0~100 的整数）,`,
        `  "firstLine": "第一次有人从别的世界线连进他的聊天窗口时，他说的第一句话（还不知道对方是谁）"`,
        "}",
        "diffs 给 3~5 条，最不一样的放前面。",
    ].join("\n");
    const { raw } = await runCharacterTask({ characterId: base.id, appTags: TAGS, label: LABEL, instruction, includeRecent: false });
    const data = parseJsonObject(raw);
    const persona = asText(data?.persona, 3000);
    if (!data || !persona) throw new Error("这次没观测到那条世界线……再试一次？");
    const score = Number(data.score);
    return {
        title: asText(data.title, 12) || "IF",
        kana: asText(data.kana, 40),
        romaji: asText(data.romaji, 60),
        tagline: asText(data.tagline, 240),
        fanName: asText(data.fanName, 40),
        personality: asText(data.personality, 120),
        persona,
        diffs: normalizeDiffs(data.diffs),
        score: Number.isFinite(score) ? Math.max(0, Math.min(100, Math.round(score))) : shift,
        firstLine: asText(data.firstLine, 200),
    };
}

/** 派生角色的人设：模型写的那条世界线 + 固定的「世界线」说明（{{user}} 跟着用户身份走）。 */
function buildPersona(name: string, label: string, observation: Observation): string {
    const lines = [
        observation.persona,
        "",
        "【世界线】",
        `你是世界線${label}「${observation.title}」的${name}。另一条世界线（本线）上也有一个${name}，和你同名同生日，但活法不一样：`,
        ...observation.diffs.map(diff => `- ${diff.aspect}：你「${diff.original}」，本线的那个你「${diff.main}」`),
        `{{user}}是从本线连到这条世界线来的，在那边认识另一个你。你从没见过本线的自己，以后也见不到——同一个人的两条世界线一碰面就会「对消灭」，所以那边也看不到你们的聊天。`,
        `被问起本线的自己，可以好奇、不服气或者不信；那边的事你只知道{{user}}告诉你的那些。`,
    ];
    return lines.join("\n");
}

function worldName(label: string, title: string): string {
    return `世界線${label}「${title}」`;
}

function worldDescription(name: string, observation: Observation): string {
    return `${name}的另一条世界线。${observation.tagline}`.trim();
}

/** 只沿用 API / 预设 / 用户身份 / 语音 / 正则；本线的专属世界书写的是本线的事，不带过去。 */
function copyBinding(fromId: string, toId: string): void {
    const config = loadBindingConfig();
    const source = getCharacterBinding(config, fromId);
    const strip = (slot: BindingSlot | undefined): BindingSlot | undefined => {
        if (!slot) return slot;
        const next = { ...slot };
        delete next.worldBookIds;
        return next;
    };
    const appOverrides: Record<string, BindingSlot> = {};
    for (const [appId, slot] of Object.entries(source.appOverrides || {})) {
        const stripped = strip(slot);
        if (stripped) appOverrides[appId] = stripped;
    }
    saveBindingConfig(setCharacterBinding(config, { characterId: toId, defaults: strip(source.defaults) || {}, appOverrides }));
}

function dropBinding(characterId: string): void {
    const config = loadBindingConfig();
    if (!config.characterBindings.some(binding => binding.characterId === characterId)) return;
    saveBindingConfig({ ...config, characterBindings: config.characterBindings.filter(binding => binding.characterId !== characterId) });
}

function setSessionAlias(sessionId: string, alias: string): void {
    saveChatSessions(loadChatSessions().map(session => (session.id === sessionId ? { ...session, alias } : session)));
}

function notifyChat(sessionId: string): void {
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("chat-messages-updated", { detail: { sessionId } }));
}

/** 观测：生成另一条世界线的 TA，建好角色卡、世界、私聊。 */
export async function observeWorldline(input: WorldlineInput): Promise<WorldlineRecord> {
    const base = findCharacter(input.baseId);
    if (!base) throw new Error("找不到这个角色。");
    if (getWorldlineOf(base.id)) throw new Error("请从本线的角色出发观测。");
    const label = nextWorldlineLabel(base.id);
    const observation = await observe(base, input);
    const now = new Date().toISOString();
    const alias = worldlineAlias(observation, base.name);

    const characters = loadCharacters();
    const derived = createCharacter({
        name: base.name,
        avatar: await makeGlitchAvatar(base.avatar, characters.length + 7),
        persona: buildPersona(base.name, label, observation),
        personality: observation.personality || undefined,
        timeZone: base.timeZone,
        tags: Array.from(new Set([...(base.tags || []), "世界線"])),
    });
    derived.canvasX = (base.canvasX ?? 120) + 24;
    derived.canvasY = (base.canvasY ?? 120) + 24;
    derived.canvasRot = Math.round((Math.random() * 8 - 4) * 10) / 10;
    derived.canvasZIndex = Math.max(0, ...characters.map(character => character.canvasZIndex ?? 0)) + 1;
    derived.polaroidStyle = base.polaroidStyle;
    saveCharacters([...characters, derived]);

    // 单独的世界：本线的 TA 看不到这边的朋友圈，提示词里也会带上这条世界线的说明
    const world = createCharacterWorldGroup(worldName(label, observation.title));
    updateCharacterWorldDescription(world.id, worldDescription(base.name, observation));
    moveCharacterToWorld(derived.id, world.id);

    copyBinding(base.id, derived.id);
    // 朋友圈里两个同名的人会分不清：默认不自动发（朋友圈设置里可以打开）
    const momentsConfig = loadMomentsConfig();
    if (!momentsConfig.autoPostDisabledCharacterIds.includes(derived.id)) {
        saveMomentsConfig({ ...momentsConfig, autoPostDisabledCharacterIds: [...momentsConfig.autoPostDisabledCharacterIds, derived.id] });
    }

    addChatContact(derived.id);
    saveChatContacts(loadChatContacts().map(contact => (contact.characterId === derived.id ? { ...contact, nickname: alias } : contact)));
    const session = createOrGetSession(derived.id);
    setSessionAlias(session.id, alias);
    pushChatMessage({ sessionId: session.id, role: "system", content: `世界線 ${label} に接続しました`, mediaType: "tool_notice" });
    if (observation.firstLine) pushChatMessage({ sessionId: session.id, role: "assistant", content: observation.firstLine });
    pushChatMessage({ sessionId: session.id, role: "system", content: `对消灭防止：本线的${base.name}看不到这段对话`, mediaType: "tool_notice" });
    notifyChat(session.id);

    return saveWorldline({
        id: `wl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        baseId: base.id,
        characterId: derived.id,
        worldId: world.id,
        sessionId: session.id,
        label,
        title: observation.title,
        chips: input.chips,
        free: input.free.trim(),
        shift: input.shift,
        profile: {
            kana: observation.kana,
            romaji: observation.romaji,
            tagline: observation.tagline,
            fanName: observation.fanName,
            diffs: observation.diffs,
            score: observation.score,
            firstLine: observation.firstLine,
        },
        createdAt: now,
    });
}

/** 重新观测：同样的想象再生成一次资料和人设，聊天记录不动。 */
export async function reobserveWorldline(recordId: string): Promise<WorldlineRecord> {
    const record = loadWorldlines().find(item => item.id === recordId);
    if (!record) throw new Error("这条世界线已经关闭了。");
    const base = findCharacter(record.baseId);
    const derived = findCharacter(record.characterId);
    if (!base || !derived) throw new Error("这条世界线的角色找不到了。");
    const observation = await observe(base, { baseId: base.id, chips: record.chips, free: record.free, shift: record.shift });
    const now = new Date().toISOString();
    saveCharacters(loadCharacters().map(character => (character.id === derived.id
        ? { ...character, persona: buildPersona(base.name, record.label, observation), personality: observation.personality || undefined, updatedAt: now }
        : character)));
    if (record.worldId) {
        renameCharacterWorldGroup(record.worldId, worldName(record.label, observation.title));
        updateCharacterWorldDescription(record.worldId, worldDescription(base.name, observation));
    }
    const alias = worldlineAlias(observation, base.name);
    saveChatContacts(loadChatContacts().map(contact => (contact.characterId === derived.id ? { ...contact, nickname: alias } : contact)));
    const sessionId = record.sessionId || loadChatSessions().find(session => !session.isGroup && session.contactId === derived.id)?.id;
    if (sessionId) setSessionAlias(sessionId, alias);
    return saveWorldline({
        ...record,
        title: observation.title,
        profile: {
            ...record.profile,
            kana: observation.kana,
            romaji: observation.romaji,
            tagline: observation.tagline,
            fanName: observation.fanName,
            diffs: observation.diffs,
            score: observation.score,
        },
    });
}

/** 关闭世界线：派生角色、私聊、记忆、世界分组一起删掉。 */
export async function closeWorldline(recordId: string): Promise<void> {
    const record = loadWorldlines().find(item => item.id === recordId);
    if (!record) return;
    await removeCharacterChatReferences(record.characterId);
    await deleteCharacterMemories(record.characterId).catch(() => undefined);
    saveCharacters(loadCharacters().filter(character => character.id !== record.characterId));
    dropBinding(record.characterId);
    if (record.worldId) deleteCharacterWorldGroup(record.worldId);
    removeWorldline(record.id);
}

/** 派生角色在「角色」里被直接删掉了：把这条世界线的记录、世界分组和绑定也收掉。 */
export function pruneWorldlines(): void {
    const ids = new Set(loadCharacters().map(character => character.id));
    if (ids.size === 0) return; // 角色还没读出来（或者全删光了）时不动，免得误删
    for (const record of loadWorldlines()) {
        if (ids.has(record.characterId)) continue;
        if (record.worldId) deleteCharacterWorldGroup(record.worldId);
        dropBinding(record.characterId);
        removeWorldline(record.id);
    }
}

/** 让 TA 列几个「大家想象中的自己」 */
export async function suggestWorldlineChips(baseId: string): Promise<string[]> {
    const base = findCharacter(baseId);
    if (!base) throw new Error("找不到这个角色。");
    const instruction = [
        "【任务：世界线偏移·大家想象中的你】",
        `这次不用你的口吻：列出大家「想象中的${base.name}」可能是什么样——和真实的${base.name}相反或者跑偏的地方，比如粉丝在出道前脑补的「原作」、二创里的设定、IF 线。`,
        "每个 2~6 个字，用中文，给 8 个。",
        `只输出 JSON：{"chips": ["寡言", "天才黑客"]}`,
    ].join("\n");
    const { raw } = await runCharacterTask({ characterId: base.id, appTags: TAGS, label: LABEL, instruction, includeRecent: false });
    const data = parseJsonObject<{ chips?: unknown }>(raw);
    const chips = Array.isArray(data?.chips) ? data.chips.map(chip => asText(chip, 10)).filter(Boolean) : [];
    const unique = Array.from(new Set(chips)).slice(0, 10);
    if (unique.length === 0) throw new Error("TA 一时没想出来……再试一次？");
    saveWorldlineChips(base.id, unique);
    return unique;
}

// ── 越境便：跨世界线互相寄小东西 ────────────────────────

function worldlineSessionId(record: WorldlineRecord): string | null {
    if (record.sessionId && loadChatSessions().some(session => session.id === record.sessionId)) return record.sessionId;
    return loadChatSessions().find(session => !session.isGroup && session.contactId === record.characterId)?.id ?? null;
}

/** 开通越境便：TA 马上知道（记进短期记忆，聊天里留一行提示，接着让 TA 说点什么——会调用一次模型） */
export function enableWorldlineDelivery(recordId: string): WorldlineRecord | null {
    const record = loadWorldlines().find(item => item.id === recordId);
    if (!record) return null;
    if (record.deliveryAt) return record;
    const saved = saveWorldline({ ...record, deliveryAt: new Date().toISOString() });
    const userName = resolveTaskUserName(record.characterId);
    recordFanEvent({
        characterId: record.characterId,
        feature: "worldline",
        label: "越境便",
        summary: `${userName}真的做出了能跨世界线寄东西的「越境便」，刚刚开通：从现在起你们可以互相寄小东西了。`,
    });
    const sessionId = worldlineSessionId(record);
    if (sessionId) {
        pushChatMessage({ sessionId, role: "system", content: "📦 越境便が開通しました", mediaType: "tool_notice" });
        notifyChat(sessionId);
        void requestBackgroundChatReply(sessionId).catch(error => console.warn("[worldline] follow-up failed", error));
    }
    return saved;
}

/** 从本线寄一件东西过去（TA 收到后会接着说点什么——会调用一次模型） */
export function sendWorldlineParcel(recordId: string, input: { emoji: string; item: string; note: string }): ChatMessage {
    const record = loadWorldlines().find(item => item.id === recordId);
    if (!record) throw new Error("这条世界线已经关闭了。");
    if (!record.deliveryAt) throw new Error("越境便还没开通。");
    const name = input.item.trim();
    if (!name) throw new Error("写一下要寄什么。");
    const sessionId = worldlineSessionId(record);
    if (!sessionId) throw new Error("找不到这条世界线的聊天。");
    const part = buildParcelPart(`${input.emoji || ""}${name}`, input.note);
    const message = pushChatMessage({ sessionId, role: "user", content: part.content, mediaType: part.mediaType, mediaData: part.mediaData });
    notifyChat(sessionId);
    void requestBackgroundChatReply(sessionId).catch(error => console.warn("[worldline] follow-up failed", error));
    return message;
}

/** 收下 TA 寄来的东西：放进 TA 的「夢の跡」，TA 也会知道你收到了 */
export function receiveWorldlineParcel(message: ChatMessage): { yumeItemId?: string } | null {
    if (!isParcelMessage(message) || message.role !== "assistant") return null;
    const existing = loadParcelReceipt(message.id);
    if (existing) return existing;
    const session = loadChatSessions().find(item => item.id === message.sessionId);
    const record = session ? getWorldlineOf(session.contactId) : null;
    const name = message.mediaData?.fanTitle || "包裹";
    const note = message.mediaData?.fanBody || "";
    const emoji = message.mediaData?.fanLaunch?.emoji || "📦";
    const characterId = record?.characterId ?? session?.contactId;
    let yumeItemId: string | undefined;
    if (characterId) {
        // 直接用包裹上的表情（夢の跡的像素图标什么 emoji 都能画；不套用模型选图标时的白名单）
        yumeItemId = addYumeItem({
            characterId,
            name,
            emoji,
            category: "gift",
            description: note || "越境便で届いた",
            sourceKind: "worldline",
            sourceLabel: `世界線 ${record?.label ?? ""} からの越境便`.replace("  ", " "),
            sourceAt: message.createdAt,
            quote: note || undefined,
            dedupeKey: `parcel_${message.id}`,
        })?.id;
        recordFanEvent({
            characterId,
            feature: "worldline",
            label: "越境便",
            summary: `${resolveTaskUserName(characterId)}收下了你用越境便寄过去的「${name}」。`,
        });
    }
    const receipt = { receivedAt: new Date().toISOString(), yumeItemId };
    saveParcelReceipt(message.id, receipt);
    return receipt;
}

/** 这条世界线寄过的所有包裹（新的在前） */
export function listWorldlineParcels(recordId: string): ChatMessage[] {
    const record = loadWorldlines().find(item => item.id === recordId);
    const sessionId = record ? worldlineSessionId(record) : null;
    if (!sessionId) return [];
    return loadChatMessages(sessionId).filter(isParcelMessage).reverse();
}
