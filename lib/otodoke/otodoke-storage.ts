/**
 * 「おとどけ」的本地数据：首页/搜索的商品、看过的、自己写的商品、每个角色的地址卡、订单。
 * 只依赖 kv-db，提示词装配（llm-prompt-assembler）也会引用这里，别加重的依赖。
 */
import { kvGet, kvSet } from "../kv-db";
import {
    OTODOKE_USAGE_STATES,
    type OtodokeAddress,
    type OtodokeOrder,
    type OtodokeProduct,
    type OtodokeShipmentStage,
    type OtodokeState,
} from "./otodoke-types";

const STORE_KEY = "ai_phone_otodoke_v1";
export const OTODOKE_UPDATED_EVENT = "otodoke-updated";
const MAX_VIEWED = 30;
const MAX_ORDERS = 200;

const EMPTY_STATE: OtodokeState = {
    shelf: null,
    search: null,
    viewed: [],
    customProducts: [],
    addresses: {},
    orders: [],
};

export function loadOtodokeState(): OtodokeState {
    try {
        const raw = kvGet(STORE_KEY);
        const parsed = raw ? JSON.parse(raw) as Partial<OtodokeState> : null;
        if (!parsed || typeof parsed !== "object") return { ...EMPTY_STATE, addresses: {} };
        return {
            shelf: parsed.shelf ?? null,
            search: parsed.search ?? null,
            viewed: Array.isArray(parsed.viewed) ? parsed.viewed : [],
            customProducts: Array.isArray(parsed.customProducts) ? parsed.customProducts : [],
            addresses: parsed.addresses && typeof parsed.addresses === "object" ? parsed.addresses : {},
            defaultRecipientId: typeof parsed.defaultRecipientId === "string" ? parsed.defaultRecipientId : undefined,
            orders: Array.isArray(parsed.orders) ? parsed.orders.map(order => ({ ...order, usage: Array.isArray(order.usage) ? order.usage : [] })) : [],
        };
    } catch {
        return { ...EMPTY_STATE, addresses: {} };
    }
}

export function saveOtodokeState(state: OtodokeState): OtodokeState {
    const next: OtodokeState = {
        ...state,
        viewed: state.viewed.slice(0, MAX_VIEWED),
        orders: state.orders.slice(0, MAX_ORDERS),
    };
    kvSet(STORE_KEY, JSON.stringify(next));
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(OTODOKE_UPDATED_EVENT));
    return next;
}

export function updateOtodokeState(updater: (state: OtodokeState) => OtodokeState): OtodokeState {
    return saveOtodokeState(updater(loadOtodokeState()));
}

export function makeOtodokeId(prefix: string): string {
    return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/** 订单号：OT-年月-随机，看起来像网购的注文番号 */
export function makeOrderNumber(now = new Date()): string {
    const ym = `${String(now.getFullYear()).slice(2)}${String(now.getMonth() + 1).padStart(2, "0")}`;
    const random = () => String(Math.floor(Math.random() * 10_000)).padStart(4, "0");
    return `OT-${ym}-${random()}-${random()}`;
}

// ── 商品 ───────────────────────────────────────────

export function findOtodokeProduct(productId: string, state = loadOtodokeState()): OtodokeProduct | null {
    const pools = [state.shelf?.items ?? [], state.search?.items ?? [], state.customProducts, state.viewed];
    for (const pool of pools) {
        const found = pool.find(item => item.id === productId);
        if (found) return found;
    }
    const ordered = state.orders.find(order => order.item.productId === productId);
    if (!ordered) return null;
    return {
        id: ordered.item.productId,
        title: ordered.item.title,
        brand: ordered.item.brand,
        price: ordered.item.price,
        rating: 4.5,
        reviewCount: 0,
        emoji: ordered.item.emoji,
        category: ordered.item.category,
        tagline: "",
        detail: ordered.item.detail,
        badges: [],
        custom: ordered.item.custom,
        createdAt: ordered.createdAt,
    };
}

export function rememberViewedProduct(product: OtodokeProduct): void {
    updateOtodokeState(state => ({
        ...state,
        viewed: [product, ...state.viewed.filter(item => item.id !== product.id)],
    }));
}

export function saveCustomProduct(product: OtodokeProduct): OtodokeProduct {
    updateOtodokeState(state => ({
        ...state,
        customProducts: [product, ...state.customProducts.filter(item => item.id !== product.id)],
    }));
    return product;
}

export function deleteCustomProduct(productId: string): void {
    updateOtodokeState(state => ({ ...state, customProducts: state.customProducts.filter(item => item.id !== productId) }));
}

// ── 地址 ───────────────────────────────────────────

export function getOtodokeAddress(characterId: string, state = loadOtodokeState()): OtodokeAddress | null {
    return state.addresses[characterId] ?? null;
}

export function saveOtodokeAddress(address: OtodokeAddress): void {
    updateOtodokeState(state => ({ ...state, addresses: { ...state.addresses, [address.characterId]: address } }));
}

export function setDefaultOtodokeRecipient(characterId: string): void {
    updateOtodokeState(state => ({ ...state, defaultRecipientId: characterId }));
}

const EAST_ASIAN_ORDER = ["中国", "台湾", "香港", "澳門", "マカオ", "韓国"];

/** 一行的简短地址（「东京都杉并区荻窪」「New York, NY」），用在「お届け先」栏。 */
export function formatAddressShort(address: OtodokeAddress): string {
    const country = address.country.trim();
    if (!country || country === "日本" || EAST_ASIAN_ORDER.some(name => country.includes(name))) return `${address.region}${address.city}`;
    return [address.city, address.region].map(part => part.trim()).filter(Boolean).join(", ");
}

/** 按当地习惯排地址：日本和东亚从大到小，其他地方从门牌到国家。 */
export function formatAddressLines(address: OtodokeAddress): string[] {
    const postal = address.postalCode.replace(/^〒\s*/, "").trim();
    const country = address.country.trim();
    if (!country || country === "日本") {
        return [postal ? `〒${postal}` : "", `${address.region}${address.city}${address.line1}`.trim(), address.line2?.trim() || ""].filter(Boolean);
    }
    if (EAST_ASIAN_ORDER.some(name => country.includes(name))) {
        return [[country, postal].filter(Boolean).join(" "), `${address.region}${address.city}${address.line1}`.trim(), address.line2?.trim() || ""].filter(Boolean);
    }
    return [
        [address.line1, address.line2].map(part => part?.trim()).filter(Boolean).join(", "),
        [address.city, address.region, postal].map(part => part?.trim()).filter(Boolean).join(", "),
        country,
    ].filter(Boolean);
}

// ── 订单 ───────────────────────────────────────────

export function addOtodokeOrder(order: OtodokeOrder): OtodokeOrder {
    updateOtodokeState(state => ({ ...state, orders: [order, ...state.orders.filter(item => item.id !== order.id)] }));
    return order;
}

export function updateOtodokeOrder(orderId: string, updater: (order: OtodokeOrder) => OtodokeOrder): OtodokeOrder | null {
    let updated: OtodokeOrder | null = null;
    updateOtodokeState(state => ({
        ...state,
        orders: state.orders.map(order => {
            if (order.id !== orderId) return order;
            updated = updater(order);
            return updated;
        }),
    }));
    return updated;
}

export function findOtodokeOrder(orderId: string): OtodokeOrder | null {
    return loadOtodokeState().orders.find(order => order.id === orderId) ?? null;
}

/** 按物流时间线算现在走到哪一步（时间线在下单时就排好了，到点自动推进）。 */
export function currentOtodokeStage(order: OtodokeOrder, nowMs = Date.now()): OtodokeShipmentStage {
    let stage: OtodokeShipmentStage = "ordered";
    for (const event of order.tracking) {
        if (Date.parse(event.at) <= nowMs) stage = event.stage;
    }
    return stage;
}

export function isOtodokeDelivered(order: OtodokeOrder, nowMs = Date.now()): boolean {
    return !order.canceledAt && Date.parse(order.delivery.eta) <= nowMs;
}

export function latestOtodokeUsage(order: OtodokeOrder) {
    return order.usage.length > 0 ? order.usage[order.usage.length - 1] : null;
}

function formatShortDate(iso: string, timeZone?: string): string {
    try {
        return new Intl.DateTimeFormat("ja-JP", { timeZone, month: "numeric", day: "numeric" }).format(new Date(iso));
    } catch {
        return new Date(iso).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" });
    }
}

/**
 * 写进角色提示词的「收到的东西」：还在用的、以及最近一周内用完的。
 * 聊天时 TA 知道自己手上有什么、用得怎么样，会自然提起。
 */
export function formatOtodokeGiftsForPrompt(characterId: string): string {
    const nowMs = Date.now();
    const received = loadOtodokeState().orders
        .filter(order => order.characterId === characterId && order.feedbackDoneAt && isOtodokeDelivered(order, nowMs))
        .filter(order => {
            const usage = latestOtodokeUsage(order);
            if (!usage) return true;
            if (!OTODOKE_USAGE_STATES[usage.state]?.terminal) return true;
            return nowMs - Date.parse(usage.at) < 7 * 24 * 3600_000;
        })
        .slice(0, 6);
    if (received.length === 0) return "";
    const lines = received.map(order => {
        const usage = latestOtodokeUsage(order);
        const when = formatShortDate(order.delivery.eta, order.delivery.timeZone);
        const state = usage ? (OTODOKE_USAGE_STATES[usage.state]?.label ?? usage.status) : "收到了";
        const detail = usage?.detail ? `——${usage.detail}` : "";
        return `- ${order.item.emoji}「${order.item.title}」（${when} 收到）：${usage?.status || state}${detail}`;
    });
    return [
        "【{{user}}在网购 App「おとどけ」送你的东西】",
        ...lines,
        "这些是你真的收到、手边有的东西和现在的使用状况；聊到相关话题时可以自然地提起，不用每次都说。",
    ].join("\n");
}
