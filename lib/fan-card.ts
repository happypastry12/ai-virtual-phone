/**
 * 小功能往 LINE 私聊里发卡片：比如「佐伯更新了主页」「待機所战绩」。
 * 卡片算角色发的消息；需要的话再让角色接着说一句（走后台回复，自然地提起这件事）。
 */
import { createOrGetSession, loadChatContacts, loadChatSessions, pushChatMessage, type ChatMessage } from "./chat-storage";
import { requestBackgroundChatReply } from "./follow-up-service";

export type FanCardInput = {
    characterId: string;
    feature: string;
    title: string;
    body?: string;
    footer?: string;
    /** 点卡片要打开的桌面 App 及参数 */
    appId?: string;
    launch?: Record<string, string>;
    /** 写进聊天记录（也就是模型看到）的文字，站在角色视角 */
    historyText: string;
    /** 发完卡片后让角色接着发消息（会调用一次模型，后台进行，不阻塞） */
    followUp?: boolean;
    /** 卡片算谁发的：默认角色 */
    role?: "assistant" | "user";
    /** 配图（比如衣装柜里用户上传的立绘） */
    image?: string;
};

/** 角色的一对一私聊；没加好友时返回 null（不替用户建会话）。 */
export function findDirectSession(characterId: string) {
    const existing = loadChatSessions().find(session => !session.isGroup && session.contactId === characterId);
    if (existing) return existing;
    if (!loadChatContacts().some(contact => contact.characterId === characterId)) return null;
    return createOrGetSession(characterId);
}

export async function postFanCard(input: FanCardInput): Promise<ChatMessage | null> {
    const session = findDirectSession(input.characterId);
    if (!session) return null;
    const message = pushChatMessage({
        sessionId: session.id,
        role: input.role ?? "assistant",
        content: input.historyText,
        mediaType: "fan_card",
        mediaData: {
            label: input.title,
            fanFeature: input.feature,
            fanTitle: input.title,
            fanBody: input.body,
            fanFooter: input.footer,
            fanAppId: input.appId,
            fanLaunch: input.launch,
            ...(input.image ? { fanImage: input.image } : {}),
        },
    });
    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("chat-messages-updated", { detail: { sessionId: session.id } }));
    }
    if (input.followUp) {
        // 不等回复：模型可能要好几秒，界面先往下走
        void requestBackgroundChatReply(session.id).catch(error => console.warn("[fan-card] follow-up failed", error));
    }
    return message;
}
