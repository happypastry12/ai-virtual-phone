/**
 * 给「角色做一件小事」的功能用的通用 LLM 调用：主页、待機所、喫煙所、回忆仓库……
 *
 * 和日记引擎一样走预设装配（人设、世界书、记忆、短期记忆、时间都在），
 * 最后追加一条任务指令。绑定沿用「聊天」槽位，用户不用为每个小功能单独配 API。
 */
import { jsonrepair } from "jsonrepair";
import { loadCharacters } from "./character-storage";
import { buildCharacterTimeContext } from "./character-time";
import type { Character } from "./character-types";
import { ChatEngineError, sendLLMRequest } from "./chat-engine";
import { assemblePromptPayload, type LLMMessage } from "./llm-prompt-assembler";
import { formatCoreMemories, formatLongTermMemories } from "./memory-injector";
import { retrieveCoreMemoriesForPrompt, retrieveMemoriesForPrompt } from "./memory-service";
import { loadMemoryConfig } from "./memory-storage";
import { loadApiConfigs, loadBindingConfig, loadPresets, loadRegexes, loadWorldBooks, resolveBinding, resolveUserIdentity } from "./settings-storage";
import type { RegexConfig, WorldBookConfig } from "./settings-types";
import { prepareShortTermContext } from "./short-term-assembler";

export type CharacterTaskParams = {
    characterId: string;
    /** 预设条目按标签筛选；小功能一般没有专属条目，只拿到人设/世界书/记忆等通用块 */
    appTags: string[];
    /** API 日志里显示的标签，比如「主页」 */
    label: string;
    /** 追加在最后的任务指令（user 角色） */
    instruction: string;
    /** 要不要带上短期记忆（最近的聊天、朋友圈等），默认带 */
    includeRecent?: boolean;
};

export type CharacterTaskResult = {
    raw: string;
    character: Character;
    userName: string;
};

export function findCharacter(characterId: string): Character | undefined {
    return loadCharacters().find(character => character.id === characterId);
}

/** 这个角色眼里用户叫什么（聊天槽位绑定的用户身份）。 */
export function resolveTaskUserName(characterId: string): string {
    return resolveUserIdentity(characterId, "chat")?.name?.trim() || "用户";
}

export async function runCharacterTask(params: CharacterTaskParams): Promise<CharacterTaskResult> {
    const character = findCharacter(params.characterId);
    if (!character) throw new ChatEngineError("找不到这个角色。");

    const slot = resolveBinding(loadBindingConfig(), character.id, "chat");
    if (!slot.apiConfigId) throw new ChatEngineError(`还没给 ${character.name} 绑定聊天用的 API。`);
    const apiConfig = loadApiConfigs().find(config => config.id === slot.apiConfigId);
    if (!apiConfig) throw new ChatEngineError(`找不到 ${character.name} 的 API 配置。`);

    const presets = loadPresets();
    const preset = (slot.presetId ? presets.find(item => item.id === slot.presetId) : undefined)
        ?? presets.find(item => item.builtIn)
        ?? null;
    const allWorldBooks = loadWorldBooks();
    const worldBooks = (slot.worldBookIds || [])
        .map(id => allWorldBooks.find(book => book.id === id))
        .filter(Boolean) as WorldBookConfig[];
    const allRegexes = loadRegexes();
    const regexes = (slot.regexIds || [])
        .map(id => allRegexes.find(regex => regex.id === id))
        .filter(Boolean) as RegexConfig[];

    const userIdentity = resolveUserIdentity(character.id, "chat");
    const userName = userIdentity?.name?.trim() || "用户";
    const memConfig = loadMemoryConfig();
    const prepared = params.includeRecent === false
        ? { recentBlocks: [], unifiedRecentItems: [], wbActivationContext: "" }
        : prepareShortTermContext(character.id, "custom_app", { history: [], userName });
    const activation = `${prepared.wbActivationContext}\n${params.instruction}`;
    const [memories, coreMemories] = await Promise.all([
        retrieveMemoriesForPrompt(character.id, activation, memConfig).catch(() => []),
        retrieveCoreMemoriesForPrompt(character.id, memConfig).catch(() => []),
    ]);

    const messages: LLMMessage[] = assemblePromptPayload({
        character,
        history: [],
        preset,
        worldBooks,
        regexes,
        userIdentity,
        appId: "custom_app",
        appTags: params.appTags,
        longTermMemories: formatLongTermMemories(memories),
        coreMemories: formatCoreMemories(coreMemories),
        worldBookActivationContext: activation,
        recentBlocks: prepared.recentBlocks,
        unifiedRecentItems: prepared.unifiedRecentItems,
    });
    // 小功能的标签一般不会带上预设里的时间条目，这里补一份角色当地时间
    const timeContext = buildCharacterTimeContext(character.timeZone).timeContext;
    const hasTime = messages.some(message => typeof message.content === "string" && message.content.includes(timeContext.split("\n")[0]));
    const instruction = hasTime ? params.instruction : `${timeContext}\n\n${params.instruction}`;
    messages.push({ role: "user", content: instruction, _debugMeta: { marker: `${params.appTags.join("_")}_task` } });

    const raw = await sendLLMRequest(
        apiConfig,
        preset,
        messages,
        regexes,
        { characterName: `${params.label}:${character.name}`, userName },
        { appId: "custom_app", appTags: params.appTags },
    );
    return { raw: raw || "", character, userName };
}

/** 从模型输出里取出第一个 JSON 对象（容忍代码块、前后废话和轻微的格式错误）。 */
export function parseJsonObject<T = Record<string, unknown>>(raw: string): T | null {
    if (!raw) return null;
    const text = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const body = fenced ? fenced[1] : text;
    const start = body.indexOf("{");
    const end = body.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    const slice = body.slice(start, end + 1);
    for (const candidate of [slice, () => jsonrepair(slice)]) {
        try {
            const source = typeof candidate === "function" ? candidate() : candidate;
            const parsed = JSON.parse(source);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as T;
        } catch {
            // try next
        }
    }
    return null;
}

/** 去掉模型常加的引号、标签和多余空白，得到一段可以直接展示的短文本。 */
export function cleanShortText(raw: string, limit = 400): string {
    const text = (raw || "")
        .replace(/<think>[\s\S]*?<\/think>/gi, "")
        .replace(/^```[a-z]*\s*|```$/gim, "")
        .replace(/^[\s"「『“]+|[\s"」』”]+$/g, "")
        .trim();
    const chars = Array.from(text);
    return chars.length > limit ? `${chars.slice(0, limit).join("")}…` : text;
}

export function asText(value: unknown, limit = 200): string {
    if (typeof value !== "string") return "";
    const chars = Array.from(value.trim());
    return chars.length > limit ? chars.slice(0, limit).join("") : chars.join("");
}

export function asColor(value: unknown, fallback: string): string {
    return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value.trim()) ? value.trim() : fallback;
}
