// lib/character-group-create.ts
// 角色主动拉群与群聊联动。
//
// 私聊回复里的建群动作：
//   [建群 "群名"]
//   成员：角色A、角色B
//   群里的第一句话（可选，多条用空行分隔）
//   [/建群]
// 流程：建群（建群角色当群主，用户自动在群里）→ 群里一条「X邀请你和…加入了群聊」→
// 群主的开场白 → 群成员在后台接一轮话 → 私聊里补一张群聊邀请卡
// （等私聊这一轮回复全部显示完再发，顺序与真实聊天一致）。
//
// 另外：私聊提示词里的「拉群」说明（可拉的人、已在的群、可选的主动性提示），
// 以及角色从私聊往群里发消息后让群里其他人接话。

import {
    createGroupSession,
    loadChatContacts,
    loadChatSessions,
    pushChatMessage,
    type ChatSession,
} from "./chat-storage";
import { loadCharacters } from "./character-storage";
import type { Character } from "./character-types";
import { loadCharacterWorldGroups } from "./character-world-storage";
import { normalizeContactName } from "./contact-card";
import { resolveUserIdentity } from "./settings-storage";
import { getGroupRole, isGroupMuted } from "./group-admin";
import { dispatchChatMessageNotice } from "./chat-notification-events";
import {
    isBackgroundReplyGenerating,
    parseAndSaveResponse,
    requestBackgroundGroupReply,
} from "./follow-up-service";
import { buildGroupCreatedInstruction, buildGroupCrossPostInstruction } from "./group-proactive-prompts";
import {
    CHARACTER_GROUP_CREATE_COOLDOWN_MS,
    getLastCharacterGroupCreateAt,
    isForegroundGenerationActive,
    loadProactivitySettings,
    recordCharacterGroupCreate,
} from "./character-proactivity-settings";
import type { ActionContext, ActionTag } from "./action-parser";

/** 一次建群最多拉几个人（不含建群的角色和用户） */
const MAX_INVITED_MEMBERS = 8;
/** 提示词里最多列出多少个可拉的人 / 已在的群 */
const MAX_PROMPT_CANDIDATES = 30;
const MAX_PROMPT_GROUPS = 8;
/** 同一段建群动作被重复派发时的去重窗口 */
const CREATE_DEDUPE_WINDOW_MS = 2 * 60 * 1000;
/** 私聊这一轮回复最多等多久显示完，再补群聊邀请卡 */
const PRIVATE_IDLE_WAIT_MS = 120 * 1000;

const recentCreateKeys = new Map<string, number>();

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function notifyChatSessionChanged(sessionId: string): void {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent("chat-messages-updated", { detail: { sessionId } }));
}

function privateUserName(characterId: string): string {
    return resolveUserIdentity(characterId, "chat")?.name?.trim() || "用户";
}

function groupUserName(): string {
    return resolveUserIdentity(undefined, "group_chat")?.name?.trim() || "用户";
}

// ── 候选成员与已在的群 ──────────────────────────────────────

/** 与该角色同一个世界观的其他角色（未设置世界观时就是全部角色）。 */
function getSameWorldCharacters(characterId: string): Character[] {
    const characters = loadCharacters();
    const world = loadCharacterWorldGroups().find(group => group.memberIds.includes(characterId));
    const memberIds = world ? new Set(world.memberIds) : null;
    return characters.filter(character =>
        character.id !== characterId
        && Boolean(character.name?.trim())
        && (!memberIds || memberIds.has(character.id))
    );
}

/** 角色所在、且用户也在的群（围观群不算：用户不在里面）。 */
function getCharacterUserGroups(characterId: string): ChatSession[] {
    return loadChatSessions()
        .filter(session => session.isGroup && !session.isSpectator && (session.participantIds || []).includes(characterId))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function describeGroupRole(session: ChatSession, characterId: string): string {
    const role = getGroupRole(session, characterId);
    if (role === "owner") return "你是群主";
    if (role === "admin") return "你是管理员";
    return "你是成员";
}

/**
 * 私聊提示词片段：拉群说明 + 可拉的人 + 已在的群 +（可选）主动性提示。
 * 挂在 {{customAppRichMediaDirectives}} 后面，不改内置预设（升预设版本会覆盖用户的自定义）。
 */
export function buildCharacterProactivityPromptHint(characterId: string): string {
    if (typeof window === "undefined") return "";
    try {
        const settings = loadProactivitySettings();
        const userName = privateUserName(characterId);
        const characters = loadCharacters();
        const nameOf = (id: string) => characters.find(character => character.id === id)?.name || "";
        const sections: string[] = [];

        const groups = getCharacterUserGroups(characterId);
        const sharedGroupMemberIds = new Set(groups.flatMap(group => group.participantIds || []));

        if (settings.groupCreate) {
            const contactIds = new Set(loadChatContacts().map(contact => contact.characterId));
            const candidates = getSameWorldCharacters(characterId)
                .sort((a, b) => {
                    const score = (character: Character) =>
                        (contactIds.has(character.id) ? 2 : 0) + (sharedGroupMemberIds.has(character.id) ? 1 : 0);
                    return score(b) - score(a);
                })
                .slice(0, MAX_PROMPT_CANDIDATES);
            if (candidates.length > 0) {
                const candidateLabels = candidates.map(character => {
                    const notes: string[] = [];
                    if (contactIds.has(character.id)) notes.push(`已是${userName}的好友`);
                    if (sharedGroupMemberIds.has(character.id)) notes.push("和你同群");
                    return notes.length > 0 ? `${character.name}（${notes.join("，")}）` : character.name;
                });
                sections.push([
                    "### 拉群（建群）",
                    "【格式】",
                    "[建群 \"群名\"]",
                    "成员：角色A、角色B",
                    "你在群里说的第一句话（可选，多条用空行分隔）",
                    "[/建群]",
                    "【规则】",
                    `- 由你建群并当群主，${userName}会自动在群里；成员只能从下面「可以拉进群的人」里选，写准确的名字，至少一个人。`,
                    `- 只在聊天里自然需要时使用：比如约几个人一起玩、组织活动、把朋友介绍给${userName}、几个人需要一起商量事情。不要动不动就建群；已经有合适的群时，直接用「群消息」在那个群里说。`,
                    `- 群名要像真实的群名，简短自然。建群之后私聊里可以照常说话，比如告诉${userName}你拉了个群。`,
                    `可以拉进群的人：${candidateLabels.join("、")}`,
                ].join("\n"));
            }
        }

        if (groups.length > 0) {
            const groupLabels = groups.slice(0, MAX_PROMPT_GROUPS).map(group => {
                const members = (group.participantIds || [])
                    .filter(id => id !== characterId)
                    .map(nameOf)
                    .filter(Boolean);
                const memberText = members.length > 0 ? `成员：${userName}、${members.join("、")}` : `成员：${userName}`;
                return `「${group.groupName || "群聊"}」（${memberText}；${describeGroupRole(group, characterId)}）`;
            });
            sections.push([
                "### 你所在的群聊",
                groupLabels.join("\n"),
                "需要时可以用 [群消息 \"群名\"]内容[/群消息] 在这些群里说话，群名要写准确。",
            ].join("\n"));
        }

        if (settings.proactiveBoost) {
            sections.push([
                "### 主动一点",
                `- 不要只是回应${userName}：可以主动开新话题、分享你此刻在做的事、约${userName}一起做点什么。`,
                "- 觉得需要更多人参与时，可以拉群，或者去已有的群里说一声。",
                `- 想过一会儿再找${userName}时，可以约定稍后主动联系（如果你有这个动作）。`,
                "- 主动不等于话多：仍然遵守上面的消息长度和节奏，符合你的人设、你们的关系和当前时间。",
            ].join("\n"));
        }

        return sections.length > 0 ? `\n\n${sections.join("\n\n")}\n` : "";
    } catch (error) {
        console.warn("[CharacterGroup] Failed to build prompt hint:", error);
        return "";
    }
}

// ── 建群动作 ────────────────────────────────────────────────

const MEMBER_LINE_RE = /^\s*(?:群?成员|拉|邀请|members?)\s*[:：]\s*(.*)$/i;

export function parseCreateGroupBody(content: string): { memberNames: string[]; opening: string } {
    const lines = content.replace(/\r\n/g, "\n").split("\n");
    let memberNames: string[] = [];
    const rest: string[] = [];
    let found = false;
    for (const line of lines) {
        const match = !found ? MEMBER_LINE_RE.exec(line) : null;
        if (match) {
            found = true;
            memberNames = match[1]
                .split(/[、,，;；/／]+/)
                .map(name => name.trim())
                .filter(Boolean);
            continue;
        }
        rest.push(line);
    }
    return { memberNames, opening: rest.join("\n").replace(/\n{3,}/g, "\n\n").trim() };
}

function cleanMemberName(raw: string): string {
    return raw
        .replace(/^[@＠]/, "")
        // 模型偶尔把提示词里的备注一起抄过来：「赤城ウェン（已是好友）」
        .replace(/[（(][^）)]*[）)]\s*$/, "")
        .replace(/^["“「『]|["”」』]$/g, "")
        .trim();
}

function resolveInviteMembers(
    rawNames: string[],
    candidates: Character[],
    creator: Character,
    userNames: string[],
): { members: Character[]; unknown: string[] } {
    const members: Character[] = [];
    const unknown: string[] = [];
    const skip = new Set([
        normalizeContactName(creator.name || ""),
        ...userNames.map(name => normalizeContactName(name)),
        "你", "我", "我们",
    ]);
    for (const raw of rawNames) {
        const name = cleanMemberName(raw);
        const normalized = normalizeContactName(name);
        if (!normalized || skip.has(normalized)) continue;
        let match = candidates.find(character => normalizeContactName(character.name || "") === normalized);
        if (!match && normalized.length >= 2) {
            // 只写了名或姓（「ウェン」「赤城」）：唯一匹配时才认
            const partial = candidates.filter(character => {
                const candidateName = normalizeContactName(character.name || "");
                return candidateName.includes(normalized) || normalized.includes(candidateName);
            });
            if (partial.length === 1) match = partial[0];
        }
        if (!match) {
            if (!unknown.includes(name)) unknown.push(name);
            continue;
        }
        if (!members.some(member => member.id === match!.id)) members.push(match);
        if (members.length >= MAX_INVITED_MEMBERS) break;
    }
    return { members, unknown };
}

function sanitizeGroupName(raw?: string): string {
    const name = (raw || "")
        .replace(/[「」『』【】[\]"“”]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    return Array.from(name).slice(0, 24).join("");
}

function defaultGroupName(creator: Character, members: Character[]): string {
    const joined = [creator.name, ...members.map(member => member.name)].join("、");
    const chars = Array.from(joined);
    return chars.length > 16 ? `${chars.slice(0, 16).join("")}…` : joined;
}

/** 已有同名群（建群角色在里面）或同一批人的群：直接复用，不重复建群。 */
function findReusableGroup(creatorId: string, memberIds: string[], groupName: string): ChatSession | null {
    const groups = loadChatSessions().filter(session => session.isGroup && !session.isSpectator);
    const sameName = groups.find(session =>
        (session.groupName || "").trim() === groupName && (session.participantIds || []).includes(creatorId)
    );
    if (sameName) return sameName;
    // 同一批成员的群会被聊天列表识别为「重复群」并提示合并，所以也直接复用
    const target = new Set([creatorId, ...memberIds]);
    return groups.find(session => {
        const ids = session.participantIds || [];
        return ids.length === target.size && ids.every(id => target.has(id));
    }) ?? null;
}

/** 等私聊这一轮回复（前台或后台）全部落库，再往私聊里补消息。 */
export async function waitForSessionIdle(sessionId: string): Promise<void> {
    const deadline = Date.now() + PRIVATE_IDLE_WAIT_MS;
    await sleep(300);
    while (Date.now() < deadline && (isForegroundGenerationActive(sessionId) || isBackgroundReplyGenerating(sessionId))) {
        await sleep(600);
    }
    await sleep(400);
}

async function postPrivateNoticeWhenIdle(sessionId: string | undefined, content: string): Promise<void> {
    if (!sessionId) return;
    await waitForSessionIdle(sessionId);
    pushChatMessage({ sessionId, role: "system", content });
    notifyChatSessionChanged(sessionId);
}

async function postGroupInviteCardWhenIdle(
    privateSessionId: string,
    group: ChatSession,
    members: Character[],
): Promise<void> {
    await waitForSessionIdle(privateSessionId);
    const groupName = group.groupName || "群聊";
    pushChatMessage({
        sessionId: privateSessionId,
        role: "assistant",
        // 进提示词历史的文字（模型据此知道自己拉过这个群）
        content: `[群聊邀请:${groupName}]`,
        mediaType: "group_invite",
        mediaData: {
            label: groupName,
            groupInviteSessionId: group.id,
            groupInviteName: groupName,
            groupInviteMembers: members.map(member => member.name),
        },
    });
    notifyChatSessionChanged(privateSessionId);
}

export async function dispatchCreateGroupAction(action: ActionTag, context: ActionContext): Promise<void> {
    if (context.sourceEngine !== "chat" && context.sourceEngine !== "followup") {
        console.log("[CharacterGroup] SKIP: 建群 only works from private chat, got", context.sourceEngine);
        return;
    }
    const settings = loadProactivitySettings();
    if (!settings.groupCreate) {
        console.log("[CharacterGroup] SKIP: character group creation is turned off");
        return;
    }
    const creator = loadCharacters().find(character => character.id === context.characterId);
    if (!creator) return;

    const now = Date.now();
    for (const [key, at] of recentCreateKeys) {
        if (now - at > CREATE_DEDUPE_WINDOW_MS) recentCreateKeys.delete(key);
    }
    const dedupeKey = `${creator.id}|${(action.rawText || `${action.target}|${action.content}`).trim()}`;
    if (recentCreateKeys.has(dedupeKey)) {
        console.log("[CharacterGroup] SKIP: duplicate 建群 dispatch");
        return;
    }
    recentCreateKeys.set(dedupeKey, now);

    const privateSessionId = context.sessionId
        || loadChatSessions().find(session => !session.isGroup && session.contactId === creator.id)?.id;
    const { memberNames, opening } = parseCreateGroupBody(action.content);
    const candidates = getSameWorldCharacters(creator.id);
    const userNames = [privateUserName(creator.id), groupUserName()];
    const { members, unknown } = resolveInviteMembers(memberNames, candidates, creator, userNames);
    const requestedName = sanitizeGroupName(action.target);
    const groupName = requestedName || defaultGroupName(creator, members);

    if (members.length === 0) {
        // 一个能拉的人都没有：群不建，在私聊里留一条系统小字说明原因
        const reason = unknown.length > 0
            ? `${creator.name}想拉你进群「${groupName}」，但${unknown.join("、")}在小手机里还没有角色档案，群没有建成。先建好这些角色，下次就能拉进来了。`
            : `${creator.name}想拉群，但没写清楚要拉谁，群没有建成。`;
        void postPrivateNoticeWhenIdle(privateSessionId, reason);
        return;
    }

    const memberIds = members.map(member => member.id);
    const reusable = findReusableGroup(creator.id, memberIds, groupName);
    if (reusable) {
        console.log(`[CharacterGroup] Reusing existing group "${reusable.groupName}" instead of creating a duplicate`);
        if (opening) void postToGroupAsCharacter(reusable, creator, opening, settings.groupCrossPostReply);
        return;
    }

    if (now - getLastCharacterGroupCreateAt(creator.id) < CHARACTER_GROUP_CREATE_COOLDOWN_MS) {
        console.log("[CharacterGroup] SKIP: creator is in group-creation cooldown");
        return;
    }

    const group = createGroupSession(groupName, [creator.id, ...memberIds], { ownerCharacterId: creator.id });
    recordCharacterGroupCreate(creator.id, now);
    const memberText = members.map(member => member.name).join("、");
    pushChatMessage({
        sessionId: group.id,
        role: "system",
        // 群里显示时用户名会被换成「你」：佐伯イッテツ邀请你和赤城ウェン加入了群聊
        content: `${creator.name}邀请${groupUserName()}和${memberText}加入了群聊`,
        status: "sent",
    });
    notifyChatSessionChanged(group.id);
    dispatchChatMessageNotice({
        sessionId: group.id,
        senderName: groupName,
        body: `${creator.name}邀请你加入了群聊`,
        avatar: creator.avatar || null,
        isGroup: true,
    });
    console.log(`[CharacterGroup] ${creator.name} created group "${groupName}" with ${memberText}`);

    void finishGroupCreation({
        group,
        creator,
        members,
        opening,
        privateSessionId,
        autoReply: settings.groupCreateAutoReply,
    });
}

async function finishGroupCreation(params: {
    group: ChatSession;
    creator: Character;
    members: Character[];
    opening: string;
    privateSessionId?: string;
    autoReply: boolean;
}): Promise<void> {
    const { group, creator, members, opening, privateSessionId, autoReply } = params;
    try {
        // 私聊里的邀请卡：等私聊这一轮显示完再发，和群里的动静并行
        const cardTask = privateSessionId
            ? postGroupInviteCardWhenIdle(privateSessionId, group, members).catch(error => {
                console.warn("[CharacterGroup] Failed to post invite card:", error);
            })
            : Promise.resolve();
        if (opening) {
            await parseAndSaveResponse(opening, group.id, 0, undefined, [], {
                senderCharacterId: creator.id,
                senderName: creator.name,
            });
            notifyChatSessionChanged(group.id);
        }
        if (autoReply) {
            await requestBackgroundGroupReply(group.id, {
                reason: "group_created",
                instruction: buildGroupCreatedInstruction({
                    creatorName: creator.name,
                    memberNames: members.map(member => member.name),
                    hasOpening: Boolean(opening),
                }),
            });
        }
        await cardTask;
        notifyChatSessionChanged(group.id);
    } catch (error) {
        console.warn("[CharacterGroup] Failed to finish group creation:", error);
    }
}

async function postToGroupAsCharacter(
    group: ChatSession,
    character: Character,
    content: string,
    triggerReply: boolean,
): Promise<void> {
    try {
        if (!(group.participantIds || []).includes(character.id) || isGroupMuted(group, character.id)) return;
        await parseAndSaveResponse(content, group.id, 0, undefined, [], {
            senderCharacterId: character.id,
            senderName: character.name,
        });
        notifyChatSessionChanged(group.id);
        if (triggerReply) {
            await requestBackgroundGroupReply(group.id, {
                reason: "cross_post",
                instruction: buildGroupCrossPostInstruction(character.name),
            });
        }
    } catch (error) {
        console.warn("[CharacterGroup] Failed to post to group:", error);
    }
}

// ── 私聊 → 群消息之后 ───────────────────────────────────────

/** 角色能不能以自己的身份在这个群里发言（在群里、没被禁言）。 */
export function canCharacterSpeakInGroup(group: ChatSession, characterId: string): boolean {
    return (group.participantIds || []).includes(characterId) && !isGroupMuted(group, characterId);
}

/**
 * 角色从私聊（或追问/定时唤醒）往群里发完消息后，按设置让群里其他成员接话。
 * 群聊自己产生的跨群消息不触发，避免两个群互相接龙。
 */
export function maybeTriggerGroupReplyAfterCrossPost(group: ChatSession, characterId: string, context: ActionContext): void {
    if (context.sourceEngine !== "chat" && context.sourceEngine !== "followup") return;
    if (!loadProactivitySettings().groupCrossPostReply) return;
    const senderName = loadCharacters().find(character => character.id === characterId)?.name || "群成员";
    void requestBackgroundGroupReply(group.id, {
        reason: "cross_post",
        instruction: buildGroupCrossPostInstruction(senderName),
    });
}
