/**
 * 衣装柜：换装（换上后角色来 LINE 炫耀）、让角色拆部件、撮影会台词、衣装卡、聊到话题自动换上。
 * App 不生成图片：照片就是用户上传的立绘，模型只负责台词。
 */
import { asText, findCharacter, parseJsonObject, resolveTaskUserName, runCharacterTask } from "../character-task";
import { CHAT_MESSAGE_PUSHED_EVENT, loadChatSessions, pushChatMessage, type ChatMessage } from "../chat-storage";
import { findDirectSession, postFanCard } from "../fan-card";
import { recordFanEvent } from "../fan-events";
import { requestHomepageEventUpdate } from "../homepage/homepage-service";
import { addYumeKeepsake } from "../yume/yume-engine";
import {
    describeParts,
    findOutfit,
    getWearingOutfit,
    loadOutfits,
    outfitImage,
    partStateLabel,
    saveShootScript,
    setWearingOutfit,
    type ShootScript,
    type WardrobeOutfit,
    type WardrobePart,
} from "./wardrobe-storage";

const TAGS = ["wardrobe"];
const LABEL = "衣装柜";

export const SHOOT_POSES = [
    { id: "cool", label: "かっこよく" },
    { id: "wave", label: "手を振る" },
    { id: "point", label: "指さし" },
    { id: "back", label: "背中" },
] as const;
export const SHOOT_FRAMINGS = [
    { id: "full", label: "全身" },
    { id: "bust", label: "バストアップ" },
    { id: "face", label: "顔アップ" },
] as const;
export const SHOOT_MAX = 10;

/** 连着换好几套时，两分钟内只让角色来 LINE 一次（每次都会调用模型） */
const ANNOUNCE_GAP_MS = 2 * 60_000;
const lastAnnounced: Record<string, number> = {};

function notifyChat(sessionId: string): void {
    if (typeof window === "undefined") return;
    window.setTimeout(() => window.dispatchEvent(new CustomEvent("chat-messages-updated", { detail: { sessionId } })), 0);
}

/** 换上一套衣装。announce：让角色发张照片来 LINE 炫耀（会调用一次模型）。 */
export async function wearOutfit(
    characterId: string,
    outfitId: string,
    options: { announce?: boolean; auto?: string } = {},
): Promise<WardrobeOutfit | null> {
    const before = getWearingOutfit(characterId);
    const outfit = setWearingOutfit(characterId, outfitId); // 同步：后面紧接着的回复就能看到新衣装
    if (!outfit) return null;
    const character = findCharacter(characterId);
    const userName = resolveTaskUserName(characterId);
    const parts = describeParts(outfit);
    recordFanEvent({
        id: `wardrobe_wear_${characterId}`,
        characterId,
        feature: "wardrobe",
        label: "衣装",
        summary: outfit.isDefault
            ? `${userName}让你换回了平时的衣服。`
            : `${userName}在衣装柜给你换上了「${outfit.name}」：${outfit.description}${parts ? `（${parts}）` : ""}${options.auto ? `。是聊到「${options.auto}」时自动换上的` : ""}。`,
    });
    if (outfit.isDefault || before?.id === outfit.id) return outfit;
    if (outfit.firstWornAt === outfit.lastWornAt) {
        void requestHomepageEventUpdate(characterId, `${userName}给你换上了新衣装「${outfit.name}」`);
    }
    const now = Date.now();
    if (options.announce && character && now - (lastAnnounced[characterId] ?? 0) > ANNOUNCE_GAP_MS) {
        const session = findDirectSession(characterId);
        if (session) {
            lastAnnounced[characterId] = now;
            pushChatMessage({ sessionId: session.id, role: "system", content: `${character.name} 换上了「${outfit.name}」`, mediaType: "tool_notice" });
            await postFanCard({
                characterId,
                feature: "wardrobe",
                title: outfit.name,
                body: parts || outfit.description,
                image: outfitImage(outfit).ref,
                footer: "去衣装柜看看",
                appId: "wardrobe",
                launch: { characterId, outfitId: outfit.id },
                historyText: `[衣装] 我换上了「${outfit.name}」（${outfit.description}${parts ? `；${parts}` : ""}），拍了张照片发给${userName}看。`,
                followUp: true,
            });
        }
    }
    return outfit;
}

/** 聊到设定好的话题时自动换上（只在私聊里；只切换，不额外调用模型——接下来的回复自然会知道）。 */
export function applyAutoOutfit(characterId: string, sessionId: string, text: string): WardrobeOutfit | null {
    const value = text.toLowerCase();
    if (!value.trim()) return null;
    for (const outfit of loadOutfits(characterId)) {
        if (!outfit.auto?.enabled || outfit.wearing) continue;
        const hit = outfit.auto.keywords.map(keyword => keyword.trim()).filter(Boolean).find(keyword => value.includes(keyword.toLowerCase()));
        if (!hit) continue;
        void wearOutfit(characterId, outfit.id, { auto: hit });
        const name = findCharacter(characterId)?.name ?? "TA";
        pushChatMessage({ sessionId, role: "system", content: `聊到「${hit}」，${name}换上了「${outfit.name}」`, mediaType: "tool_notice" });
        notifyChat(sessionId);
        return outfit;
    }
    return null;
}

let serviceStarted = false;

/** 监听用户在私聊里发的消息，命中关键词就自动换装。 */
export function startWardrobeService(): void {
    if (serviceStarted || typeof window === "undefined") return;
    serviceStarted = true;
    window.addEventListener(CHAT_MESSAGE_PUSHED_EVENT, event => {
        const message = (event as CustomEvent<{ message?: ChatMessage }>).detail?.message;
        if (!message || message.role !== "user" || message.mediaType || !message.content) return;
        const session = loadChatSessions().find(item => item.id === message.sessionId);
        if (!session || session.isGroup) return;
        try {
            applyAutoOutfit(session.contactId, session.id, message.content);
        } catch (error) {
            console.warn("[wardrobe] auto outfit failed", error);
        }
    });
}

// ── 让角色拆部件 ───────────────────────────────────

export async function suggestOutfitParts(characterId: string, name: string, description: string): Promise<WardrobePart[]> {
    const instruction = [
        "【任务：衣装柜·拆部件】",
        `你有一套衣装「${name || "新衣装"}」：${description || "（没写描述）"}。`,
        "想一想这套衣装可以拆成哪几个能来回切换的部件（比如帽子 戴/摘、袖子 放下/卷起、发型 平时/背头、行李 背着/放下），给 2~4 个。",
        "部件名用中文（2~3 字）；两边的叫法用你平时说话的语言，各 5 字以内，第一个是「穿着/戴着」的那边。",
        `只输出 JSON：{"parts": [{"label": "帽子", "on": "かぶる", "off": "とる"}]}`,
    ].join("\n");
    const { raw } = await runCharacterTask({ characterId, appTags: TAGS, label: LABEL, instruction, includeRecent: false });
    const data = parseJsonObject<{ parts?: unknown }>(raw);
    const list = Array.isArray(data?.parts) ? data.parts : [];
    const parts = list
        .map((item, index) => {
            const row = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
            return { id: `part_${Date.now().toString(36)}_${index}`, label: asText(row.label, 8), on: true, onLabel: asText(row.on, 10), offLabel: asText(row.off, 10) };
        })
        .filter(part => part.label)
        .slice(0, 4);
    if (parts.length === 0) throw new Error("TA 一时没想出来……再试一次？");
    return parts;
}

// ── 撮影会 ─────────────────────────────────────────

function lineOf(value: unknown): string {
    return asText(value, 60);
}

export async function generateShootScript(characterId: string, outfitId: string): Promise<ShootScript> {
    const outfit = findOutfit(characterId, outfitId);
    if (!outfit) throw new Error("找不到这套衣装。");
    const userName = resolveTaskUserName(characterId);
    const parts = outfit.parts ?? [];
    const instruction = [
        "【任务：撮影会·台词】",
        `${userName}要在绿幕前给你拍「${outfit.name}」（${outfit.description}）的照片。你一边吐槽一边配合。`,
        "用你平时说话的语言，每句 25 字以内，像你真的会说的话。",
        parts.length ? `能切换的部件：${parts.map(part => `${part.id}=${part.label}（${partStateLabel(part, true)} / ${partStateLabel(part, false)}）`).join("；")}` : "这套没有能切换的部件，parts 给空对象。",
        "只输出 JSON：",
        "{",
        `  "opening": "开拍前说的一句",`,
        `  "poses": {"cool": "被要求摆帅气姿势时", "wave": "被要求挥手时", "point": "被要求用手指镜头时", "back": "被要求背对镜头时"},`,
        `  "parts": {"部件id": ["换成第一种时说的", "换成第二种时说的"]},`,
        `  "framing": {"full": "拍全身时", "bust": "拍半身时", "face": "脸部特写时"},`,
        `  "shutter": ["按下快门后的反应", "再一句", "再一句"],`,
        `  "card": "做成衣装卡时写在卡上的一句话"`,
        "}",
    ].join("\n");
    const { raw } = await runCharacterTask({ characterId, appTags: TAGS, label: "撮影会", instruction, includeRecent: false });
    const data = parseJsonObject(raw);
    if (!data) throw new Error("这次没拍成……再试一次？");
    const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
    const poses = record(data.poses);
    const framing = record(data.framing);
    const partLines = record(data.parts);
    const script: ShootScript = {
        opening: lineOf(data.opening),
        poses: Object.fromEntries(SHOOT_POSES.map(pose => [pose.id, lineOf(poses[pose.id])])),
        parts: Object.fromEntries(parts.map(part => {
            const pair = Array.isArray(partLines[part.id]) ? partLines[part.id] as unknown[] : [];
            return [part.id, [lineOf(pair[0]), lineOf(pair[1])] as [string, string]];
        })),
        framing: Object.fromEntries(SHOOT_FRAMINGS.map(item => [item.id, lineOf(framing[item.id])])),
        shutter: (Array.isArray(data.shutter) ? data.shutter : []).map(lineOf).filter(Boolean).slice(0, 6),
        card: lineOf(data.card),
        createdAt: new Date().toISOString(),
    };
    saveShootScript(outfit.id, script);
    return script;
}

export type ShootShot = {
    id: string;
    imageRef?: string;
    pose: string;
    framing: string;
    partsText: string;
    line: string;
};

function shotLabel(shot: ShootShot): string {
    const pose = SHOOT_POSES.find(item => item.id === shot.pose)?.label ?? shot.pose;
    const framing = SHOOT_FRAMINGS.find(item => item.id === shot.framing)?.label ?? shot.framing;
    return `${pose}・${framing}`;
}

/** 衣装卡收进回忆仓库 */
export function keepOutfitCard(characterId: string, outfit: WardrobeOutfit, shot: ShootShot, line: string): string | null {
    const day = new Date();
    return addYumeKeepsake({
        characterId,
        name: `衣装カード「${outfit.name}」`,
        emoji: "📸",
        category: "moment",
        description: line || outfit.description,
        sourceKind: "wardrobe",
        sourceLabel: `${day.getMonth() + 1}/${day.getDate()} グリーンバック撮影会`,
        sourceAt: day.toISOString(),
        quote: `${shotLabel(shot)}${shot.partsText ? `（${shot.partsText}）` : ""}`,
        dedupeKey: `wardrobe_card_${outfit.id}_${shot.id}`,
    })?.id ?? null;
}

/** 把拍好的照片发给 TA（会调用一次模型，TA 会接着说点什么） */
export async function sendShotToCharacter(characterId: string, outfit: WardrobeOutfit, shot: ShootShot, line: string): Promise<boolean> {
    const userName = resolveTaskUserName(characterId);
    const message = await postFanCard({
        characterId,
        feature: "wardrobe",
        title: `衣装カード「${outfit.name}」`,
        body: line || shotLabel(shot),
        image: shot.imageRef,
        footer: "去衣装柜看看",
        appId: "wardrobe",
        launch: { characterId, outfitId: outfit.id },
        historyText: `[撮影会] 我在绿幕前给你拍了「${outfit.name}」的照片（${shotLabel(shot)}${shot.partsText ? `，${shot.partsText}` : ""}），做成了衣装卡，卡上写着你说的「${line}」。`,
        role: "user",
        followUp: true,
    });
    if (message) {
        recordFanEvent({
            characterId,
            feature: "wardrobe",
            label: "撮影会",
            summary: `${userName}在绿幕前给你拍了「${outfit.name}」的照片，做成了衣装卡：「${line}」。`,
        });
    }
    return Boolean(message);
}
