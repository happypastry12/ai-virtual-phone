/**
 * 「おとどけ」的引擎：AI 生成商品和收件地址、下单、到货处理（私聊道谢、买家评价、收进夢の跡/衣装柜）、
 * 之后隔一两天问一次「用得怎么样了」。
 *
 * 商品和地址走全局 API（和购物 App 一样）；到货和使用状况是角色自己的事，走 runCharacterTask（带人设、记忆、最近聊天）。
 */
import { loadCharacters } from "../character-storage";
import { asText, findCharacter, parseJsonObject, resolveTaskUserName, runCharacterTask } from "../character-task";
import { sendLLMRequest } from "../chat-engine";
import { findDirectSession, postFanCard } from "../fan-card";
import { recordFanEvent } from "../fan-events";
import { requestBackgroundChatReply } from "../follow-up-service";
import { loadApiConfigs, loadBindingConfig } from "../settings-storage";
import type { ApiConfig } from "../settings-types";
import { unlockOutfit } from "../wardrobe/wardrobe-storage";
import { addYumeItem } from "../yume/yume-storage";
import {
    buildTracking,
    formatLocalDateTime,
    formatLocalMonthDay,
    pickHandoff,
    planDelivery,
    resolveDeliveryTimeZone,
} from "./otodoke-delivery";
import {
    addOtodokeOrder,
    currentOtodokeStage,
    findOtodokeOrder,
    getOtodokeAddress,
    latestOtodokeUsage,
    loadOtodokeState,
    makeOrderNumber,
    saveOtodokeAddress,
    setDefaultOtodokeRecipient,
    updateOtodokeOrder,
    updateOtodokeState,
} from "./otodoke-storage";
import {
    OTODOKE_CATEGORIES,
    OTODOKE_USAGE_STATES,
    OTODOKE_WRAPPING_LABELS,
    normalizeOtodokeCategory,
    normalizeOtodokeUsageState,
    otodokeCategoryLabel,
    type OtodokeAddress,
    type OtodokeCategory,
    type OtodokeDeliveryOption,
    type OtodokeOrder,
    type OtodokeProduct,
    type OtodokeShelf,
    type OtodokeUsageEntry,
    type OtodokeWrapping,
} from "./otodoke-types";

const TAGS = ["otodoke"];
const LABEL = "おとどけ";
const HOUR = 3600_000;
const MAX_USAGE_ENTRIES = 6;

export const OTODOKE_BADGES = ["ギフト対応", "あす楽", "限定", "ランキング1位", "数量限定", "名入れ可", "送料無料"];

const CATEGORY_EMOJI: Record<OtodokeCategory, string> = {
    fashion: "👗",
    beauty: "💄",
    food: "🍰",
    home: "🏠",
    hobby: "📚",
    gadget: "🎧",
    flower: "💐",
    other: "🎁",
};

// ── 小工具 ─────────────────────────────────────────

function resolveGlobalApiConfig(): ApiConfig | null {
    const configs = loadApiConfigs();
    const binding = loadBindingConfig();
    if (binding.globalDefaults.apiConfigId) {
        return configs.find(config => config.id === binding.globalDefaults.apiConfigId) ?? configs[0] ?? null;
    }
    return configs[0] ?? null;
}

async function askGlobal(content: string, label: string): Promise<string> {
    const apiConfig = resolveGlobalApiConfig();
    if (!apiConfig) throw new Error("还没有可用的 API 配置（设置 → API）。");
    return sendLLMRequest(
        apiConfig,
        null,
        [{ role: "user", content }],
        [],
        { characterName: label },
        { skipOutputRegex: true, appId: "otodoke" },
    );
}

function hashString(value: string): string {
    let hash = 0;
    for (let index = 0; index < value.length; index += 1) hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
    return hash.toString(36);
}

function firstEmoji(value: unknown, fallback: string): string {
    const text = typeof value === "string" ? value.trim() : "";
    if (!text) return fallback;
    try {
        const segmenter = new Intl.Segmenter("ja", { granularity: "grapheme" });
        const first = segmenter.segment(text)[Symbol.iterator]().next().value?.segment;
        if (first && /\p{Extended_Pictographic}/u.test(first)) return first;
    } catch {
        const first = Array.from(text)[0];
        if (first && /\p{Extended_Pictographic}/u.test(first)) return first;
    }
    return fallback;
}

function toInt(value: unknown, fallback: number): number {
    const number = typeof value === "number" ? value : Number(String(value ?? "").replace(/[^\d.]/g, ""));
    return Number.isFinite(number) && number > 0 ? Math.round(number) : fallback;
}

function asLines(value: unknown): string {
    const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(/\n+/) : [];
    return list
        .map(item => asText(item, 80).replace(/^[・\-*•\s]+/, ""))
        .filter(Boolean)
        .slice(0, 5)
        .map(line => `・${line}`)
        .join("\n");
}

function personaExcerpt(text: string | undefined, limit = 420): string {
    const flat = (text || "").replace(/\s+/g, " ").trim();
    const chars = Array.from(flat);
    return chars.length > limit ? `${chars.slice(0, limit).join("")}…` : flat;
}

function normalizeProduct(raw: unknown, now: string): OtodokeProduct | null {
    const row = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const title = asText(row.title, 60);
    if (!title) return null;
    const brand = asText(row.brand, 24) || "おとどけセレクト";
    const category = normalizeOtodokeCategory(row.category);
    const price = Math.min(toInt(row.price, 1980), 500_000);
    const listPrice = toInt(row.listPrice, 0);
    const rating = Math.min(5, Math.max(1, Math.round((Number(row.rating) || 4.2) * 10) / 10));
    const badges = (Array.isArray(row.badges) ? row.badges : [])
        .map(item => asText(item, 12))
        .filter(item => OTODOKE_BADGES.includes(item))
        .slice(0, 2);
    return {
        id: `p_${hashString(`${brand}|${title}`)}`,
        title,
        brand,
        price,
        listPrice: listPrice > price ? Math.min(listPrice, price * 3) : undefined,
        rating,
        reviewCount: Math.min(toInt(row.reviewCount, 12), 99_999),
        emoji: firstEmoji(row.emoji, CATEGORY_EMOJI[category]),
        category,
        tagline: asText(row.tagline, 40),
        detail: asLines(row.detail),
        badges,
        pick: row.pick === true || undefined,
        createdAt: now,
    };
}

function parseProducts(raw: string, limit: number): OtodokeProduct[] {
    const data = parseJsonObject<{ items?: unknown }>(raw);
    const list = Array.isArray(data?.items) ? data.items : [];
    const now = new Date().toISOString();
    const seen = new Set<string>();
    const products: OtodokeProduct[] = [];
    for (const item of list) {
        const product = normalizeProduct(item, now);
        if (!product || seen.has(product.id)) continue;
        seen.add(product.id);
        products.push(product);
        if (products.length >= limit) break;
    }
    return products;
}

const PRODUCT_RULES = [
    "- 商品名、品牌、宣传语、说明都用日语，写法像日本购物网站上的真实商品页（商品名可以带规格，比如「350ml」「2個セット」）。",
    "- 品牌是虚构的，不要用真实存在的品牌名、店名或商品名。",
    "- price 是日元整数（多数在 500〜15000，偶尔有更贵的）；可以给 listPrice（比 price 高，表示打折前的参考价格）。",
    "- rating 3.6〜4.9（一位小数），reviewCount 3〜9999。",
    "- emoji：一个最能代表这件商品的表情符号。",
    "- tagline：一句卖点（20 字以内）。detail：3〜4 条商品说明（尺寸、材质、内容量、保存方法、注意事项之类），每条 30 字以内。",
    `- badges 从这些里选 0〜2 个：${OTODOKE_BADGES.join("、")}。`,
    `- category 只能是：${OTODOKE_CATEGORIES.filter(item => item.id !== "other").map(item => `${item.id}（${item.label}）`).join("、")}。`,
];

const PRODUCT_JSON = `{"items":[{"title":"…","brand":"…","price":2980,"listPrice":3480,"rating":4.4,"reviewCount":1234,"emoji":"☕","category":"home","tagline":"…","detail":["…","…","…"],"badges":["ギフト対応"]}]}`;

// ── 商品 ───────────────────────────────────────────

/** 首页的商品：24 件，7 个分类都有；指定了收件人时其中 6 件是「适合送给 TA」的。 */
export async function generateOtodokeShelf(recipientId?: string): Promise<OtodokeShelf> {
    const recipient = recipientId ? findCharacter(recipientId) : undefined;
    const lines = [
        "你是日本网购 App「おとどけ」的商品编辑，正在排首页的推荐商品。请生成 24 件商品。",
        ...PRODUCT_RULES,
        "- 7 个分类每类至少 3 件；季节感参考现在的日期，适合送礼的东西多一些。",
    ];
    if (recipient) {
        lines.push(
            `- 其中 6 件标上 "pick": true，是特别适合送给「${recipient.name}」的礼物（按下面的人设挑，但商品信息里不要出现这个名字）：`,
            `  ${personaExcerpt(recipient.briefPersona || recipient.persona)}`,
        );
    }
    lines.push(`- 今天是 ${new Date().toLocaleDateString("ja-JP")}。`, "", `只输出 JSON：${PRODUCT_JSON}`);
    const raw = await askGlobal(lines.join("\n"), "おとどけ:商品");
    const items = parseProducts(raw, 30);
    if (items.length === 0) throw new Error("没拿到商品……再刷新一次试试？");
    const shelf: OtodokeShelf = {
        items,
        generatedAt: new Date().toISOString(),
        pickFor: recipient && items.some(item => item.pick) ? { characterId: recipient.id, name: recipient.name } : undefined,
    };
    updateOtodokeState(state => ({ ...state, shelf }));
    return shelf;
}

export async function searchOtodokeProducts(query: string): Promise<OtodokeProduct[]> {
    const keyword = query.trim().slice(0, 60);
    if (!keyword) return [];
    const content = [
        `你是日本网购 App「おとどけ」的搜索引擎。用户搜索了「${keyword}」，请生成 12 件最相关的商品（像真实的搜索结果：有贴切的、也有沾边的、价位有高有低）。`,
        ...PRODUCT_RULES,
        "",
        `只输出 JSON：${PRODUCT_JSON}`,
    ].join("\n");
    const raw = await askGlobal(content, "おとどけ:検索");
    const items = parseProducts(raw, 16).map(item => ({ ...item, pick: undefined }));
    if (items.length === 0) throw new Error("没搜到东西……换个词试试？");
    updateOtodokeState(state => ({ ...state, search: { query: keyword, items, generatedAt: new Date().toISOString() } }));
    return items;
}

export function createCustomProduct(input: {
    title: string;
    emoji?: string;
    price?: number;
    category: OtodokeCategory;
    description?: string;
    brand?: string;
}): OtodokeProduct {
    const now = new Date().toISOString();
    return {
        id: `c_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        title: input.title.trim().slice(0, 60),
        brand: input.brand?.trim().slice(0, 24) || "マイ出品",
        price: Math.max(0, Math.round(input.price ?? 0)),
        rating: 0,
        reviewCount: 0,
        emoji: firstEmoji(input.emoji, CATEGORY_EMOJI[input.category]),
        category: input.category,
        tagline: "",
        detail: asLines(input.description ?? ""),
        badges: [],
        custom: true,
        createdAt: now,
    };
}

// ── 收件地址 ───────────────────────────────────────

const JP_FALLBACKS = [
    { postalCode: "154-0004", region: "東京都", city: "世田谷区太子堂", building: "コーポ若葉" },
    { postalCode: "530-0012", region: "大阪府", city: "大阪市北区芝田", building: "グランメゾン梅田" },
    { postalCode: "220-0011", region: "神奈川県", city: "横浜市西区高島", building: "シーサイド高島" },
    { postalCode: "810-0041", region: "福岡県", city: "福岡市中央区大名", building: "大名レジデンス" },
    { postalCode: "460-0008", region: "愛知県", city: "名古屋市中区栄", building: "栄パークハイツ" },
    { postalCode: "604-8005", region: "京都府", city: "京都市中京区恵比須町", building: "河原町ハイム" },
    { postalCode: "060-0061", region: "北海道", city: "札幌市中央区南一条西", building: "大通スカイハイツ" },
    { postalCode: "980-0811", region: "宮城県", city: "仙台市青葉区一番町", building: "一番町ヒルズ" },
];

const ABROAD_FALLBACKS: Record<string, { country: string; region: string; city: string; postalCode: string; line1: string }> = {
    "America/New_York": { country: "アメリカ合衆国", region: "NY", city: "New York", postalCode: "10014", line1: "118 Perry St" },
    "America/Los_Angeles": { country: "アメリカ合衆国", region: "CA", city: "Los Angeles", postalCode: "90026", line1: "2210 Sunset Blvd" },
    "America/Chicago": { country: "アメリカ合衆国", region: "IL", city: "Chicago", postalCode: "60614", line1: "1840 N Clark St" },
    "Europe/London": { country: "イギリス", region: "Greater London", city: "London", postalCode: "NW1 8AB", line1: "27 Camden Rd" },
    "Europe/Paris": { country: "フランス", region: "Île-de-France", city: "Paris", postalCode: "75011", line1: "14 Rue de la Roquette" },
    "Europe/Berlin": { country: "ドイツ", region: "Berlin", city: "Berlin", postalCode: "10435", line1: "Kastanienallee 31" },
    "Asia/Shanghai": { country: "中国", region: "上海市", city: "静安区", postalCode: "200040", line1: "愚园路 168 弄 5 号" },
    "Asia/Seoul": { country: "韓国", region: "ソウル特別市", city: "麻浦区", postalCode: "04039", line1: "西橋洞 395-12" },
    "Asia/Taipei": { country: "台湾", region: "台北市", city: "大安區", postalCode: "106", line1: "永康街 23 巷 7 號" },
    "Asia/Hong_Kong": { country: "香港", region: "九龍", city: "旺角", postalCode: "", line1: "西洋菜南街 88 號" },
    "Australia/Sydney": { country: "オーストラリア", region: "NSW", city: "Sydney", postalCode: "2010", line1: "42 Crown St" },
};

function fakePhone(seed: string): string {
    const hash = parseInt(hashString(seed), 36);
    const a = String(1000 + (hash % 9000));
    const b = String(1000 + (Math.floor(hash / 9000) % 9000));
    return `090-${a}-${b}`;
}

/** 没有 API 或 AI 没给出来时用的地址（按时区猜个大概，标成 fallback，之后 AI 可以重写）。 */
export function fallbackOtodokeAddress(characterId: string): OtodokeAddress {
    const character = findCharacter(characterId);
    const name = character?.name || "お届け先";
    const timeZone = resolveDeliveryTimeZone(character?.timeZone);
    const hash = parseInt(hashString(characterId), 36);
    const abroad = ABROAD_FALLBACKS[timeZone];
    const now = new Date().toISOString();
    if (abroad && timeZone !== "Asia/Tokyo") {
        return {
            characterId,
            name,
            country: abroad.country,
            postalCode: abroad.postalCode,
            region: abroad.region,
            city: abroad.city,
            line1: abroad.line1,
            line2: `Apt ${2 + (hash % 9)}${String.fromCharCode(65 + (hash % 4))}`,
            phone: fakePhone(characterId),
            source: "fallback",
            updatedAt: now,
        };
    }
    const place = JP_FALLBACKS[hash % JP_FALLBACKS.length];
    return {
        characterId,
        name,
        country: "日本",
        postalCode: place.postalCode,
        region: place.region,
        city: place.city,
        line1: `${1 + (hash % 5)}-${1 + (hash % 23)}-${1 + (hash % 17)}`,
        line2: `${place.building} ${1 + (hash % 6)}0${1 + (hash % 8)}`,
        phone: fakePhone(characterId),
        source: "fallback",
        updatedAt: now,
    };
}

/** 每个角色都有一张地址卡：没有的先用 fallback 补上（不调用模型）。 */
export function ensureOtodokeAddresses(): OtodokeAddress[] {
    const characters = loadCharacters();
    const state = loadOtodokeState();
    const missing = characters.filter(character => !state.addresses[character.id]);
    if (missing.length > 0) {
        updateOtodokeState(current => {
            const addresses = { ...current.addresses };
            for (const character of missing) addresses[character.id] = fallbackOtodokeAddress(character.id);
            return { ...current, addresses };
        });
    }
    const latest = loadOtodokeState().addresses;
    return characters.map(character => {
        const address = latest[character.id];
        // 改名以后收件人跟着改（手动改过名字的不动）
        return address.source !== "manual" && address.name !== character.name ? { ...address, name: character.name } : address;
    });
}

/** 让 AI 按人设给这些角色想收件地址（手动改过的不会被覆盖，除非 force）。 */
export async function generateOtodokeAddresses(characterIds: string[], options: { force?: boolean } = {}): Promise<OtodokeAddress[]> {
    const state = loadOtodokeState();
    const targets = characterIds
        .map(id => findCharacter(id))
        .filter((character): character is NonNullable<typeof character> => Boolean(character))
        .filter(character => options.force || state.addresses[character.id]?.source !== "manual")
        .slice(0, 8);
    if (targets.length === 0) return [];
    const content = [
        "你在帮网购 App 填收件地址。下面是几个虚构人物的设定节选和所在时区，请按设定给每个人想一个合理的收件地址（虚构的，但格式要像真的）。",
        "- 住在日本的：postalCode 用「123-4567」格式，region 是都道府县，city 是市区町村+町名，line1 是丁目番地（如「3-12-8」），line2 是建物名・部屋番号（独栋就空着），phone 用「090-1234-5678」格式。",
        "- 住在其他国家/地区的：按当地的地址格式，country 写国家/地区名（用日语，如「アメリカ合衆国」「中国」），phone 用当地格式。",
        "- 设定里写了住处（城市、宿舍、事务所、老家、店里……）就照着写；没写的按时区和人设推一个合适的地方。",
        "- note：配送备注（比如「不在時は宅配ボックスへ」「店の裏口にお願いします」），没有就空着。",
        "",
        ...targets.map(character => `- id: ${character.id} / 名字: ${character.name} / 时区: ${resolveDeliveryTimeZone(character.timeZone)} / 设定: ${personaExcerpt(character.briefPersona || character.persona)}`),
        "",
        `只输出 JSON：{"addresses":[{"id":"…","country":"日本","postalCode":"150-0001","region":"東京都","city":"渋谷区神宮前","line1":"3-12-8","line2":"メゾン青葉 203","phone":"090-1234-5678","note":""}]}`,
    ].join("\n");
    const raw = await askGlobal(content, "おとどけ:住所");
    const data = parseJsonObject<{ addresses?: unknown }>(raw);
    const list = Array.isArray(data?.addresses) ? data.addresses : [];
    const now = new Date().toISOString();
    const saved: OtodokeAddress[] = [];
    for (const item of list) {
        const row = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
        const character = targets.find(target => target.id === asText(row.id, 80)) ?? (list.length === 1 && targets.length === 1 ? targets[0] : undefined);
        if (!character) continue;
        const city = asText(row.city, 40);
        const line1 = asText(row.line1, 60);
        if (!city && !line1) continue;
        const address: OtodokeAddress = {
            characterId: character.id,
            name: character.name,
            country: asText(row.country, 20) || "日本",
            postalCode: asText(row.postalCode, 16).replace(/^〒\s*/, ""),
            region: asText(row.region, 24),
            city,
            line1,
            line2: asText(row.line2, 60) || undefined,
            phone: asText(row.phone, 24) || fakePhone(character.id),
            note: asText(row.note, 60) || undefined,
            source: "ai",
            updatedAt: now,
        };
        saveOtodokeAddress(address);
        saved.push(address);
    }
    if (saved.length === 0) throw new Error("没拿到地址……再试一次？");
    return saved;
}

// ── 下单 ───────────────────────────────────────────

export type PlaceOrderInput = {
    product: OtodokeProduct;
    characterId: string;
    quantity: number;
    giftMessage?: string;
    wrapping: OtodokeWrapping;
    option: OtodokeDeliveryOption;
    schedule?: { dayOffset: number; slotId: string };
};

export function placeOtodokeOrder(input: PlaceOrderInput): OtodokeOrder {
    const character = findCharacter(input.characterId);
    if (!character) throw new Error("找不到这个收件人。");
    const address = getOtodokeAddress(character.id) ?? fallbackOtodokeAddress(character.id);
    const timeZone = resolveDeliveryTimeZone(character.timeZone);
    const nowMs = Date.now();
    const plan = planDelivery(input.option, timeZone, input.schedule, nowMs);
    const handoff = pickHandoff();
    const order: OtodokeOrder = {
        id: makeOrderNumber(new Date(nowMs)),
        characterId: character.id,
        recipient: { ...address, name: address.name || character.name },
        item: {
            productId: input.product.id,
            title: input.product.title,
            brand: input.product.brand,
            price: input.product.price,
            emoji: input.product.emoji,
            category: input.product.category,
            detail: input.product.detail,
            custom: input.product.custom,
        },
        quantity: Math.min(Math.max(1, Math.round(input.quantity)), 9),
        giftMessage: input.giftMessage?.trim().slice(0, 200) || undefined,
        wrapping: input.wrapping,
        delivery: {
            option: input.option,
            promisedLabel: plan.promisedLabel,
            eta: new Date(plan.eta).toISOString(),
            timeZone,
            handoff,
        },
        tracking: buildTracking(nowMs, plan.eta, address, handoff),
        createdAt: new Date(nowMs).toISOString(),
        usage: [],
        seenAt: new Date(nowMs).toISOString(),
    };
    addOtodokeOrder(order);
    setDefaultOtodokeRecipient(character.id);
    scheduleOtodokeCheck(plan.eta - nowMs);
    return order;
}

export function canCancelOtodokeOrder(order: OtodokeOrder, nowMs = Date.now()): boolean {
    if (order.canceledAt || order.feedbackStartedAt) return false;
    const stage = currentOtodokeStage(order, nowMs);
    return stage === "ordered" || stage === "preparing";
}

export function cancelOtodokeOrder(orderId: string): OtodokeOrder | null {
    const order = findOtodokeOrder(orderId);
    if (!order || !canCancelOtodokeOrder(order)) return null;
    return updateOtodokeOrder(orderId, current => ({ ...current, canceledAt: new Date().toISOString() }));
}

export function markOtodokeOrderSeen(orderId: string): void {
    const order = findOtodokeOrder(orderId);
    if (!order) return;
    const latest = latestOtodokeUsage(order);
    if (order.seenAt && (!latest || order.seenAt >= latest.at) && (!order.review || order.seenAt >= order.review.at)) return;
    updateOtodokeOrder(orderId, current => ({ ...current, seenAt: new Date().toISOString() }));
}

/** 有用户还没看过的评价或使用状况更新 */
export function hasOtodokeOrderNews(order: OtodokeOrder): boolean {
    const latest = latestOtodokeUsage(order);
    const newest = [latest?.at, order.review?.at].filter(Boolean).sort().pop();
    return Boolean(newest && (!order.seenAt || order.seenAt < newest));
}

// ── 到货 ───────────────────────────────────────────

const HANDOFF_ZH: Record<string, string> = {
    "玄関前に置き配しました": "放在了门口（置き配）",
    "ご本人様に手渡しでお届けしました": "快递员当面交到了你手上",
    "宅配ボックスにお届けしました": "放进了宅配箱",
};

function describeItemForPrompt(order: OtodokeOrder): string {
    const qty = order.quantity > 1 ? ` ×${order.quantity}` : "";
    return `${order.item.emoji}「${order.item.title}」${qty}（${order.item.brand}，${otodokeCategoryLabel(order.item.category)}）`;
}

function usageSummary(order: OtodokeOrder): string {
    const latest = latestOtodokeUsage(order);
    if (!latest) return "";
    return `${latest.status}${latest.detail ? `——${latest.detail}` : ""}`;
}

/**
 * 写进短期记忆时间线（同一个订单只占一行，状况更新时覆盖）。
 * 用名字而不是「你」：群聊会把几个成员的时间线合在一起，写「你」就分不清是谁收到的。
 */
function recordOtodokeTimeline(order: OtodokeOrder, userName: string): void {
    const name = findCharacter(order.characterId)?.name || order.recipient.name;
    const delivered = formatLocalDateTime(Date.parse(order.delivery.eta), order.delivery.timeZone);
    const parts = [`${userName}在网购 App「おとどけ」送给${name}的${describeItemForPrompt(order)}，${delivered}（${name}那边的时间）送到了。`];
    if (order.giftMessage) parts.push(`留言卡上写着：「${order.giftMessage}」。`);
    if (order.review) parts.push(`${name}在おとどけ上给它打了 ${order.review.stars} 星：「${order.review.title}」。`);
    const usage = usageSummary(order);
    if (usage) parts.push(`现在：${usage}。`);
    recordFanEvent({ id: `otodoke_${order.id}`, characterId: order.characterId, feature: "otodoke", label: LABEL, summary: parts.join("") });
}

function wearableCategory(category: OtodokeCategory): boolean {
    return category === "fashion";
}

type ReceiptJson = {
    review?: { stars?: unknown; title?: unknown; body?: unknown };
    usage?: { state?: unknown; status?: unknown; detail?: unknown };
    keepsake?: { name?: unknown; emoji?: unknown; description?: unknown; comment?: unknown };
    wardrobe?: { isWearable?: unknown; name?: unknown; description?: unknown };
};

function buildReceiptInstruction(order: OtodokeOrder, userName: string): string {
    const delivered = formatLocalDateTime(Date.parse(order.delivery.eta), order.delivery.timeZone);
    const wearable = wearableCategory(order.item.category);
    const usageStates = Object.entries(OTODOKE_USAGE_STATES)
        .map(([id]) => id)
        .join("/");
    const lines = [
        "【任务：おとどけ·收货】",
        `${userName}在网购 App「おとどけ」给你订了一件东西，已经送到你手上了：`,
        `- 商品：${describeItemForPrompt(order)}`,
        order.item.detail ? `- 商品说明：${order.item.detail.replace(/\n/g, " ")}` : "",
        `- 包装：${OTODOKE_WRAPPING_LABELS[order.wrapping]}；${order.giftMessage ? `留言卡：「${order.giftMessage}」` : "没有留言卡"}`,
        `- 送到的时候：${delivered}（你那边的时间），${HANDOFF_ZH[order.delivery.handoff] ?? order.delivery.handoff}`,
        "按你的性格、现在的生活和你们最近的聊天，想想你收到以后是什么反应、会怎么用它，然后写下面这些：",
        "1. review：你在おとどけ商品页上写的买家评价（谁都看得到的那种公开评价），stars 1〜5，title 20 字以内，body 40〜150 字。写的是商品本身和你用起来的感觉，带一点自己的事也行，但不是写给对方的情书。",
        `2. usage：收到以后马上的状况。state 从 ${usageStates} 里选（new 还没拆/没用；using 在用；favorite 很喜欢天天用；displayed 摆起来了；stored 舍不得用收起来了；finished 用完/吃完了；shared 分给别人了；broken 坏了）；status 是一句话近况（15 字以内），detail 是具体怎么用的（40 字以内）。`,
        "3. keepsake：把它收进回忆仓库「夢の跡」时的样子：name 是你对它的叫法（10 字以内），emoji 一个，description 用你的口吻写这件东西对你来说是什么（60 字以内），comment 是收起来时说的一句话（20 字以内）。",
    ];
    if (wearable) {
        lines.push("4. wardrobe：这件东西能不能穿戴在身上（衣服、外套、鞋、帽子、围巾、饰品都算）。能的话 isWearable 写 true，name 是穿上它的这套打扮的名字（10 字以内），description 是穿上以后整体是什么样子（60 字以内）；不能穿戴写 false。");
    }
    lines.push(
        "除了 stars 和 state，文字都用你平时写字/说话的语言。",
        `只输出 JSON：{"review":{"stars":5,"title":"…","body":"…"},"usage":{"state":"using","status":"…","detail":"…"},"keepsake":{"name":"…","emoji":"☕","description":"…","comment":"…"}${wearable ? `,"wardrobe":{"isWearable":true,"name":"…","description":"…"}` : ""}}`,
    );
    return lines.filter(Boolean).join("\n");
}

function nextUsageDelay(count: number): number {
    // 越往后问得越少：第一次 20~36 小时，之后逐渐拉长
    const base = 20 + Math.random() * 16;
    return base * (1 + Math.max(0, count - 1) * 0.6) * HOUR;
}

/** 收货后：角色写评价、第一条使用状况、收进夢の跡（衣服进衣装柜）。失败可以重试，不会重复发卡片。 */
export async function runOtodokeReceipt(orderId: string): Promise<OtodokeOrder | null> {
    const order = findOtodokeOrder(orderId);
    if (!order || order.canceledAt) return null;
    const character = findCharacter(order.characterId);
    if (!character) {
        return updateOtodokeOrder(orderId, current => ({ ...current, feedbackError: "收件人不在了（角色被删除）。" }));
    }
    const userName = resolveTaskUserName(character.id);
    try {
        const { raw } = await runCharacterTask({
            characterId: character.id,
            appTags: TAGS,
            label: LABEL,
            instruction: buildReceiptInstruction(order, userName),
        });
        const data = parseJsonObject<ReceiptJson>(raw);
        if (!data || (!data.review && !data.usage)) throw new Error("TA 的回复没看懂……再试一次？");
        const nowIso = new Date().toISOString();
        const review = data.review && (asText(data.review.body, 400) || asText(data.review.title, 40))
            ? {
                stars: Math.min(5, Math.max(1, Math.round(Number(data.review.stars) || 5))),
                title: asText(data.review.title, 40) || "とても良かったです",
                body: asText(data.review.body, 400),
                at: nowIso,
            }
            : undefined;
        const usage: OtodokeUsageEntry | undefined = data.usage
            ? {
                at: nowIso,
                state: normalizeOtodokeUsageState(data.usage.state),
                status: asText(data.usage.status, 40) || "使ってる",
                detail: asText(data.usage.detail, 120),
            }
            : undefined;

        let yumeItemId = order.yumeItemId;
        if (!yumeItemId) {
            const keepsake = data.keepsake ?? {};
            const created = addYumeItem({
                characterId: character.id,
                name: asText(keepsake.name, 16) || asText(order.item.title, 16),
                emoji: firstEmoji(keepsake.emoji, order.item.emoji),
                category: "gift",
                description: asText(keepsake.description, 160) || `${userName}がおとどけで贈ってくれた${order.item.title}`,
                comment: asText(keepsake.comment, 60) || undefined,
                sourceKind: "otodoke",
                sourceLabel: `${formatLocalMonthDay(Date.parse(order.delivery.eta), order.delivery.timeZone)} おとどけ便`,
                sourceAt: order.delivery.eta,
                quote: order.giftMessage ? `メッセージカード「${order.giftMessage}」` : undefined,
                dedupeKey: `otodoke_${order.id}`,
            });
            yumeItemId = created?.id ?? yumeItemId;
        }

        let wardrobeOutfitId = order.wardrobeOutfitId;
        const wardrobe = data.wardrobe;
        if (!wardrobeOutfitId && wearableCategory(order.item.category) && wardrobe && wardrobe.isWearable !== false && asText(wardrobe.name, 20)) {
            const outfit = unlockOutfit({
                characterId: character.id,
                name: asText(wardrobe.name, 20),
                description: asText(wardrobe.description, 160) || order.item.title,
                source: `おとどけ · ${userName}からの贈り物「${order.item.title}」`,
            });
            wardrobeOutfitId = outfit.id;
        }

        const terminal = usage ? OTODOKE_USAGE_STATES[usage.state].terminal : false;
        const updated = updateOtodokeOrder(orderId, current => ({
            ...current,
            review: review ?? current.review,
            usage: usage ? [...current.usage, usage] : current.usage,
            nextUsageAt: terminal ? undefined : new Date(Date.now() + nextUsageDelay(1)).toISOString(),
            yumeItemId,
            wardrobeOutfitId,
            feedbackDoneAt: nowIso,
            feedbackError: undefined,
        }));
        if (updated) recordOtodokeTimeline(updated, userName);
        return updated;
    } catch (error) {
        const message = error instanceof Error ? error.message : "TA 没回应……";
        return updateOtodokeOrder(orderId, current => ({ ...current, feedbackError: message }));
    }
}

/** 送达：私聊里发「收到了」卡片并让角色接着说话，然后写评价、收进物品。 */
async function deliverOtodokeOrder(orderId: string): Promise<void> {
    const order = findOtodokeOrder(orderId);
    if (!order || order.canceledAt || order.feedbackStartedAt) return;
    const started = updateOtodokeOrder(orderId, current => ({ ...current, feedbackStartedAt: new Date().toISOString() }));
    if (!started) return;
    const character = findCharacter(order.characterId);
    if (!character) {
        updateOtodokeOrder(orderId, current => ({ ...current, feedbackError: "收件人不在了（角色被删除）。" }));
        return;
    }
    const userName = resolveTaskUserName(character.id);
    recordOtodokeTimeline(started, userName);

    const delivered = formatLocalDateTime(Date.parse(order.delivery.eta), order.delivery.timeZone);
    const qty = order.quantity > 1 ? `（${order.quantity}個）` : "";
    const session = findDirectSession(character.id);
    if (session) {
        const card = await postFanCard({
            characterId: character.id,
            feature: "otodoke",
            title: "お届け物を受け取りました",
            body: `${order.item.emoji} ${order.item.title}${qty}`,
            footer: "おとどけで見る",
            appId: "otodoke",
            launch: { orderId: order.id },
            historyText: [
                `[おとどけ便] 我收到了${userName}在网购 App「おとどけ」给我订的${describeItemForPrompt(order)}，`,
                `${delivered}（我这边的时间）送到的，${HANDOFF_ZH[order.delivery.handoff] ?? order.delivery.handoff}。`,
                order.wrapping !== "none" ? `包着${OTODOKE_WRAPPING_LABELS[order.wrapping]}。` : "",
                order.giftMessage ? `留言卡上写着：「${order.giftMessage}」` : "",
            ].join(""),
        }).catch(error => {
            console.warn("[otodoke] card failed", error);
            return null;
        });
        if (card) {
            updateOtodokeOrder(orderId, current => ({ ...current, chatMessageId: card.id }));
            // 等角色在私聊里说完话再写评价，评价和聊天里的反应才对得上
            await requestBackgroundChatReply(session.id).catch(error => console.warn("[otodoke] follow-up failed", error));
        }
    }
    await runOtodokeReceipt(orderId);
}

// ── 使用状况 ───────────────────────────────────────

type UsageJson = { items?: unknown };

function daysSince(iso: string, nowMs: number): number {
    return Math.max(0, Math.floor((nowMs - Date.parse(iso)) / (24 * HOUR)));
}

async function updateUsageForCharacter(characterId: string, orders: OtodokeOrder[]): Promise<void> {
    const character = findCharacter(characterId);
    if (!character) return;
    const userName = resolveTaskUserName(characterId);
    const nowMs = Date.now();
    const usageStates = Object.keys(OTODOKE_USAGE_STATES).join("/");
    const instruction = [
        "【任务：おとどけ·使用状况】",
        `${userName}之前在网购 App「おとどけ」送你的这些东西，现在用得怎么样了？按你的性格、最近的生活和聊天，想想每件现在的状况——可以没什么变化，也可以用完了、吃完了、坏了、分给别人了、换了地方放、开始天天用。`,
        ...orders.map(order => {
            const latest = latestOtodokeUsage(order);
            const last = latest ? `${OTODOKE_USAGE_STATES[latest.state].label}：${latest.status}${latest.detail ? `（${latest.detail}）` : ""}` : "刚收到";
            return `- id: ${order.id} / ${describeItemForPrompt(order)} / ${daysSince(order.delivery.eta, nowMs)} 天前收到 / 上次：${last}`;
        }),
        `每件写：state（${usageStates} 之一）、status（一句话近况，15 字以内）、detail（这几天具体发生了什么，40 字以内）。没变化也写一句近况。status 和 detail 用你平时说话的语言。`,
        `只输出 JSON：{"items":[{"id":"…","state":"using","status":"…","detail":"…"}]}`,
    ].join("\n");
    const { raw } = await runCharacterTask({ characterId, appTags: TAGS, label: LABEL, instruction });
    const data = parseJsonObject<UsageJson>(raw);
    const list = Array.isArray(data?.items) ? data.items : [];
    const nowIso = new Date().toISOString();
    let applied = 0;
    for (const item of list) {
        const row = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
        const target = orders.find(order => order.id === asText(row.id, 40)) ?? (orders.length === 1 ? orders[0] : undefined);
        if (!target) continue;
        const entry: OtodokeUsageEntry = {
            at: nowIso,
            state: normalizeOtodokeUsageState(row.state),
            status: asText(row.status, 40) || "使ってる",
            detail: asText(row.detail, 120),
        };
        const updated = updateOtodokeOrder(target.id, current => {
            const usage = [...current.usage, entry];
            const done = OTODOKE_USAGE_STATES[entry.state].terminal || usage.length >= MAX_USAGE_ENTRIES;
            return { ...current, usage, nextUsageAt: done ? undefined : new Date(Date.now() + nextUsageDelay(usage.length)).toISOString() };
        });
        if (updated) {
            recordOtodokeTimeline(updated, userName);
            applied += 1;
        }
    }
    if (applied === 0) throw new Error("usage update parsed nothing");
}

async function runUsageUpdates(nowMs: number): Promise<void> {
    const due = loadOtodokeState().orders.filter(order => (
        !order.canceledAt
        && order.feedbackDoneAt
        && order.nextUsageAt
        && Date.parse(order.nextUsageAt) <= nowMs
        && order.usage.length < MAX_USAGE_ENTRIES
    ));
    if (due.length === 0) return;
    const byCharacter = new Map<string, OtodokeOrder[]>();
    for (const order of due) byCharacter.set(order.characterId, [...(byCharacter.get(order.characterId) ?? []), order]);
    const batches = [...byCharacter.entries()].slice(0, 2);
    for (const [characterId, orders] of batches) {
        const picked = orders.slice(0, 5);
        // 先占位：失败了 3 小时后再试，避免每 30 秒重试一次
        for (const order of picked) {
            updateOtodokeOrder(order.id, current => ({ ...current, nextUsageAt: new Date(nowMs + 3 * HOUR).toISOString() }));
        }
        try {
            await updateUsageForCharacter(characterId, picked);
        } catch (error) {
            console.warn("[otodoke] usage update failed", error);
        }
    }
}

// ── 服务 ───────────────────────────────────────────

let serviceStarted = false;
let ticking = false;
let checkTimer: number | null = null;

export async function processOtodoke(): Promise<void> {
    if (ticking) return;
    ticking = true;
    try {
        const nowMs = Date.now();
        const due = loadOtodokeState().orders
            .filter(order => !order.canceledAt && !order.feedbackStartedAt && Date.parse(order.delivery.eta) <= nowMs)
            .sort((a, b) => a.delivery.eta.localeCompare(b.delivery.eta));
        for (const order of due) {
            try {
                await deliverOtodokeOrder(order.id);
            } catch (error) {
                console.warn("[otodoke] delivery failed", error);
            }
        }
        await runUsageUpdates(Date.now());
    } finally {
        ticking = false;
    }
}

function runSoon(): void {
    void processOtodoke().catch(error => console.warn("[otodoke] tick failed", error));
}

/** 送达时间快到时提前排一次检查（30 秒一次的轮询之外，让送达更准时）。 */
function scheduleOtodokeCheck(delayMs: number): void {
    if (typeof window === "undefined" || delayMs > 6 * HOUR) return;
    if (checkTimer !== null) window.clearTimeout(checkTimer);
    checkTimer = window.setTimeout(() => {
        checkTimer = null;
        runSoon();
    }, Math.max(1000, delayMs + 1500));
}

export function startOtodokeService(): void {
    if (serviceStarted || typeof window === "undefined") return;
    serviceStarted = true;
    window.setTimeout(runSoon, 5000);
    window.setInterval(runSoon, 30_000);
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") runSoon();
    });
}
