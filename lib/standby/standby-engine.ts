/**
 * 配信待機所：和各种不同版本的 TA 抢频道权。
 *
 * - 召集对手：调用一次模型，按人设想出 7 个不同的 TA（台词一次性生成好存起来）。
 * - 每局的反应时间纯前端算，不花 token：以用户最近几局的中位数为基准，按每个版本的速度类型浮动。
 * - 赢了以后问「情報」：调用一次模型，由排第二的那个 TA 说一件平时不说的事。
 * - 战绩、情報写进角色的短期记忆；可以去 LINE 炫耀。
 */
import {
    asColor,
    asText,
    cleanShortText,
    findCharacter,
    parseJsonObject,
    resolveTaskUserName,
    runCharacterTask,
} from "../character-task";
import { postFanCard } from "../fan-card";
import { recordFanEvent } from "../fan-events";
import { addYumeKeepsake } from "../yume/yume-engine";
import { unlockOutfit } from "../wardrobe/wardrobe-storage";
import {
    STANDBY_SPEEDS,
    emptyStandbyRecord,
    formatSeconds,
    loadStandbyRecord,
    loadStandbySettings,
    makeStandbyId,
    saveStandbyRecord,
    updateStandbyRecord,
    type StandbyInfo,
    type StandbyRecord,
    type StandbySession,
    type StandbySettings,
    type StandbySpeed,
    type StandbyVariant,
} from "./standby-storage";

const TAGS = ["standby"];
const LABEL = "配信待機所";
const FALLBACK_COLORS = ["#8C4664", "#FF8C9B", "#FAC31E", "#64C8F0", "#A58CDC", "#6EB487", "#5A5FAA", "#C9E83C"];
const FALLBACK_EMOJI = ["🎮", "🔥", "🌙", "⚡", "🎧", "🛹", "🌀", "⭐"];
const GAME_RULE = "「配信待機所」是一个抢频道权的小游戏：大家盯着「ライブ開始」按钮，「！」在随机几秒后出现，最先按下的人拿到频道开播，提前按算フライング。";

// ── 召集对手 ───────────────────────────────────────

function rosterInstruction(name: string, userName: string, previous: string[]): string {
    return [
        "【任务：召集配信待機所的对手】",
        GAME_RULE,
        `这次和${userName}抢频道的对手，全是不同版本的你自己：过去的你、平行世界的你、穿着别的衣装的你、某种状态下的你……`,
        "按你的人设、经历、世界书设定和最近发生的事，想 7 个不同的「你」：",
        `- 第 1 个就是现在的你本人（名字用「いつもの${name}」这类叫法）。`,
        "- 另外 6 个彼此差别要大，一眼能看出是哪种你，名字像「1年目の〇〇」「部屋着の〇〇」「冒険家の〇〇」这样，12 字以内。",
        "- 台词都用对应版本的口吻，用你平时说话的语言。",
        previous.length ? `- 上次召集过：${previous.join("、")}。这次尽量换些新面孔。` : "",
        "只输出一个 JSON 对象，不要输出别的内容：",
        "{",
        '  "variants": [',
        "    {",
        '      "name": "名字",',
        '      "tag": "一句话说明是哪种你（16 字以内）",',
        '      "emoji": "一个代表这个版本的 emoji",',
        '      "color": "#rrggbb，这个版本的代表色",',
        '      "speed": "fast / normal / slow / moody / jumpy 选一个：fast 手快，normal 普通，slow 慢吞吞，moody 全看心情，jumpy 急性子、偶尔抢跑",',
        `      "trash": "开局前对${userName}说的一句垃圾话（20 字以内）",`,
        `      "win": ["赢了以后嘲讽${userName}的话，2~3 句，每句 25 字以内"],`,
        `      "lose": "输给${userName}以后不甘心的一句，并答应说一件平时不说的事（25 字以内）",`,
        `      "rematch": "输了以后过一阵发 LINE 约${userName}再战的一句（25 字以内）"`,
        "    }",
        "  ]",
        "}",
    ].filter(Boolean).join("\n");
}

function firstGrapheme(text: string): string {
    const trimmed = text.trim();
    if (!trimmed) return "";
    const Segmenter = (Intl as unknown as { Segmenter?: new (locale?: string, options?: { granularity: string }) => { segment(input: string): Iterable<{ segment: string }> } }).Segmenter;
    if (Segmenter) {
        for (const part of new Segmenter(undefined, { granularity: "grapheme" }).segment(trimmed)) return part.segment;
    }
    return Array.from(trimmed).slice(0, 2).join("");
}

function normalizeVariant(value: unknown, index: number): StandbyVariant | null {
    if (!value || typeof value !== "object") return null;
    const item = value as Record<string, unknown>;
    const name = asText(item.name, 16);
    if (!name) return null;
    const speed = STANDBY_SPEEDS.includes(item.speed as StandbySpeed)
        ? item.speed as StandbySpeed
        : (["normal", "fast", "slow", "moody", "jumpy"] as StandbySpeed[])[index % 5];
    const win = (Array.isArray(item.win) ? item.win : [item.win])
        .map(line => asText(line, 60))
        .filter(Boolean)
        .slice(0, 4);
    return {
        id: makeStandbyId("v"),
        name,
        tag: asText(item.tag, 30),
        emoji: firstGrapheme(asText(item.emoji, 16)) || FALLBACK_EMOJI[index % FALLBACK_EMOJI.length],
        color: asColor(item.color, FALLBACK_COLORS[index % FALLBACK_COLORS.length]),
        speed,
        trash: asText(item.trash, 40),
        win: win.length ? win : ["お先に〜"],
        lose: asText(item.lose, 60),
        rematch: asText(item.rematch, 60),
        enabled: true,
    };
}

/** 手快、急性子各最多两个，免得一桌全是快手、怎么都赢不了。 */
function balanceSpeeds(variants: StandbyVariant[]): StandbyVariant[] {
    const count: Partial<Record<StandbySpeed, number>> = {};
    return variants.map(variant => {
        const used = (count[variant.speed] ?? 0) + 1;
        count[variant.speed] = used;
        if ((variant.speed === "fast" || variant.speed === "jumpy") && used > 2) return { ...variant, speed: "normal" };
        return variant;
    });
}

export async function summonStandbyVariants(characterId: string): Promise<StandbyRecord> {
    const character = findCharacter(characterId);
    if (!character) throw new Error("找不到这个角色。");
    const existing = loadStandbyRecord(characterId);
    const userName = resolveTaskUserName(characterId);
    const { raw } = await runCharacterTask({
        characterId,
        appTags: TAGS,
        label: LABEL,
        instruction: rosterInstruction(character.name, userName, existing?.variants.map(variant => variant.name) ?? []),
    });
    const data = parseJsonObject<{ variants?: unknown }>(raw);
    const list = Array.isArray(data?.variants) ? data.variants as unknown[] : [];
    const variants = balanceSpeeds(
        list.map(normalizeVariant).filter((variant): variant is StandbyVariant => Boolean(variant)).slice(0, 8),
    );
    if (variants.length < 3) throw new Error("没召集齐对手（模型返回的格式不对），再试一次吧。");
    const record = existing
        ? { ...existing, variants, rematch: null }
        : emptyStandbyRecord(characterId, variants);
    return saveStandbyRecord(record);
}

// ── 一局 ───────────────────────────────────────────

export type PlannedRival = {
    variantId: string;
    /** 「！」出现后多少毫秒按下；null = 抢跑 */
    ms: number | null;
    /** 抢跑时，等待开始后多少毫秒按下 */
    falseStartAt?: number;
};

export type StandbyRoundPlan = {
    /** 等多久出「！」 */
    waitMs: number;
    /** 这局对手速度的基准（用户最近的中位数） */
    ref: number;
    /** 连败后放水了 */
    mercy: boolean;
    rivals: PlannedRival[];
};

const DEFAULT_REF_MS = 330;
const MERCY_FACTOR = 1.12;

/** 对手速度的基准：用户最近几局反应时间的中位数；局数少时往默认值靠。 */
export function referenceMs(record: StandbyRecord): number {
    const valid = record.recent.filter(ms => ms >= 80 && ms <= 1500).sort((a, b) => a - b);
    if (valid.length === 0) return DEFAULT_REF_MS;
    const median = valid[Math.floor(valid.length / 2)];
    const weight = Math.min(1, valid.length / 4);
    return Math.round(Math.min(600, Math.max(200, DEFAULT_REF_MS * (1 - weight) + median * weight)));
}

function gauss(mean: number, sd: number): number {
    let u = 0;
    let v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** 相对基准的倍数。和用户水平相当时，7 个对手全上大约三成胜率。 */
function speedFactor(speed: StandbySpeed): number {
    switch (speed) {
        case "fast": return gauss(0.97, 0.06);
        case "slow": return gauss(1.25, 0.1);
        case "moody": return 0.85 + Math.random() * 0.85;
        case "jumpy": return gauss(1.0, 0.07);
        default: return gauss(1.07, 0.08);
    }
}

export function planStandbyRound(record: StandbyRecord, settings: StandbySettings = loadStandbySettings()): StandbyRoundPlan {
    const ref = referenceMs(record);
    const mercy = settings.mercy && record.streak >= 5;
    const factor = mercy ? MERCY_FACTOR : 1;
    const waitMs = Math.round(1500 + Math.random() * 3500);
    const rivals = record.variants.filter(variant => variant.enabled).map((variant): PlannedRival => {
        if (variant.speed === "jumpy" && Math.random() < 0.12) {
            return { variantId: variant.id, ms: null, falseStartAt: Math.round(400 + Math.random() * Math.max(200, waitMs - 700)) };
        }
        return { variantId: variant.id, ms: Math.round(Math.max(150, ref * speedFactor(variant.speed) * factor)) };
    });
    return { waitMs, ref, mercy, rivals };
}

export type StandbyRankEntry = {
    key: string;
    name: string;
    ms: number | null;
    falseStart: boolean;
    isUser: boolean;
};

export type StandbyOutcome = {
    win: boolean;
    /** "user"、对手的 id；没人按（全员抢跑）时为 null */
    winnerId: string | null;
    userMs: number | null;
    userFalseStart: boolean;
    ranking: StandbyRankEntry[];
    /** 用户赢了时，排第二的那个版本（负责说情報） */
    runnerUpId: string | null;
    /** 用户赢了时，被赢过的版本 */
    beatIds: string[];
    mercy: boolean;
};

/** 按计划和用户的按键结果排名。用户 ms 为 null 且没抢跑 = 没按。 */
export function resolveStandbyRound(
    record: StandbyRecord,
    plan: StandbyRoundPlan,
    user: { ms: number | null; falseStart: boolean },
    userName: string,
): StandbyOutcome {
    const names = new Map(record.variants.map(variant => [variant.id, variant.name]));
    const rivals: StandbyRankEntry[] = plan.rivals.map(rival => ({
        key: rival.variantId,
        name: names.get(rival.variantId) ?? "?",
        ms: rival.ms,
        falseStart: rival.ms === null,
        isUser: false,
    }));
    const me: StandbyRankEntry = {
        key: "user",
        name: userName,
        ms: user.falseStart ? null : user.ms,
        falseStart: user.falseStart,
        isUser: true,
    };
    const all = [...rivals, me];
    const pressed = all.filter(entry => entry.ms !== null).sort((a, b) => (a.ms as number) - (b.ms as number));
    const others = all.filter(entry => entry.ms === null);
    const winner = pressed[0] ?? null;
    const win = winner?.isUser === true;
    const runnerUp = win ? pressed.find(entry => !entry.isUser) ?? rivals[0] ?? null : null;
    return {
        win,
        winnerId: winner?.key ?? null,
        userMs: me.ms,
        userFalseStart: user.falseStart,
        ranking: [...pressed, ...others],
        runnerUpId: runnerUp?.key ?? null,
        beatIds: win ? rivals.map(entry => entry.key) : [],
        mercy: plan.mercy,
    };
}

const SESSION_GAP_MS = 30 * 60_000;

/** 结算一局：战绩、反应时间、短期记忆里的汇总（一次进待機所只占一条），赢了可能约再战。 */
/** 待機所累计赢这么多次，衣装柜里解锁一套衣装 */
export const STANDBY_CHAMPION_WINS = 10;

export function finishStandbyRound(characterId: string, outcome: StandbyOutcome): StandbyRecord | null {
    const userName = resolveTaskUserName(characterId);
    const settings = loadStandbySettings();
    const validMs = !outcome.userFalseStart && outcome.userMs !== null ? outcome.userMs : null;
    const record = updateStandbyRecord(characterId, current => {
        const now = new Date();
        const nowIso = now.toISOString();
        const previous = current.session;
        const fresh = !previous || now.getTime() - new Date(previous.updatedAt).getTime() > SESSION_GAP_MS;
        const session: StandbySession = fresh
            ? { eventId: makeStandbyId("fan_standby"), startedAt: nowIso, updatedAt: nowIso, wins: 0, losses: 0, rivalWins: {} }
            : { ...previous, rivalWins: { ...previous.rivalWins } };
        session.updatedAt = nowIso;
        if (outcome.win) session.wins += 1;
        else session.losses += 1;
        if (!outcome.win && outcome.winnerId && outcome.winnerId !== "user") {
            session.rivalWins[outcome.winnerId] = (session.rivalWins[outcome.winnerId] || 0) + 1;
        }
        if (validMs !== null) session.best = Math.min(session.best ?? Number.POSITIVE_INFINITY, validMs);

        let rematch = current.rematch ?? null;
        if (outcome.win && settings.rematch && !rematch && outcome.runnerUpId && Math.random() < 0.5) {
            rematch = {
                dueAt: new Date(now.getTime() + (40 + Math.random() * 80) * 60_000).toISOString(),
                variantId: outcome.runnerUpId,
            };
        }
        return {
            ...current,
            wins: current.wins + (outcome.win ? 1 : 0),
            losses: current.losses + (outcome.win ? 0 : 1),
            dayWins: current.dayWins + (outcome.win ? 1 : 0),
            dayLosses: current.dayLosses + (outcome.win ? 0 : 1),
            streak: outcome.win ? 0 : current.streak + 1,
            best: validMs !== null ? Math.min(current.best ?? Number.POSITIVE_INFINITY, validMs) : current.best,
            recent: validMs !== null ? [...current.recent, validMs].slice(-10) : current.recent,
            session,
            rematch,
        };
    });
    if (record?.session) writeSessionMemory(record, record.session, userName);
    // 第一次赢 → 回忆仓库里放一个「初勝利のコントローラー」
    if (record && outcome.win && record.wins === 1) {
        const loser = record.variants.find(variant => variant.id === outcome.runnerUpId);
        const day = new Date();
        addYumeKeepsake({
            characterId,
            name: "初勝利のコントローラー",
            emoji: "🎮",
            category: "moment",
            description: loser?.lose || `${userName}が初めて勝った日。`,
            sourceKind: "standby",
            sourceLabel: `${day.getMonth() + 1}/${day.getDate()} 配信待機所`,
            sourceAt: day.toISOString(),
            quote: outcome.userMs !== null ? `${formatSeconds(outcome.userMs)} 秒で ${outcome.beatIds.length} 人に勝った` : undefined,
            dedupeKey: "standby_first_win",
        });
    }
    // 累计赢 10 次 → 衣装柜里解锁一套「待機所チャンピオン」（立绘由用户上传）
    if (record && outcome.win && record.wins === STANDBY_CHAMPION_WINS) {
        unlockOutfit({
            characterId,
            name: "待機所チャンピオン",
            description: `配信待機所の${STANDBY_CHAMPION_WINS}勝記念。チャンピオンベルトを肩にかけている。`,
            source: `配信待機所 ${STANDBY_CHAMPION_WINS} 胜`,
            parts: [{ label: "ベルト", onLabel: "かける", offLabel: "はずす" }],
        });
    }
    return record;
}

function writeSessionMemory(record: StandbyRecord, session: StandbySession, userName: string): void {
    const names = record.variants.filter(variant => variant.enabled).map(variant => variant.name);
    const shown = `${names.slice(0, 6).join("、")}${names.length > 6 ? " 等" : ""}`;
    const top = Object.entries(session.rivalWins).sort((a, b) => b[1] - a[1])[0];
    const topName = top ? record.variants.find(variant => variant.id === top[0])?.name : "";
    const summary = [
        `${userName}和各种不同版本的你（${shown}）在配信待機所抢频道权：${userName} ${session.wins} 胜 ${session.losses} 败`,
        session.best ? `，最快 ${formatSeconds(session.best)} 秒` : "",
        "。",
        top && topName ? `赢${userName}最多的是「${topName}」（${top[1]} 次）。` : "",
    ].join("");
    recordFanEvent({ id: session.eventId, characterId: record.characterId, feature: "standby", label: LABEL, summary });
}

// ── 赢了以后 ───────────────────────────────────────

/** 输家按约定说一件平时不说的事（调用一次模型）。 */
export async function requestStandbyInfo(
    characterId: string,
    round: { userMs: number; runnerUpId: string | null; beatCount: number },
): Promise<StandbyInfo> {
    const record = loadStandbyRecord(characterId);
    if (!record) throw new Error("还没有对手名单。");
    const variant = record.variants.find(item => item.id === round.runnerUpId) ?? record.variants[0];
    const userName = resolveTaskUserName(characterId);
    const previous = record.infos.slice(0, 8).map(info => `  - ${info.title}：${info.line}`).join("\n");
    const instruction = [
        "【任务：配信待機所·情報】",
        GAME_RULE,
        `这次的对手全是不同版本的你自己。刚才这一局，${userName}用 ${formatSeconds(round.userMs)} 秒赢过了 ${round.beatCount} 个你，拿到了频道。`,
        "按约定，输的人要告诉赢家一件平时不说的事。",
        `由「${variant.name}」${variant.tag ? `（${variant.tag}）` : ""}这个版本的你来说。`,
        "要求：",
        `- 说一件真的、平时不会主动说的小事：幕后的事、小秘密、对${userName}的真心话、最近偷偷在做或在想的事……要符合你的人设、世界书和记忆，不要编造重大设定。`,
        "- 用这个版本的你的口吻，1~3 句，带一点输了不甘心的感觉。用你平时说话的语言。",
        previous ? `- 不要和之前说过的重复：\n${previous}` : "",
        "只输出一个 JSON 对象：",
        '{"line": "台词", "title": "给这件事起个 12 字以内的标题"}',
    ].filter(Boolean).join("\n");
    const { raw } = await runCharacterTask({ characterId, appTags: TAGS, label: LABEL, instruction });
    const data = parseJsonObject<{ line?: unknown; title?: unknown }>(raw);
    const line = asText(data?.line, 240) || (data ? "" : cleanShortText(raw, 240));
    if (!line) throw new Error("TA 支支吾吾没说出来，再问一次吧。");
    const info: StandbyInfo = {
        id: makeStandbyId("info"),
        variantName: variant.name,
        title: asText(data?.title, 24) || "ないしょの話",
        line,
        ms: round.userMs,
        at: new Date().toISOString(),
    };
    updateStandbyRecord(characterId, current => ({ ...current, infos: [info, ...current.infos].slice(0, 60) }));
    recordFanEvent({
        characterId,
        feature: "standby",
        label: LABEL,
        summary: `${userName}在配信待機所赢了抢频道权，你按约定以「${variant.name}」的身份告诉了 TA 一件平时不说的事：「${line}」`,
    });
    // 情報收进回忆仓库（秘密）
    const day = new Date(info.at);
    addYumeKeepsake({
        characterId,
        name: info.title,
        emoji: "🗝️",
        category: "secret",
        description: line,
        sourceKind: "standby",
        sourceLabel: `${day.getMonth() + 1}/${day.getDate()} 配信待機所`,
        sourceAt: info.at,
        quote: `「${variant.name}」が教えてくれた`,
        dedupeKey: `standby_info_${info.id}`,
    });
    return info;
}

/** 用户去 LINE 炫耀（卡片算用户发的，角色会接话）。 */
export async function bragStandbyWin(characterId: string, round: { userMs: number; beatIds: string[] }): Promise<void> {
    const character = findCharacter(characterId);
    const record = loadStandbyRecord(characterId);
    if (!character || !record) throw new Error("找不到这个角色。");
    const beat = round.beatIds
        .map(id => record.variants.find(variant => variant.id === id)?.name)
        .filter((name): name is string => Boolean(name));
    const message = await postFanCard({
        characterId,
        feature: "standby",
        role: "user",
        title: "配信待機所で勝った！",
        body: `${beat.length} 人の${character.name}に勝利 · ${formatSeconds(round.userMs)}s`,
        footer: "去配信待機所",
        appId: "standby",
        launch: { characterId },
        historyText: `[配信待機所战绩] 我在配信待機所的抢频道权小游戏里，用 ${formatSeconds(round.userMs)} 秒赢过了 ${beat.length} 个不同的你（${beat.join("、")}），拿到了频道！`,
        followUp: true,
    });
    if (!message) throw new Error(`还没加 ${character.name} 的 LINE 好友，发不了。`);
}
