/**
 * 角色主页的生成与更新：开设、改资料、掲示板回帖、朋友来留言。
 * 每一步都只调用一次模型，结果写回 homepage-storage，同时记进角色的短期记忆。
 */
import { loadCharacters } from "../character-storage";
import { asColor, asText, cleanShortText, findCharacter, parseJsonObject, runCharacterTask } from "../character-task";
import { loadChatContacts } from "../chat-storage";
import { postFanCard } from "../fan-card";
import { recordFanEvent } from "../fan-events";
import { loadApiConfigs, loadBindingConfig, resolveBinding, resolveUserIdentity } from "../settings-storage";
import {
    DEFAULT_LABELS,
    DEFAULT_THEME,
    isKiriban,
    loadHomepage,
    makeId,
    saveHomepage,
    updateHomepage,
    type CharacterHomepage,
    type HomepageField,
    type HomepageLabels,
    type HomepagePost,
    type HomepageTheme,
} from "./homepage-storage";
import { addYumeKeepsake } from "../yume/yume-engine";
import { isWorldlineConflict } from "../worldline/worldline-storage";

const TAGS = ["homepage"];

function parseFields(value: unknown): HomepageField[] {
    if (!Array.isArray(value)) return [];
    return value
        .map(item => (item && typeof item === "object" ? item as Record<string, unknown> : null))
        .filter(Boolean)
        .map(item => ({ label: asText(item!.label, 20), value: asText(item!.value, 120) }))
        .filter(field => field.label && field.value)
        .slice(0, 9);
}

function parseTheme(value: unknown): HomepageTheme {
    const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const motif = Array.from(asText(raw.motif, 12).replace(/\s+/g, "")).slice(0, 4).join("") || DEFAULT_THEME.motif;
    return {
        motif,
        background: asColor(raw.background, DEFAULT_THEME.background),
        titleFrom: asColor(raw.titleFrom, DEFAULT_THEME.titleFrom),
        titleTo: asColor(raw.titleTo, DEFAULT_THEME.titleTo),
        bandBg: asColor(raw.bandBg, DEFAULT_THEME.bandBg),
        bandColor: asColor(raw.bandColor, DEFAULT_THEME.bandColor),
        linkColor: asColor(raw.linkColor, DEFAULT_THEME.linkColor),
    };
}

function parseLabels(value: unknown): HomepageLabels {
    const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const visitor = asText(raw.visitor, 40);
    return {
        profile: asText(raw.profile, 16) || DEFAULT_LABELS.profile,
        bbs: asText(raw.bbs, 16) || DEFAULT_LABELS.bbs,
        log: asText(raw.log, 16) || DEFAULT_LABELS.log,
        visitor: visitor.includes("{n}") ? visitor : DEFAULT_LABELS.visitor,
    };
}

function userNameFor(characterId: string): string {
    return resolveUserIdentity(characterId, "chat")?.name?.trim() || "用户";
}

function describeFields(fields: HomepageField[]): string {
    return fields.map(field => `${field.label}：${field.value}`).join(" / ");
}

const CREATE_INSTRUCTION = `【任务：做你自己的个人主页】
你要做一个 2000 年代（平成）风格的个人主页，像以前大家自己搭的那种网站，名字一般叫「〇〇の間」「〇〇の部屋」之类。
按你的人设、喜好和最近的生活来写。页面上的文字都用你平时说话的语言（日语角色就用日语）。
只输出一个 JSON 对象，不要输出别的内容：
{
  "title": "主页名字",
  "tagline": "欢迎横幅上滚动的一句话（30 字以内，可以带 ★☆ 之类的符号）",
  "theme": {
    "motif": "铺满背景的 1~2 个 emoji，选和你有关的东西",
    "background": "#rrggbb，背景色，偏暗",
    "titleFrom": "#rrggbb，标题渐变起点色",
    "titleTo": "#rrggbb，标题渐变终点色",
    "bandBg": "#rrggbb，欢迎横幅底色",
    "bandColor": "#rrggbb，欢迎横幅文字色",
    "linkColor": "#rrggbb，链接色（要在背景上看得清）"
  },
  "fields": [
    {"label": "生日", "value": "…"},
    {"label": "喜欢的地方", "value": "…"},
    {"label": "最近在迷", "value": "…"},
    {"label": "出没地点", "value": "…"},
    {"label": "座右铭", "value": "…"}
  ],
  "labels": {
    "profile": "资料页的链接名",
    "bbs": "留言板的链接名",
    "log": "更新履历的标题",
    "visitor": "访客计数那句话，用 {n} 代表人数，比如「あなたは {n} 人目の訪問者です」"
  },
  "log": "更新履历的第一条，比如「开设了主页」"
}
fields 写 5~7 项：上面的项目名换成你的语言（比如日语写 誕生日 / 好きな所 / マイブーム / 居場所 / 座右の銘），也可以加你自己想写的项目。
内容要具体、有你的味道，可以皮一点；设定里写明的事实别写错。`;

/** 开设主页：生成主题、标题和资料。 */
export async function createHomepage(characterId: string): Promise<CharacterHomepage> {
    const { raw, character } = await runCharacterTask({ characterId, appTags: TAGS, label: "主页", instruction: CREATE_INSTRUCTION });
    const data = parseJsonObject(raw);
    if (!data) throw new Error("模型没有按格式返回主页内容，再试一次吧。");
    const fields = parseFields(data.fields);
    if (fields.length === 0) throw new Error("模型返回的主页资料是空的，再试一次吧。");
    const now = new Date().toISOString();
    const title = asText(data.title, 30) || `${character.name}の間`;
    const page: CharacterHomepage = {
        characterId,
        title,
        tagline: asText(data.tagline, 60) || `★☆ ようこそ${title}へ ☆★`,
        theme: parseTheme(data.theme),
        labels: parseLabels(data.labels),
        fields,
        posts: [],
        logs: [{ id: makeId("log"), at: now, text: asText(data.log, 40) || "ホームページを開設しました" }],
        counter: Math.floor(Math.random() * 300) + 1,
        frequency: "weekly",
        notifyOnUpdate: true,
        friendPosts: true,
        createdAt: now,
        updatedAt: now,
    };
    saveHomepage(page);
    recordFanEvent({ characterId, feature: "homepage", label: "主页", summary: `你开设了自己的个人主页「${title}」。资料：${describeFields(fields)}` });
    return page;
}

/** 只换样式（主题配色、背景花纹、横幅文字），资料不动。 */
export async function regenerateHomepageTheme(characterId: string): Promise<CharacterHomepage | null> {
    const current = loadHomepage(characterId);
    if (!current) return null;
    const { raw } = await runCharacterTask({
        characterId,
        appTags: TAGS,
        label: "主页",
        includeRecent: false,
        instruction: `${CREATE_INSTRUCTION}\n\n（这次只是给现在的主页「${current.title}」换个样式：title 可以保留，fields 照抄现在的：${JSON.stringify(current.fields.map(({ label, value }) => ({ label, value })))}）`,
    });
    const data = parseJsonObject(raw);
    if (!data) throw new Error("模型没有按格式返回，再试一次吧。");
    return updateHomepage(characterId, page => ({
        ...page,
        title: asText(data.title, 30) || page.title,
        tagline: asText(data.tagline, 60) || page.tagline,
        theme: parseTheme(data.theme),
        labels: data.labels ? parseLabels(data.labels) : page.labels,
    }));
}

export type HomepageUpdateOptions = {
    /** 更新的契机（比如「生日」「换了新衣装」），由其他功能传入 */
    reason?: string;
    /** 自动更新（不是用户点的）：会按设置去 LINE 叫用户来看 */
    auto?: boolean;
};

/** 更新资料：让角色改 1~3 项，标出改动，记履历。 */
export async function updateHomepageContent(characterId: string, options: HomepageUpdateOptions = {}): Promise<CharacterHomepage | null> {
    const current = loadHomepage(characterId);
    if (!current) return null;
    const instruction = `【任务：更新你的个人主页「${current.title}」】
现在主页上的资料是：
${JSON.stringify(current.fields.map(({ label, value }) => ({ label, value })), null, 1)}
${options.reason ? `这次更新的契机：${options.reason}` : "按你最近的生活和心情来改（可以参考最近的聊天和发生的事）。"}
只改 1~3 项（可以改值，也可以加一项新的），其他保持原样，项目名和语言都不要变。只输出一个 JSON 对象：
{"fields":[完整的资料列表，格式同上],"log":"更新履历里的一句话（用主页上的语言，20 字以内）","note":"一句话说明这次改了什么（中文）"}`;
    const { raw, character, userName } = await runCharacterTask({ characterId, appTags: TAGS, label: "主页", instruction });
    const data = parseJsonObject(raw);
    const nextFields = data ? parseFields(data.fields) : [];
    if (!data || nextFields.length === 0) throw new Error("模型没有按格式返回更新内容，再试一次吧。");

    const now = new Date().toISOString();
    const previousByLabel = new Map(current.fields.map(field => [field.label, field]));
    const changed: string[] = [];
    const merged = nextFields.map(field => {
        const before = previousByLabel.get(field.label);
        if (!before) {
            changed.push(`新增「${field.label}」：${field.value}`);
            return { ...field, changedAt: now };
        }
        if (before.value !== field.value) {
            changed.push(`「${field.label}」${before.value} → ${field.value}`);
            return { ...field, previous: before.value, changedAt: now };
        }
        return { ...before };
    });
    if (changed.length === 0) {
        // 模型原样抄回来了：只记一下检查时间，不写履历、不去打扰用户
        return saveHomepage({ ...current, updatedAt: now });
    }
    const logText = asText(data.log, 40) || "プロフィールを更新しました";
    const note = asText(data.note, 120) || changed.join("；");
    const saved = saveHomepage({
        ...current,
        fields: merged,
        logs: [{ id: makeId("log"), at: now, text: logText }, ...current.logs].slice(0, 30),
        updatedAt: now,
    });
    recordFanEvent({ characterId, feature: "homepage", label: "主页", summary: `你更新了自己的主页「${current.title}」：${changed.join("；")}` });

    if (options.auto && current.notifyOnUpdate) {
        const firstChange = merged.find(field => field.changedAt === now);
        await postFanCard({
            characterId,
            feature: "homepage",
            title: `${character.name} 更新了主页`,
            body: firstChange ? `${firstChange.label}：${firstChange.value}` : logText,
            footer: `去「${current.title}」看看`,
            appId: "homepage",
            launch: { characterId, page: "profile" },
            historyText: `[主页更新] 我刚更新了自己的主页「${current.title}」：${note}。想叫${userName}去看看。`,
            followUp: true,
        });
    }
    if (options.auto && current.friendPosts && Math.random() < 0.5) {
        void addFriendPost(characterId).catch(error => console.warn("[homepage] friend post failed", error));
    }
    return saved;
}

function recentPostsText(page: CharacterHomepage, limit = 4): string {
    return page.posts
        .slice(0, limit)
        .map(post => `- ${post.authorName}：${post.body}${post.reply ? `（你回：${post.reply.body}）` : ""}`)
        .join("\n");
}

async function generateOwnerReply(page: CharacterHomepage, post: HomepagePost): Promise<string> {
    const kiriban = /キリ番|kiriban|踩到/.test(post.body) && isKiriban(page.counter) ? `（对方踩到了キリ番 ${page.counter}）` : "";
    const instruction = `【任务：回复你主页掲示板上的留言】
你的个人主页「${page.title}」的掲示板上，${post.authorName} 留言：「${post.body}」${kiriban}
最近的留言：
${recentPostsText(page) || "（还没有别的留言）"}
用站长（管理人）的身份回一句，1~2 句话，像你平时说话，可以接梗。用主页上的语言。只输出回复内容本身。`;
    const { raw } = await runCharacterTask({ characterId: page.characterId, appTags: TAGS, label: "主页", instruction });
    return cleanShortText(raw, 160);
}

/** 用户在掲示板留言：先存留言，再让主人回帖。 */
export async function postToHomepageBbs(characterId: string, input: { authorName?: string; body: string }): Promise<CharacterHomepage | null> {
    const current = loadHomepage(characterId);
    const body = input.body.trim();
    if (!current || !body) return current;
    const userName = input.authorName?.trim() || userNameFor(characterId);
    const post: HomepagePost = {
        id: makeId("post"),
        number: (current.posts[0]?.number ?? 0) + 1,
        authorType: "user",
        authorName: userName,
        body: body.slice(0, 400),
        createdAt: new Date().toISOString(),
        replyPending: true,
    };
    saveHomepage({ ...current, posts: [post, ...current.posts].slice(0, 120) });
    try {
        const reply = await generateOwnerReply(loadHomepage(characterId) ?? current, post);
        const saved = updateHomepage(characterId, page => ({
            ...page,
            posts: page.posts.map(item => item.id === post.id
                ? { ...item, replyPending: false, reply: reply ? { body: reply, createdAt: new Date().toISOString() } : undefined }
                : item),
        }));
        recordFanEvent({
            characterId,
            feature: "homepage",
            label: "主页",
            summary: `${userName}在你的主页「${current.title}」掲示板留言：「${post.body}」${reply ? `；你回复：「${reply}」` : ""}`,
        });
        // 报告踩到キリ番 → 回忆仓库里多一座奖杯
        const kiriban = post.body.match(/キリ番\s*(\d{2,})/);
        if (kiriban) {
            const day = new Date();
            addYumeKeepsake({
                characterId,
                name: `キリ番${kiriban[1]}のトロフィー`,
                emoji: "🏆",
                category: "moment",
                description: reply || "キリ番、おめでとう。",
                sourceKind: "homepage",
                sourceLabel: `${day.getMonth() + 1}/${day.getDate()} ${current.title}`,
                sourceAt: post.createdAt,
                quote: `${userName}：${post.body}`,
                dedupeKey: `kiriban_${kiriban[1]}`,
            });
        }
        return saved;
    } catch (error) {
        updateHomepage(characterId, page => ({
            ...page,
            posts: page.posts.map(item => item.id === post.id ? { ...item, replyPending: false } : item),
        }));
        throw error;
    }
}

/** 角色自己能用的 API 绑定（没绑就不让 TA 来留言，免得报错） */
function canRun(characterId: string): boolean {
    const slot = resolveBinding(loadBindingConfig(), characterId, "chat");
    return Boolean(slot.apiConfigId && loadApiConfigs().some(config => config.id === slot.apiConfigId));
}

/** 随机挑一个你的好友角色，去主人的掲示板留一句言，主人再回帖。 */
export async function addFriendPost(ownerId: string, friendId?: string): Promise<CharacterHomepage | null> {
    const page = loadHomepage(ownerId);
    const owner = findCharacter(ownerId);
    if (!page || !owner) return null;
    const contactIds = new Set(loadChatContacts().map(contact => contact.characterId));
    const candidates = loadCharacters().filter(character =>
        character.id !== ownerId && contactIds.has(character.id) && canRun(character.id) && !isWorldlineConflict(ownerId, character.id));
    const friend = friendId ? candidates.find(character => character.id === friendId) : candidates[Math.floor(Math.random() * candidates.length)];
    if (!friend) return null;

    const latest = page.logs[0]?.text || "";
    const { raw } = await runCharacterTask({
        characterId: friend.id,
        appTags: TAGS,
        label: "主页留言",
        instruction: `【任务：去${owner.name}的个人主页留言】
你逛到了${owner.name}的个人主页「${page.title}」。最近一条更新：「${latest}」。资料里写着：${describeFields(page.fields)}
在掲示板留一句言（1~2 句，像你平时说话，可以打招呼、吐槽或接梗）。只输出留言内容本身。`,
    });
    const body = cleanShortText(raw, 160);
    if (!body) return null;
    const post: HomepagePost = {
        id: makeId("post"),
        number: (page.posts[0]?.number ?? 0) + 1,
        authorType: "character",
        authorId: friend.id,
        authorName: friend.name,
        body,
        createdAt: new Date().toISOString(),
        replyPending: true,
    };
    saveHomepage({ ...page, posts: [post, ...page.posts].slice(0, 120) });
    recordFanEvent({ characterId: friend.id, feature: "homepage", label: "主页", summary: `你在${owner.name}的主页「${page.title}」掲示板留言：「${body}」` });

    let reply = "";
    try {
        reply = await generateOwnerReply(loadHomepage(ownerId) ?? page, post);
    } catch (error) {
        console.warn("[homepage] owner reply failed", error);
    }
    recordFanEvent({ characterId: ownerId, feature: "homepage", label: "主页", summary: `${friend.name}在你的主页掲示板留言：「${body}」${reply ? `；你回复：「${reply}」` : ""}` });
    return updateHomepage(ownerId, current => ({
        ...current,
        posts: current.posts.map(item => item.id === post.id
            ? { ...item, replyPending: false, reply: reply ? { body: reply, createdAt: new Date().toISOString() } : undefined }
            : item),
    }));
}

/** 用户打开主页时记一次访问：自己 +1，再加上「其他访客」（离上次越久越多）。 */
export function registerHomepageVisit(characterId: string): { counter: number; kiriban: boolean } | null {
    let result: { counter: number; kiriban: boolean } | null = null;
    updateHomepage(characterId, page => {
        const hours = page.lastVisitAt ? (Date.now() - new Date(page.lastVisitAt).getTime()) / 3_600_000 : 0;
        const others = hours > 0.2 ? Math.floor(Math.random() * Math.min(12, hours)) : 0;
        const counter = page.counter + 1 + others;
        result = { counter, kiriban: isKiriban(counter) };
        return { ...page, counter, lastVisitAt: new Date().toISOString() };
    });
    return result;
}

export function getHomepageUserName(characterId: string): string {
    return userNameFor(characterId);
}
