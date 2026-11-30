// lib/character-proactivity-settings.ts
// 角色主动性：开关读写、群聊「冷场续聊」配置与轮数状态、主动建群冷却记录。
// 这里只放轻量的存储逻辑（不依赖聊天引擎），后台服务、聊天室和设置页共用。

import {
    loadChatAppSettings,
    saveChatAppSettings,
    type ChatSession,
    type GroupAutoChatConfig,
} from "./chat-storage";
import { kvGet, kvSet } from "./kv-db";

// ── 全局开关 ──────────────────────────────────────────────

export type ProactivitySettings = {
    /** 私聊里角色可以主动拉群 */
    groupCreate: boolean;
    /** 新群建好后，群成员在后台自动接一轮话 */
    groupCreateAutoReply: boolean;
    /** 角色从私聊往群里发消息后，群里其他成员接话 */
    groupCrossPostReply: boolean;
    /** 私聊提示词里提醒角色更主动 */
    proactiveBoost: boolean;
};

export function loadProactivitySettings(): ProactivitySettings {
    const settings = loadChatAppSettings();
    return {
        groupCreate: settings.characterGroupCreateEnabled !== false,
        groupCreateAutoReply: settings.groupCreateAutoReplyEnabled !== false,
        groupCrossPostReply: settings.groupCrossPostReplyEnabled !== false,
        proactiveBoost: settings.proactiveBoostEnabled === true,
    };
}

export function saveProactivitySettings(patch: Partial<ProactivitySettings>): ProactivitySettings {
    const next = { ...loadChatAppSettings() };
    if (patch.groupCreate !== undefined) next.characterGroupCreateEnabled = patch.groupCreate;
    if (patch.groupCreateAutoReply !== undefined) next.groupCreateAutoReplyEnabled = patch.groupCreateAutoReply;
    if (patch.groupCrossPostReply !== undefined) next.groupCrossPostReplyEnabled = patch.groupCrossPostReply;
    if (patch.proactiveBoost !== undefined) next.proactiveBoostEnabled = patch.proactiveBoost;
    saveChatAppSettings(next);
    return loadProactivitySettings();
}

// ── 群聊冷场续聊 ──────────────────────────────────────────

export const GROUP_AUTO_CHAT_IDLE_OPTIONS = [10, 30, 60, 180, 360] as const;
export const GROUP_AUTO_CHAT_ROUND_OPTIONS = [1, 2, 3, 5] as const;
export const DEFAULT_GROUP_AUTO_CHAT: GroupAutoChatConfig = { enabled: false, idleMinutes: 30, maxRounds: 2 };

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
    if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
    return Math.max(min, Math.min(max, Math.round(value)));
}

export function resolveGroupAutoChatConfig(session: Pick<ChatSession, "groupAutoChat"> | null | undefined): GroupAutoChatConfig {
    const raw = session?.groupAutoChat;
    if (!raw) return { ...DEFAULT_GROUP_AUTO_CHAT };
    return {
        enabled: raw.enabled === true,
        idleMinutes: clampInt(raw.idleMinutes, 1, 24 * 60, DEFAULT_GROUP_AUTO_CHAT.idleMinutes),
        maxRounds: clampInt(raw.maxRounds, 1, 10, DEFAULT_GROUP_AUTO_CHAT.maxRounds),
    };
}

export function formatIdleMinutesLabel(minutes: number): string {
    if (minutes >= 60 && minutes % 60 === 0) return `${minutes / 60}小时`;
    return `${minutes}分钟`;
}

type GroupAutoChatState = {
    /** 自上次用户发言/进群查看以来已自动接话的轮数 */
    rounds: number;
    lastFiredAt?: number;
};

const GROUP_AUTO_CHAT_STATE_KEY = "ai_phone_group_auto_chat_state_v1";

function loadAllGroupAutoChatState(): Record<string, GroupAutoChatState> {
    if (typeof window === "undefined") return {};
    try {
        const raw = kvGet(GROUP_AUTO_CHAT_STATE_KEY);
        const parsed = raw ? JSON.parse(raw) : {};
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

function saveAllGroupAutoChatState(state: Record<string, GroupAutoChatState>): void {
    if (typeof window === "undefined") return;
    kvSet(GROUP_AUTO_CHAT_STATE_KEY, JSON.stringify(state));
}

export function loadGroupAutoChatState(sessionId: string): GroupAutoChatState {
    const entry = loadAllGroupAutoChatState()[sessionId];
    return {
        rounds: clampInt(entry?.rounds, 0, 1000, 0),
        lastFiredAt: typeof entry?.lastFiredAt === "number" ? entry.lastFiredAt : undefined,
    };
}

export function recordGroupAutoChatRound(sessionId: string, firedAt: number): void {
    const all = loadAllGroupAutoChatState();
    const current = all[sessionId];
    all[sessionId] = { rounds: clampInt(current?.rounds, 0, 1000, 0) + 1, lastFiredAt: firedAt };
    saveAllGroupAutoChatState(all);
}

/** 用户在群里发了消息、或进群看过：自动接话轮数清零，重新开始计。 */
export function resetGroupAutoChatRounds(sessionId: string): void {
    const all = loadAllGroupAutoChatState();
    const current = all[sessionId];
    if (!current || current.rounds === 0) return;
    all[sessionId] = { ...current, rounds: 0 };
    saveAllGroupAutoChatState(all);
}

/** 清掉已删除会话的残留状态。 */
export function pruneGroupAutoChatState(validSessionIds: Set<string>): void {
    const all = loadAllGroupAutoChatState();
    let changed = false;
    for (const id of Object.keys(all)) {
        if (!validSessionIds.has(id)) {
            delete all[id];
            changed = true;
        }
    }
    if (changed) saveAllGroupAutoChatState(all);
}

// ── 前台生成锁（与 chat-room.tsx 的 chat-generating:<sessionId> 同一份数据） ──

const FOREGROUND_GENERATING_PREFIX = "chat-generating:";
const FOREGROUND_GENERATING_TTL_MS = 5 * 60 * 1000;

/** 聊天室前台是否正在为这个会话生成回复（锁超过 5 分钟视为陈旧，与聊天室一致）。 */
export function isForegroundGenerationActive(sessionId: string): boolean {
    if (typeof window === "undefined") return false;
    const raw = kvGet(FOREGROUND_GENERATING_PREFIX + sessionId);
    if (!raw) return false;
    try {
        const startedAt = Number(JSON.parse(raw)?.startedAt) || 0;
        return startedAt > 0 && Date.now() - startedAt <= FOREGROUND_GENERATING_TTL_MS;
    } catch {
        return false;
    }
}

// ── 主动建群冷却 ──────────────────────────────────────────

/** 同一个角色两次主动建群之间至少隔这么久，防止模型连续刷群 */
export const CHARACTER_GROUP_CREATE_COOLDOWN_MS = 10 * 60 * 1000;

const GROUP_CREATE_LOG_KEY = "ai_phone_character_group_create_log_v1";

function loadGroupCreateLog(): Record<string, number> {
    if (typeof window === "undefined") return {};
    try {
        const raw = kvGet(GROUP_CREATE_LOG_KEY);
        const parsed = raw ? JSON.parse(raw) : {};
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

export function getLastCharacterGroupCreateAt(characterId: string): number {
    const value = loadGroupCreateLog()[characterId];
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function recordCharacterGroupCreate(characterId: string, at: number): void {
    if (typeof window === "undefined") return;
    const log = loadGroupCreateLog();
    log[characterId] = at;
    kvSet(GROUP_CREATE_LOG_KEY, JSON.stringify(log));
}
