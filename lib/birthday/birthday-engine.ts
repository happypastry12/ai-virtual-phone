/**
 * 生日事件「消えた披露目物」：每年角色生日自动开始的跨 App 寻物小冒险。
 *
 * - 生日前一天（角色当地日期）写好事件脚本（1 次模型调用）：被偷的东西、求救消息、朋友的话、
 *   电脑里的线索文件、主页掲示板的可疑留言、待機所问出的线索、门后的对话和两个选项。
 * - 生日当天 9 点后开始：角色在 LINE 求救，朋友来问，主页出现陌生人的留言，电脑里多了线索文件。
 * - 调查三步在各自的 App 里完成（PC拝見、主页掲示板、待機所赢一局），然后在事件页穿过「门」做选择，
 *   最后取回东西：生成一张生日卡（1 次调用），奖励进回忆仓库和衣装柜，角色今晚会围着这次冒险聊。
 */
import { asText, findCharacter, parseJsonObject, resolveTaskUserName, runCharacterTask } from "../character-task";
import { getZonedWallClockDate } from "../character-time";
import { dispatchChatMessageNotice } from "../chat-notification-events";
import { loadChatSessions, pushChatMessage } from "../chat-storage";
import { postFanCard } from "../fan-card";
import { recordFanEvent } from "../fan-events";
import { loadHomepage, updateHomepage } from "../homepage/homepage-storage";
import { requestHomepageEventUpdate } from "../homepage/homepage-service";
import type { PcSnapshot } from "../pcpeek/pcpeek-storage";
import { loadBindingConfig, loadWorldBooks, resolveBinding } from "../settings-storage";
import { unlockOutfit } from "../wardrobe/wardrobe-storage";
import { YUME_EMOJI, normalizeYumeEmoji } from "../yume/yume-icons";
import { addYumeKeepsake } from "../yume/yume-engine";
import { isWorldlineConflict } from "../worldline/worldline-storage";
import {
    BIRTHDAY_INVESTIGATION_STEPS,
    loadActiveBirthdayEvent,
    loadBirthday,
    loadBirthdayEvents,
    loadPreparedScript,
    saveBirthdayEvent,
    savePreparedScript,
    updateBirthdayEvent,
    type BirthdayEvent,
    type BirthdayScript,
    type BirthdayStepId,
} from "./birthday-storage";

const TAGS = ["birthday"];
const LABEL = "生日事件";

// ── 日期 ───────────────────────────────────────────

export function characterLocalNow(characterId: string, at: Date = new Date()): Date {
    return getZonedWallClockDate(at, findCharacter(characterId)?.timeZone);
}

export function localDayKey(date: Date): string {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** 距离下一个生日还有几天（角色当地日期；今天生日 = 0）。 */
export function daysUntilBirthday(characterId: string): number | null {
    const birthday = loadBirthday(characterId);
    if (!birthday) return null;
    const local = characterLocalNow(characterId);
    const today = new Date(local.getFullYear(), local.getMonth(), local.getDate());
    let next = new Date(local.getFullYear(), birthday.month - 1, birthday.day);
    if (next < today) next = new Date(local.getFullYear() + 1, birthday.month - 1, birthday.day);
    return Math.round((next.getTime() - today.getTime()) / 86_400_000);
}

const BIRTHDAY_RE = /(誕生日|お誕生日|生日|birthday)\s*[:：は是]?\s*(\d{1,2})\s*[月/.\-]\s*(\d{1,2})/i;

/** 从主页资料、人设、世界书里找生日（不调用模型）。 */
export function detectBirthday(characterId: string): { month: number; day: number } | null {
    const texts: string[] = [];
    const page = loadHomepage(characterId);
    if (page) texts.push(...page.fields.map(field => `${field.label}：${field.value}`));
    const character = findCharacter(characterId);
    if (character) {
        texts.push(JSON.stringify(character, (_key, value) => (typeof value === "string" && (value.startsWith("data:") || value.length > 20_000) ? "" : value)));
    }
    try {
        const slot = resolveBinding(loadBindingConfig(), characterId, "chat");
        const ids = new Set(slot.worldBookIds || []);
        loadWorldBooks().filter(book => ids.has(book.id)).forEach(book => texts.push(JSON.stringify(book)));
    } catch {
        // 没有世界书也没关系
    }
    for (const text of texts) {
        const match = text.match(BIRTHDAY_RE);
        if (!match) continue;
        const month = Number(match[2]);
        const day = Number(match[3]);
        if (month >= 1 && month <= 12 && day >= 1 && day <= 31) return { month, day };
    }
    return null;
}

// ── 脚本 ───────────────────────────────────────────

function friendCandidates(characterId: string): { id: string; name: string }[] {
    const ids = new Set(loadChatSessions()
        .filter(session => !session.isGroup && session.contactId !== characterId && !isWorldlineConflict(characterId, session.contactId))
        .map(session => session.contactId));
    return Array.from(ids).map(id => ({ id, name: findCharacter(id)?.name ?? "" })).filter(item => item.name).slice(0, 6);
}

function normalizeScript(data: Record<string, unknown> | null, friends: { id: string; name: string }[]): BirthdayScript | null {
    if (!data) return null;
    const obj = (value: unknown) => (value && typeof value === "object" ? value as Record<string, unknown> : {});
    const list = (value: unknown, limit: number, each = 60) => (Array.isArray(value) ? value : []).map(item => asText(item, each)).filter(Boolean).slice(0, limit);
    const item = obj(data.item);
    const outfit = obj(data.outfit);
    const pc = obj(data.pc);
    const bbs = obj(data.bbs);
    const standby = obj(data.standby);
    const gate = obj(data.gate);
    const finale = obj(data.finale);
    const choices = (Array.isArray(gate.choices) ? gate.choices : []).map(choice => {
        const value = obj(choice);
        const label = asText(value.label, 12);
        return label ? { label, result: asText(value.result, 80) || "……" } : null;
    }).filter((choice): choice is { label: string; result: string } => Boolean(choice)).slice(0, 2);
    const itemName = asText(item.name, 20);
    const kickoff = list(data.kickoff, 3, 80);
    if (!itemName || kickoff.length === 0 || !asText(pc.fileName, 30) || !asText(bbs.post, 80) || choices.length < 2) return null;
    const friendLines = (Array.isArray(data.friends) ? data.friends : []).map(entry => {
        const value = obj(entry);
        const name = asText(value.name, 20);
        const match = friends.find(friend => friend.name === name || friend.name.includes(name) || name.includes(friend.name));
        const line = asText(value.line, 80);
        return match && line ? { characterId: match.id, name: match.name, line } : null;
    }).filter((entry): entry is { characterId: string; name: string; line: string } => Boolean(entry)).slice(0, 2);
    return {
        title: asText(data.title, 16) || `消えた${itemName}`,
        item: { name: itemName, emoji: normalizeYumeEmoji(item.emoji, "moment"), reveal: asText(item.reveal, 80) },
        outfit: asText(outfit.name, 16) ? { name: asText(outfit.name, 16), description: asText(outfit.description, 80) } : null,
        kickoff,
        friends: friendLines,
        pc: { fileName: asText(pc.fileName, 30), content: asText(pc.content, 200), found: asText(pc.found, 60) || asText(pc.content, 40) },
        bbs: { author: asText(bbs.author, 16) || "名無しさん", post: asText(bbs.post, 120), found: asText(bbs.found, 60) || asText(bbs.post, 40) },
        standby: { line: asText(standby.line, 100), found: asText(standby.found, 60) || asText(standby.line, 40) },
        gate: {
            place: asText(gate.place, 20) || "ゲートの向こう",
            speaker: asText(gate.speaker, 20) || "???",
            lines: list(gate.lines, 5, 80),
            choices,
        },
        finale: { line: asText(finale.line, 100) },
    };
}

export async function prepareBirthdayScript(characterId: string, year: number): Promise<BirthdayScript> {
    const character = findCharacter(characterId);
    if (!character) throw new Error("找不到这个角色。");
    const userName = resolveTaskUserName(characterId);
    const friends = friendCandidates(characterId);
    const instruction = [
        "【任务：生日事件·写一份事件脚本】",
        `你的生日快到了。你本来准备在生日配信上公布一样东西（新衣装、新企划、礼物……按你的人设和最近的事来定），结果它不见了——像是被谁偷走了。${userName}会帮你把它找回来。`,
        "写一个跨 App 的寻物小冒险，一共 5 步，顺序固定：",
        "1. 查你的电脑（PC拝見）：电脑桌面上留下了一个线索文件。",
        "2. 查你个人主页的掲示板：有陌生人留下的可疑留言。",
        "3. 去配信待機所抢频道权：赢了以后，某个版本的你会说出「门」或钥匙在哪。",
        "4. 穿过那扇门，到另一个地方（比如另一条世界线）：遇到一个人，说几句话，然后由" + userName + "在两个选项里选一个。",
        "5. 取回那样东西。",
        "台词、文件名和留言都用你平时说话的语言，要像你。",
        friends.length ? `朋友（可以从中选 1~2 个，在 LINE 上来问${userName}）：${friends.map(friend => friend.name).join("、")}` : "（没有别的朋友角色，friends 给空数组）",
        "只输出一个 JSON 对象：",
        "{",
        '  "title": "事件名（10 字以内，像「消えた披露目物」）",',
        `  "item": {"name": "不见了的东西", "emoji": "从这些里选一个：${YUME_EMOJI.join(" ")}", "reveal": "它是什么、为什么重要（30 字以内）"},`,
        '  "outfit": {"name": "如果不见的是衣装，写衣装名；不是就写空字符串", "description": "衣装的样子（30 字以内）"},',
        `  "kickoff": ["生日当天发给${userName}的 LINE 求救，2~3 条短消息"],`,
        `  "friends": [{"name": "朋友名", "line": "那个朋友发给${userName}的一句（像 TA 的口吻）"}],`,
        '  "pc": {"fileName": "电脑桌面上线索文件的名字", "content": "文件内容（60 字以内）", "found": "从里面发现了什么（一句话）"},',
        '  "bbs": {"author": "留言者的名字", "post": "可疑留言（40 字以内）", "found": "从留言看出了什么（一句话）"},',
        '  "standby": {"line": "赢了以后某个版本的你说出的线索（40 字以内）", "found": "一句话总结"},',
        '  "gate": {"place": "门后的地方（10 字以内）", "speaker": "在那里遇到的人", "lines": ["对方说的话，3~4 句"],',
        '           "choices": [{"label": "选项（6 字以内）", "result": "选了以后发生什么（40 字以内）"}, {"label": "…", "result": "…"}]},',
        '  "finale": {"line": "东西拿回来时你说的话（40 字以内）"}',
        "}",
    ].join("\n");
    const { raw } = await runCharacterTask({ characterId, appTags: TAGS, label: LABEL, instruction });
    const script = normalizeScript(parseJsonObject(raw), friends);
    if (!script) throw new Error("剧本没写好（模型返回的格式不对），再试一次吧。");
    savePreparedScript(characterId, year, script);
    return script;
}

// ── 开始 ───────────────────────────────────────────

function deadlineFor(characterId: string, rehearsal: boolean): string {
    const now = new Date();
    const local = characterLocalNow(characterId, now);
    const target = new Date(local.getFullYear(), local.getMonth(), local.getDate(), 21, 0, 0);
    const diff = target.getTime() - local.getTime();
    // 演练、或者已经过了 21 点：给三个小时
    const ms = rehearsal || diff < 30 * 60_000 ? 3 * 3_600_000 : diff;
    return new Date(now.getTime() + ms).toISOString();
}

function directSessionId(characterId: string): string | null {
    return loadChatSessions().find(session => !session.isGroup && session.contactId === characterId)?.id ?? null;
}

/** 主页存在时，在掲示板放一条陌生人的留言。 */
export function injectBirthdayBbs(characterId: string): void {
    const event = loadActiveBirthdayEvent(characterId);
    if (!event) return;
    const postId = `event_${event.id}_bbs`;
    updateHomepage(characterId, page => {
        if (page.posts.some(post => post.id === postId)) return page;
        return {
            ...page,
            posts: [{
                id: postId,
                number: (page.posts[0]?.number ?? 0) + 1,
                authorType: "guest" as const,
                authorName: event.script.bbs.author,
                body: event.script.bbs.post,
                createdAt: new Date().toISOString(),
            }, ...page.posts],
        };
    });
}

/** PC拝見生成 / 更新电脑时调用：事件进行中就把线索文件放到桌面最前面。 */
export function applyBirthdayPcInjection(snapshot: PcSnapshot): PcSnapshot {
    const event = loadActiveBirthdayEvent(snapshot.characterId);
    if (!event || event.steps.pc) return snapshot;
    const fileId = `event_${event.id}_pc`;
    if (snapshot.desktop.some(file => file.id === fileId)) return snapshot;
    return {
        ...snapshot,
        desktop: [{ id: fileId, name: event.script.pc.fileName, kind: "text", content: event.script.pc.content, addedAt: new Date().toISOString() }, ...snapshot.desktop],
    };
}

export async function startBirthdayEvent(characterId: string, options?: { rehearsal?: boolean }): Promise<BirthdayEvent> {
    const existing = loadActiveBirthdayEvent(characterId);
    if (existing) return existing;
    const character = findCharacter(characterId);
    if (!character) throw new Error("找不到这个角色。");
    const local = characterLocalNow(characterId);
    const year = local.getFullYear();
    const script = loadPreparedScript(characterId, year) ?? await prepareBirthdayScript(characterId, year);
    const rehearsal = options?.rehearsal === true;
    const event = saveBirthdayEvent({
        id: `bday_${Date.now().toString(36)}`,
        characterId,
        year,
        day: localDayKey(local),
        startedAt: new Date().toISOString(),
        deadline: deadlineFor(characterId, rehearsal),
        status: "active",
        rehearsal: rehearsal || undefined,
        script,
        steps: {},
    });
    const userName = resolveTaskUserName(characterId);

    // 角色在 LINE 求救
    const sessionId = directSessionId(characterId);
    if (sessionId) {
        script.kickoff.forEach(line => pushChatMessage({ sessionId, role: "assistant", content: line, status: "sent" }));
        dispatchChatMessageNotice({ sessionId, body: script.kickoff[0], senderName: character.name, avatar: character.avatar });
        void postFanCard({
            characterId,
            feature: "birthday",
            title: `🎂 ${script.title}`,
            body: "生日事件开始了：在配信开始前帮 TA 找回来",
            footer: "去生日事件",
            appId: "birthday",
            launch: { characterId },
            historyText: `[生日事件] 我生日这天准备公布的「${script.item.name}」不见了，我在 LINE 上向${userName}求救，请 TA 帮忙找回来。`,
        });
    }
    // 朋友来问
    for (const friend of script.friends) {
        const friendSession = directSessionId(friend.characterId);
        if (!friendSession) continue;
        pushChatMessage({ sessionId: friendSession, role: "assistant", content: friend.line, status: "sent" });
        if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("chat-messages-updated", { detail: { sessionId: friendSession } }));
        const friendCharacter = findCharacter(friend.characterId);
        dispatchChatMessageNotice({ sessionId: friendSession, body: friend.line, senderName: friend.name, avatar: friendCharacter?.avatar });
    }
    if (typeof window !== "undefined" && sessionId) {
        window.dispatchEvent(new CustomEvent("chat-messages-updated", { detail: { sessionId } }));
    }
    injectBirthdayBbs(characterId);
    recordFanEvent({
        characterId,
        feature: "birthday",
        label: LABEL,
        summary: `今天是你的生日。你准备在配信上公布的「${script.item.name}」不见了，你在 LINE 上向${userName}求救。`,
    });
    return event;
}

// ── 进度 ───────────────────────────────────────────

export function isInvestigationDone(event: BirthdayEvent): boolean {
    return BIRTHDAY_INVESTIGATION_STEPS.every(step => Boolean(event.steps[step]));
}

/** 别的 App 里完成了调查：PC拝見打开线索文件、看了主页掲示板、待機所赢了一局。 */
export function notifyBirthdayProgress(characterId: string, step: Extract<BirthdayStepId, "pc" | "bbs" | "standby">): BirthdayEvent | null {
    const event = loadActiveBirthdayEvent(characterId);
    if (!event || event.steps[step]) return null;
    if (step === "bbs" && !loadHomepage(characterId)?.posts.some(post => post.id === `event_${event.id}_bbs`)) return null;
    return updateBirthdayEvent(characterId, event.id, current => ({ ...current, steps: { ...current.steps, [step]: new Date().toISOString() } }));
}

export function chooseBirthdayGate(characterId: string, choice: number): BirthdayEvent | null {
    const event = loadActiveBirthdayEvent(characterId);
    if (!event || !isInvestigationDone(event)) return null;
    return updateBirthdayEvent(characterId, event.id, current => ({
        ...current,
        choice,
        steps: { ...current.steps, gate: current.steps.gate ?? new Date().toISOString() },
    }));
}

// ── 通关 ───────────────────────────────────────────

/** 取回东西：生成生日卡（1 次调用），发奖励。 */
export async function finishBirthdayEvent(characterId: string): Promise<BirthdayEvent> {
    const event = loadActiveBirthdayEvent(characterId);
    if (!event) throw new Error("没有进行中的生日事件。");
    if (!isInvestigationDone(event) || event.choice === undefined) throw new Error("还有没查完的地方。");
    const character = findCharacter(characterId);
    const name = character?.name ?? "TA";
    const userName = resolveTaskUserName(characterId);
    const { script } = event;
    const choice = script.gate.choices[event.choice] ?? script.gate.choices[0];
    const instruction = [
        "【任务：生日事件·生日卡】",
        `今天是你的生日。你准备公布的「${script.item.name}」不见了，${userName}帮你一路找了回来：`,
        `- 查了你的电脑，发现「${script.pc.fileName}」：${script.pc.found}`,
        `- 在你主页的掲示板看到「${script.bbs.post}」`,
        `- 在配信待機所赢了抢频道权，问出：${script.standby.line}`,
        `- 穿过门到了「${script.gate.place}」，遇到${script.gate.speaker}，${userName}选了「${choice.label}」：${choice.result}`,
        "现在东西拿回来了。写一张生日卡给帮了你的" + userName + "（今天是你的生日，但卡是你写给 TA 的谢意），3~5 行，每行短一点，要提到这次冒险里的具体细节，用你平时说话的语言。",
        '只输出一个 JSON 对象：{"card": "卡片正文，用 \\n 换行"}',
    ].join("\n");
    const { raw } = await runCharacterTask({ characterId, appTags: TAGS, label: LABEL, instruction });
    const data = parseJsonObject<{ card?: unknown }>(raw);
    const cardText = (asText(data?.card, 300) || (data ? "" : raw.trim().slice(0, 300))).replace(/\\n/g, "\n");
    if (!cardText) throw new Error("生日卡没写好，再试一次吧。");
    const now = new Date().toISOString();
    const local = characterLocalNow(characterId);
    const label = `${local.getMonth() + 1}/${local.getDate()} ${script.title}`;
    const yumeIds = [
        addYumeKeepsake({
            characterId,
            name: script.item.name,
            emoji: script.item.emoji,
            category: "moment",
            description: script.finale.line || script.item.reveal,
            comment: script.item.reveal || undefined,
            sourceKind: "birthday",
            sourceLabel: label,
            sourceAt: now,
            dedupeKey: `birthday_${event.id}_item`,
        })?.id,
        addYumeKeepsake({
            characterId,
            name: "誕生日カード",
            emoji: "💌",
            category: "gift",
            description: cardText,
            sourceKind: "birthday",
            sourceLabel: label,
            sourceAt: now,
            dedupeKey: `birthday_${event.id}_card`,
        })?.id,
    ].filter((id): id is string => Boolean(id));
    const outfit = script.outfit
        ? unlockOutfit({ characterId, name: script.outfit.name, description: script.outfit.description, source: script.title })
        : null;
    const saved = updateBirthdayEvent(characterId, event.id, current => ({
        ...current,
        status: "cleared",
        clearedAt: now,
        card: { text: cardText, at: now },
        steps: { ...current.steps, finale: now },
        rewards: { yumeItemIds: yumeIds, outfitId: outfit?.id },
    })) ?? event;
    recordFanEvent({
        characterId,
        feature: "birthday",
        label: LABEL,
        summary: `今天是你的生日。${userName}帮你查了电脑、主页和配信待機所，穿过门（选了「${choice.label}」），把不见了的「${script.item.name}」找了回来。你写了一张生日卡给 TA：「${cardText.split("\n")[0]}」`,
    });
    void postFanCard({
        characterId,
        feature: "birthday",
        title: `🎉 ${script.title} 通关`,
        body: script.finale.line || `${script.item.name}、取り戻した`,
        footer: "看看生日卡",
        appId: "birthday",
        launch: { characterId },
        historyText: `[生日事件通关] ${userName}帮我把「${script.item.name}」找回来了，我还写了一张生日卡给 TA。今晚想一直聊这次冒险。`,
        followUp: true,
    });
    void requestHomepageEventUpdate(characterId, `生日事件：${userName}帮你把「${script.item.name}」找回来了`);
    return saved;
}

export function birthdayHistory(characterId: string): BirthdayEvent[] {
    return loadBirthdayEvents(characterId).filter(event => event.status === "cleared");
}

