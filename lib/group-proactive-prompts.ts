// lib/group-proactive-prompts.ts
// 群聊后台主动轮（新群开聊 / 冷场续聊 / 私聊转发后接话）的说明文字。
// 作为最后一条 user 消息附在群聊提示词末尾，告诉模型这一轮为什么要开口。

import type { ChatSession } from "./chat-storage";
import { resolveUserIdentity } from "./settings-storage";

function groupUserName(): string {
    return resolveUserIdentity(undefined, "group_chat")?.name?.trim() || "用户";
}

/** 「200 分钟」这类数字对模型不直观：换成「3个多小时」「1天多」 */
function formatElapsedForPrompt(minutes: number): string {
    const m = Math.max(1, Math.round(minutes));
    if (m < 60) return `${m}分钟`;
    if (m < 24 * 60) {
        const hours = Math.floor(m / 60);
        return m % 60 < 10 ? `${hours}小时` : `${hours}个多小时`;
    }
    const days = Math.floor(m / (24 * 60));
    return m % (24 * 60) < 60 ? `${days}天` : `${days}天多`;
}

export function buildGroupCreatedInstruction(params: {
    creatorName: string;
    memberNames: string[];
    hasOpening: boolean;
}): string {
    const userName = groupUserName();
    const others = params.memberNames.join("、");
    return [
        "<group_proactive_round>",
        `这是一个新群：${params.creatorName}刚刚建了这个群（群主），把${userName}${others ? `和${others}` : ""}拉了进来。`,
        params.hasOpening
            ? `${params.creatorName}已经在群里先开了口（见上面的消息）。`
            : `${params.creatorName}还没在群里说话，可以先说说拉这个群是想干什么。`,
        "现在请让群成员对“被拉进新群”自然地作出反应：打招呼、问拉群要干嘛、接住话题或者互相吐槽，都要符合各自的人设和彼此的关系。",
        `不必每个人都发言，也不要长篇大论。${userName}还没说话，不要替${userName}发言。`,
        "</group_proactive_round>",
    ].join("\n");
}

export function buildGroupIdleInstruction(session: Pick<ChatSession, "isSpectator">, idleMinutes: number): string {
    const userName = groupUserName();
    const lines = ["<group_proactive_round>", `群里已经安静了${formatElapsedForPrompt(idleMinutes)}。`];
    if (session.isSpectator) {
        lines.push("请按群成员各自的性格、作息和当前时间，自然地续上之前的话题，或者开启一个新话题。");
    } else {
        lines.push(`${userName}这段时间一直没有说话。请按群成员各自的性格、作息和当前时间，自然地续上之前的话题或者开启新话题，也可以@${userName}，问问TA在不在、拉TA一起聊。`);
    }
    lines.push("一般一到三个人发言就够了。不要重复之前说过的话，也不要硬聊；如果现在是深夜之类不适合聊天的时间，可以只有一两句很短的话。");
    if (!session.isSpectator) lines.push(`不要替${userName}发言。`);
    lines.push("</group_proactive_round>");
    return lines.join("\n");
}

export function buildGroupCrossPostInstruction(senderName: string): string {
    const userName = groupUserName();
    return [
        "<group_proactive_round>",
        `${senderName}刚刚在群里发了上面的消息。请让群里其他成员自然地接话；${senderName}这一轮可以不再说话，或者只补一句。`,
        `不必每个人都发言，不要替${userName}发言。`,
        "</group_proactive_round>",
    ].join("\n");
}
