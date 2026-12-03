/**
 * ムフフ链接：让角色按自己的性格准备一个「可疑链接」发到 LINE，点开是整人弹窗（本地动画，不调用模型）。
 * 中招后记进短期记忆，TA 会接着在 LINE 里得意一下。
 */
import { bgSetInterval } from "../bg-timer";
import { getZonedWallClockDate } from "../character-time";
import { asText, findCharacter, parseJsonObject, resolveTaskUserName, runCharacterTask } from "../character-task";
import { loadChatContacts, loadChatMessages, loadChatSessions, pushChatMessage } from "../chat-storage";
import { findDirectSession, postFanCard } from "../fan-card";
import { recordFanEvent } from "../fan-events";
import { requestBackgroundChatReply } from "../follow-up-service";
import {
    findPrank,
    lastPrankAt,
    latestPrank,
    loadPrankFrequency,
    loadPranks,
    markPrankOpened,
    savePrank,
    type PrankFrequency,
    type PrankRecord,
    type PrankScript,
} from "./prank-storage";

const TAGS = ["prank"];
const HOUR = 60 * 60 * 1000;
/** 两次之间至少隔多久 */
const MIN_GAP: Record<Exclude<PrankFrequency, "off">, number> = { rare: 96 * HOUR, sometimes: 36 * HOUR, often: 8 * HOUR };
/** 过了最短间隔以后，每次检查（20 分钟一次）发出来的概率 */
const CHANCE: Record<Exclude<PrankFrequency, "off">, number> = { rare: 0.03, sometimes: 0.06, often: 0.12 };
const CHECK_INTERVAL_MS = 20 * 60 * 1000;

export function defaultPrankScript(name: string): PrankScript {
    return {
        intro: "なあ、これ見た？",
        title: "【閲覧注意】ムフフ画像.jpg",
        warning: "※未成年閲覧禁止",
        url: "muhufu.example.jp/secret",
        trap: `${name}に騙されました。`,
        shout: "ひっかかったな？",
        laugh: "（画面の向こうで爆笑している）",
    };
}

/** 让角色按人设想一个整人链接；角色绝对不会做这种事时返回 null。 */
export async function preparePrankScript(characterId: string): Promise<PrankScript | null> {
    const character = findCharacter(characterId);
    if (!character) throw new Error("找不到这个角色。");
    const userName = resolveTaskUserName(characterId);
    const fallback = defaultPrankScript(character.name);
    const instruction = [
        "【任务：ムフフ链接·准备一个整人链接】",
        `你想用一个「可疑链接」恶作剧一下${userName}：像平成年代网上的「ブラクラ」，看起来是不能看的东西，点开其实只是一层层弹出来的错误窗口，写着被你骗了。`,
        "按你的性格和你们最近的关系想：链接标题、红字警告、假网址、发链接前说的一句、弹窗里写的话。用你平时说话的语言。",
        "只是假装可疑：不要真的色情、恐怖或者伤人的内容。",
        "只输出 JSON：",
        "{",
        `  "skip": false（你绝对不会做这种恶作剧就给 true）,`,
        `  "intro": "发链接前说的一句（像「${fallback.intro}」）",`,
        `  "title": "链接标题（像「${fallback.title}」）",`,
        `  "warning": "红字警告（像「${fallback.warning}」）",`,
        `  "url": "看起来像真的的假网址，不带 https（可以用你的名字或梗）",`,
        `  "trap": "弹窗里那句（像「${fallback.trap}」）",`,
        `  "shout": "大字（像「${fallback.shout}」）",`,
        `  "laugh": "${userName}中招时你在画面那头的反应，括号里写动作（像「${fallback.laugh}」）"`,
        "}",
    ].join("\n");
    const { raw } = await runCharacterTask({ characterId, appTags: TAGS, label: "ムフフ链接", instruction });
    const data = parseJsonObject(raw);
    if (!data) throw new Error("这次没想出来……再试一次？");
    if (data.skip === true) return null;
    return {
        intro: asText(data.intro, 60) || fallback.intro,
        title: asText(data.title, 60) || fallback.title,
        warning: asText(data.warning, 40) || fallback.warning,
        url: asText(data.url, 60).replace(/^https?:\/\//, "") || fallback.url,
        trap: asText(data.trap, 60) || fallback.trap,
        shout: asText(data.shout, 24) || fallback.shout,
        laugh: asText(data.laugh, 60) || fallback.laugh,
    };
}

/** 发一个 ムフフ链接到私聊。返回 null：没加好友，或者 TA 不会做这种事。 */
export async function sendPrank(characterId: string): Promise<PrankRecord | null> {
    const session = findDirectSession(characterId);
    if (!session) return null;
    const script = await preparePrankScript(characterId);
    if (!script) return null;
    const id = `prank_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    if (script.intro) pushChatMessage({ sessionId: session.id, role: "assistant", content: script.intro });
    const message = await postFanCard({
        characterId,
        feature: "prank",
        title: script.title,
        body: script.warning,
        footer: script.url,
        launch: { prankId: id },
        historyText: `[ムフフ链接] 我发了一个可疑链接「${script.title}」（${script.warning}，${script.url}）——其实是整人链接，点开只会弹出一堆写着「${script.trap}」的错误窗口。先别说破。`,
    });
    return savePrank({ id, characterId, sessionId: session.id, messageId: message?.id, script, createdAt: new Date().toISOString() });
}

/** 中招了：记进短期记忆，私聊里留一行小字，TA 接着得意一下（只第一次） */
export function finishPrank(prankId: string): void {
    const before = findPrank(prankId);
    if (!before || before.openedAt) return;
    const record = markPrankOpened(prankId);
    if (!record) return;
    const character = findCharacter(record.characterId);
    const userName = resolveTaskUserName(record.characterId);
    recordFanEvent({
        characterId: record.characterId,
        feature: "prank",
        label: "ムフフ链接",
        summary: `${userName}点开了你发的「${record.script.title}」，被整人弹窗骗到了。`,
    });
    if (record.sessionId) {
        pushChatMessage({ sessionId: record.sessionId, role: "system", content: `你点开了「${record.script.title}」……被${character?.name ?? "TA"}骗了`, mediaType: "tool_notice" });
        if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("chat-messages-updated", { detail: { sessionId: record.sessionId } }));
        void requestBackgroundChatReply(record.sessionId).catch(error => console.warn("[prank] follow-up failed", error));
    }
}

/** 主页上的「閲覧注意」链接：用 TA 最近一次的整人链接（没有就用默认的） */
export function homepagePrankScript(characterId: string): PrankScript {
    return latestPrank(characterId)?.script ?? defaultPrankScript(findCharacter(characterId)?.name ?? "管理人");
}

/** 在主页中招：记进短期记忆（一天只记一次） */
export function finishHomepagePrank(characterId: string, script: PrankScript): void {
    const userName = resolveTaskUserName(characterId);
    const day = new Date().toISOString().slice(0, 10);
    recordFanEvent({
        id: `prank_homepage_${characterId}_${day}`,
        characterId,
        feature: "prank",
        label: "ムフフ链接",
        summary: `${userName}在你的个人主页上点了「${script.title}」，被整人弹窗骗到了。`,
    });
}

// ── 后台：按频率偶尔发一个 ─────────────────────────────

let stopTimer: (() => void) | null = null;
let running = false;

function lastTime(messages: { createdAt: string; role: string }[], role?: string): number {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (!role || messages[i].role === role) return new Date(messages[i].createdAt).getTime();
    }
    return 0;
}

function isDue(characterId: string, now: number): boolean {
    const frequency = loadPrankFrequency(characterId);
    if (frequency === "off") return false;
    if (now - lastPrankAt(characterId) < MIN_GAP[frequency]) return false;
    // 上一个还没点开就不再发
    if (loadPranks(characterId).some(item => !item.openedAt && now - new Date(item.createdAt).getTime() < 7 * 24 * HOUR)) return false;
    const hour = getZonedWallClockDate(new Date(now), findCharacter(characterId)?.timeZone).getHours();
    if (hour < 10) return false;
    // 只看已经有的私聊（不替用户新建会话）
    const session = loadChatSessions().find(item => !item.isGroup && item.contactId === characterId);
    if (!session) return false;
    const messages = loadChatMessages(session.id, 40);
    // 最近三天聊过才发；正聊着（15 分钟内有消息）不插进来
    if (now - lastTime(messages, "user") > 72 * HOUR) return false;
    if (now - lastTime(messages) < 15 * 60 * 1000) return false;
    return Math.random() < CHANCE[frequency];
}

export async function checkPranks(): Promise<void> {
    if (running) return;
    const now = Date.now();
    const due = loadChatContacts().map(contact => contact.characterId).find(characterId => isDue(characterId, now));
    if (!due) return;
    running = true;
    try {
        await sendPrank(due);
    } catch (error) {
        console.warn("[prank] send failed", error);
    } finally {
        running = false;
    }
}

export function startPrankService(): void {
    if (stopTimer || typeof window === "undefined") return;
    stopTimer = bgSetInterval(() => { void checkPranks(); }, CHECK_INTERVAL_MS);
    window.setTimeout(() => { void checkPranks(); }, 120_000);
}
