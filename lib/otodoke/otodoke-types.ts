/**
 * 「おとどけ」：给角色订东西的日系网购 App。
 * 商品由 AI 生成（也能自己写一件），收件地址是每个角色的一张地址卡；
 * 真实配送时间，送到那一刻角色在私聊里道谢、写买家评价，之后使用状况会更新，
 * 东西进「夢の跡」（衣服进衣装柜）。不扣钱包里的钱。
 */

export type OtodokeCategory = "fashion" | "beauty" | "food" | "home" | "hobby" | "gadget" | "flower" | "other";

export const OTODOKE_CATEGORIES: { id: OtodokeCategory; label: string; tone: string }[] = [
    { id: "fashion", label: "ファッション", tone: "rose" },
    { id: "beauty", label: "コスメ・美容", tone: "peach" },
    { id: "food", label: "食品・スイーツ", tone: "amber" },
    { id: "home", label: "暮らし・インテリア", tone: "sage" },
    { id: "hobby", label: "ホビー・本", tone: "lilac" },
    { id: "gadget", label: "ガジェット", tone: "slate" },
    { id: "flower", label: "花・ギフト", tone: "pink" },
    { id: "other", label: "その他", tone: "sand" },
];

export function otodokeCategoryLabel(category: OtodokeCategory): string {
    return OTODOKE_CATEGORIES.find(item => item.id === category)?.label ?? "その他";
}

export function otodokeCategoryTone(category: OtodokeCategory): string {
    return OTODOKE_CATEGORIES.find(item => item.id === category)?.tone ?? "sand";
}

export function normalizeOtodokeCategory(value: unknown): OtodokeCategory {
    const text = String(value ?? "").trim().toLowerCase();
    return (OTODOKE_CATEGORIES.find(item => item.id === text)?.id) ?? "other";
}

export type OtodokeProduct = {
    id: string;
    title: string;
    brand: string;
    /** 日元，整数 */
    price: number;
    /** 参考价格（比售价高时显示折扣） */
    listPrice?: number;
    rating: number;
    reviewCount: number;
    emoji: string;
    category: OtodokeCategory;
    tagline: string;
    /** 商品说明：每行一条（「・」开头） */
    detail: string;
    badges: string[];
    /** 用户自己写的商品 */
    custom?: boolean;
    /** 首页「送给 TA 的推荐」 */
    pick?: boolean;
    createdAt: string;
};

export type OtodokeAddress = {
    characterId: string;
    /** 收件人（角色名） */
    name: string;
    country: string;
    postalCode: string;
    region: string;
    city: string;
    line1: string;
    line2?: string;
    phone: string;
    note?: string;
    source: "ai" | "manual" | "fallback";
    updatedAt: string;
};

export type OtodokeDeliveryOption = "express" | "tomorrow" | "scheduled";

export const OTODOKE_TIME_SLOTS: { id: string; label: string; start: number; end: number }[] = [
    { id: "am", label: "午前中", start: 8, end: 12 },
    { id: "14", label: "14〜16時", start: 14, end: 16 },
    { id: "16", label: "16〜18時", start: 16, end: 18 },
    { id: "18", label: "18〜20時", start: 18, end: 20 },
    { id: "19", label: "19〜21時", start: 19, end: 21 },
];

export type OtodokeShipmentStage = "ordered" | "preparing" | "shipped" | "out_for_delivery" | "delivered";

export const OTODOKE_STAGE_LABELS: Record<OtodokeShipmentStage, string> = {
    ordered: "注文確定",
    preparing: "出荷準備中",
    shipped: "発送済み",
    out_for_delivery: "配達中",
    delivered: "配達完了",
};

export type OtodokeTrackingEvent = {
    stage: OtodokeShipmentStage;
    at: string;
    label: string;
    place?: string;
};

export type OtodokeUsageState = "new" | "using" | "favorite" | "displayed" | "stored" | "finished" | "broken" | "shared";

export const OTODOKE_USAGE_STATES: Record<OtodokeUsageState, { label: string; terminal: boolean }> = {
    new: { label: "まだ開けてない", terminal: false },
    using: { label: "使ってる", terminal: false },
    favorite: { label: "愛用中", terminal: false },
    displayed: { label: "飾ってる", terminal: false },
    stored: { label: "大事にしまってる", terminal: false },
    finished: { label: "使い切った", terminal: true },
    broken: { label: "壊れちゃった", terminal: true },
    shared: { label: "みんなで分けた", terminal: true },
};

export function normalizeOtodokeUsageState(value: unknown): OtodokeUsageState {
    const text = String(value ?? "").trim().toLowerCase();
    return text in OTODOKE_USAGE_STATES ? text as OtodokeUsageState : "using";
}

export type OtodokeUsageEntry = {
    at: string;
    state: OtodokeUsageState;
    /** 一句话状况（角色的口吻） */
    status: string;
    detail: string;
};

export type OtodokeReview = {
    stars: number;
    title: string;
    body: string;
    at: string;
};

export type OtodokeWrapping = "none" | "standard" | "premium";

export const OTODOKE_WRAPPING_LABELS: Record<OtodokeWrapping, string> = {
    none: "ラッピングなし",
    standard: "ギフトラッピング",
    premium: "プレミアムボックス",
};

export type OtodokeOrderItem = {
    productId: string;
    title: string;
    brand: string;
    price: number;
    emoji: string;
    category: OtodokeCategory;
    detail: string;
    custom?: boolean;
};

export type OtodokeOrder = {
    id: string;
    characterId: string;
    recipient: OtodokeAddress;
    item: OtodokeOrderItem;
    quantity: number;
    giftMessage?: string;
    wrapping: OtodokeWrapping;
    delivery: {
        option: OtodokeDeliveryOption;
        /** 收件人当地时间写的约定，比如「12月12日(金) 午前中」 */
        promisedLabel: string;
        eta: string;
        timeZone: string;
        /** 配达方式：置き配 / 手渡し / 宅配ボックス */
        handoff: string;
    };
    tracking: OtodokeTrackingEvent[];
    createdAt: string;
    /** 到货后的处理（私聊卡片 + 道谢、评价、物品）开始时间：防止重复处理 */
    feedbackStartedAt?: string;
    feedbackDoneAt?: string;
    feedbackError?: string;
    chatMessageId?: string;
    review?: OtodokeReview;
    usage: OtodokeUsageEntry[];
    nextUsageAt?: string;
    yumeItemId?: string;
    wardrobeOutfitId?: string;
    /** 用户取消（只能在发货前） */
    canceledAt?: string;
    /** 用户最后一次看这个订单的时间（之后有新的使用状况就标 NEW） */
    seenAt?: string;
};

export type OtodokeShelf = {
    items: OtodokeProduct[];
    generatedAt: string;
    /** 「送给 TA 的推荐」是按谁的人设挑的 */
    pickFor?: { characterId: string; name: string };
};

export type OtodokeSearch = OtodokeShelf & { query: string };

export type OtodokeState = {
    shelf: OtodokeShelf | null;
    search: OtodokeSearch | null;
    viewed: OtodokeProduct[];
    customProducts: OtodokeProduct[];
    addresses: Record<string, OtodokeAddress>;
    defaultRecipientId?: string;
    orders: OtodokeOrder[];
};
