/**
 * 场景模式的开始和结束：聊天里插一行提示；结束时让角色留下「今夜のひとこと」（调用一次模型），写进记忆。
 */
import {
    asText,
    cleanShortText,
    findCharacter,
    parseJsonObject,
    resolveTaskUserName,
    runCharacterTask,
} from "./character-task";
import {
    CHAT_SCENES,
    clearActiveChatScene,
    formatClock,
    getActiveChatScene,
    getChatSceneEnding,
    saveChatSceneEnding,
    saveChatSceneNote,
    sceneLocalDate,
    sceneTimeWord,
    setActiveChatScene,
    updateChatSceneEnding,
    type ActiveChatScene,
    type ChatSceneEnding,
    type ChatSceneId,
    type ChatSceneNote,
    type ChatScenePace,
} from "./chat-scene";
import { loadChatMessages, pushChatMessage } from "./chat-storage";
import { recordFanEvent } from "./fan-events";
import { YUME_EMOJI } from "./yume/yume-icons";
import { addYumeKeepsake } from "./yume/yume-engine";
import { loadBindingConfig, loadWorldBooks, resolveBinding } from "./settings-storage";

const SMOKE_RE = /タバコ|たばこ|煙草|喫煙|一服|紫煙|香烟|香煙|抽烟|抽菸|吸烟|吸菸|烟瘾|cigarette|smok/i;

/** 图片之类的长字符串不参与关键词判断（base64 里可能碰巧拼出关键词） */
function textOnly(value: unknown): string {
    try {
        return JSON.stringify(value, (_key, item) => (
            typeof item === "string" && (item.startsWith("data:") || item.length > 20_000) ? "" : item
        )) || "";
    } catch {
        return "";
    }
}

/** 人设或绑定的世界书里提到抽烟 → 推荐喫煙所，否则推荐阳台。不调用模型。 */
export function isLikelySmoker(characterId: string): boolean {
    const character = findCharacter(characterId);
    if (!character) return false;
    if (SMOKE_RE.test(textOnly(character))) return true;
    try {
        const slot = resolveBinding(loadBindingConfig(), characterId, "chat");
        const ids = new Set(slot.worldBookIds || []);
        return loadWorldBooks().some(book => ids.has(book.id) && SMOKE_RE.test(textOnly(book)));
    } catch {
        return false;
    }
}

function pushSceneNotice(sessionId: string, content: string): void {
    pushChatMessage({ sessionId, role: "system", content, status: "sent" });
    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("chat-messages-updated", { detail: { sessionId } }));
    }
}

export function beginChatScene(params: {
    sessionId: string;
    characterId: string;
    sceneId: ChatSceneId;
    pace: ChatScenePace;
    leaveNote: boolean;
}): ActiveChatScene {
    const def = CHAT_SCENES[params.sceneId];
    const character = findCharacter(params.characterId);
    const now = new Date();
    const scene = setActiveChatScene({
        ...params,
        startedAt: now.toISOString(),
        endsAt: new Date(now.getTime() + def.minutes * 60_000).toISOString(),
    });
    const local = sceneLocalDate(character?.timeZone, now);
    const userName = resolveTaskUserName(params.characterId);
    pushSceneNotice(params.sessionId, `（${sceneTimeWord(local.getHours())} ${formatClock(local)}，${userName}和${character?.name ?? "TA"}${def.arrive}）`);
    return scene;
}

function writeSceneMemory(ending: ChatSceneEnding, note: { line: string; topics: string[] } | null): void {
    const def = CHAT_SCENES[ending.sceneId];
    const hour = sceneLocalDate(findCharacter(ending.characterId)?.timeZone, new Date(ending.startedAt)).getHours();
    const topics = note?.topics.length ? `，聊到${note.topics.join("、")}` : "";
    const line = note?.line ? `最后你对${ending.userName}说：「${note.line}」` : "";
    recordFanEvent({
        id: ending.memoryEventId,
        characterId: ending.characterId,
        feature: "smoking",
        label: def.name,
        summary: `${sceneTimeWord(hour)}，你和${ending.userName}在${def.name}待了一会儿${topics}。${line}`,
    });
}

/**
 * 结束场景：清掉状态、聊天里插「离开了」、先写一条记忆；要留「今夜のひとこと」的话，
 * 把结束画面的状态存起来并在后台生成。同一会话开着两个聊天页时，只有先调用的那个生效。
 */
export function endChatScene(sessionId: string): ChatSceneEnding | null {
    const scene = getActiveChatScene(sessionId, { includeExpired: true });
    if (!scene) return null;
    clearActiveChatScene(sessionId);
    const def = CHAT_SCENES[scene.sceneId];
    const characterName = findCharacter(scene.characterId)?.name ?? "TA";
    const userName = resolveTaskUserName(scene.characterId);
    pushSceneNotice(sessionId, `（${def.leave}，${userName}和${characterName}离开了${def.name}）`);
    const ending: ChatSceneEnding = {
        sessionId,
        sceneId: scene.sceneId,
        characterId: scene.characterId,
        characterName,
        userName,
        startedAt: scene.startedAt,
        endedAt: new Date().toISOString(),
        memoryEventId: `fan_scene_${sessionId}_${new Date(scene.startedAt).getTime()}`,
        status: "loading",
    };
    writeSceneMemory(ending, null);
    if (scene.leaveNote) {
        saveChatSceneEnding(ending);
        void runChatSceneNote(sessionId);
    }
    return ending;
}

/** 生成（或重试）结束画面的「今夜のひとこと」，结果写回共享状态。 */
export async function runChatSceneNote(sessionId: string): Promise<void> {
    const ending = updateChatSceneEnding(sessionId, { status: "loading", error: undefined });
    if (!ending) return;
    try {
        const note = await writeChatSceneNote(ending);
        updateChatSceneEnding(sessionId, { status: "done", line: note.line, topics: note.topics, keepsake: note.keepsake, at: note.at });
    } catch (error) {
        updateChatSceneEnding(sessionId, { status: "error", error: error instanceof Error ? error.message : String(error) });
    }
}

function truncate(text: string, limit: number): string {
    const chars = Array.from(text);
    return chars.length > limit ? `${chars.slice(0, limit).join("")}…` : text;
}

function collectTranscript(ending: ChatSceneEnding): string {
    const since = new Date(ending.startedAt).getTime();
    return loadChatMessages(ending.sessionId)
        .filter(message => (message.role === "user" || message.role === "assistant")
            && !message.mediaType
            && !message.isRetracted
            && message.content.trim()
            && new Date(message.createdAt).getTime() >= since)
        .slice(-40)
        .map(message => `${message.role === "user" ? ending.userName : ending.characterName}：${truncate(message.content.replace(/\s+/g, " ").trim(), 120)}`)
        .join("\n");
}

/** 让角色留下「今夜のひとこと」（调用一次模型），存起来并更新记忆。 */
export async function writeChatSceneNote(ending: ChatSceneEnding): Promise<ChatSceneNote> {
    const def = CHAT_SCENES[ending.sceneId];
    const hour = sceneLocalDate(findCharacter(ending.characterId)?.timeZone, new Date(ending.startedAt)).getHours();
    const minutes = Math.max(1, Math.round((new Date(ending.endedAt).getTime() - new Date(ending.startedAt).getTime()) / 60_000));
    const instruction = [
        "【任务：今夜のひとこと】",
        `刚才（${sceneTimeWord(hour)}），你和${ending.userName}在${def.name}待了大约 ${minutes} 分钟，当面聊了这些：`,
        collectTranscript(ending) || "（几乎没说话，只是待在一起）",
        `现在要离开了。留下一句「今夜のひとこと」：今晚最后对${ending.userName}说出口的一句话，短（30 字以内），用你平时说话的语言，可以带一点不好意思。`,
        "再用 2~4 个很短的中文词组概括今晚聊到的话题（每个 8 字以内；几乎没聊的话可以写「发呆」「看夜景」之类）。",
        `最后想一件「这一晚留下的小东西」，之后可以收进回忆仓库：name 用你平时说话的语言（10 字以内，要是具体的物品，比如「二本目の吸い殻」），emoji 从这些里选一个：${YUME_EMOJI.join(" ")}`,
        "只输出一个 JSON 对象：",
        '{"line": "那句话", "topics": ["话题1", "话题2"], "keepsake": {"name": "…", "emoji": "…"}}',
    ].join("\n");
    const { raw } = await runCharacterTask({
        characterId: ending.characterId,
        appTags: ["scene"],
        label: def.name,
        instruction,
        includeRecent: false,
    });
    const data = parseJsonObject<{ line?: unknown; topics?: unknown; keepsake?: { name?: unknown; emoji?: unknown } }>(raw);
    const line = asText(data?.line, 80) || (data ? "" : cleanShortText(raw, 80));
    if (!line) throw new Error("TA 没说出口，再试一次吧。");
    const topics = (Array.isArray(data?.topics) ? data.topics : [])
        .map(topic => asText(topic, 12))
        .filter(Boolean)
        .slice(0, 4);
    const note = saveChatSceneNote({
        id: `scene_note_${new Date(ending.startedAt).getTime()}_${ending.sessionId}`,
        characterId: ending.characterId,
        sessionId: ending.sessionId,
        sceneId: ending.sceneId,
        line,
        topics,
        keepsake: {
            name: asText(data?.keepsake?.name, 20) || `${def.name}の夜`,
            emoji: typeof data?.keepsake?.emoji === "string" && data.keepsake.emoji.trim() ? data.keepsake.emoji.trim() : def.keepsakeEmoji,
        },
        startedAt: ending.startedAt,
        at: new Date().toISOString(),
    });
    writeSceneMemory(ending, { line, topics });
    return note;
}

/** 结束画面「收进回忆仓库」：把这一晚的小东西放进夢の跡（不调用模型）。 */
export function keepChatSceneNote(sessionId: string): string | null {
    const ending = getChatSceneEnding(sessionId);
    if (!ending || ending.status !== "done" || !ending.line) return null;
    if (ending.yumeItemId) return ending.yumeItemId;
    const def = CHAT_SCENES[ending.sceneId];
    const local = sceneLocalDate(findCharacter(ending.characterId)?.timeZone, new Date(ending.startedAt));
    const item = addYumeKeepsake({
        characterId: ending.characterId,
        name: ending.keepsake?.name || `${def.name}の夜`,
        emoji: ending.keepsake?.emoji || def.keepsakeEmoji,
        category: "moment",
        description: ending.line,
        comment: ending.topics?.length ? `今夜聊到：${ending.topics.join("、")}` : undefined,
        sourceKind: "scene",
        sourceLabel: `${local.getMonth() + 1}/${local.getDate()} ${sceneTimeWord(local.getHours())}的${def.name}`,
        sourceSessionId: sessionId,
        sourceAt: ending.startedAt,
        dedupeKey: `scene_${ending.memoryEventId}`,
    });
    if (!item) return null;
    updateChatSceneEnding(sessionId, { yumeItemId: item.id });
    return item.id;
}
