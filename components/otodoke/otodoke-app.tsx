"use client";

import {
    Check,
    ChevronLeft,
    ChevronRight,
    Gift,
    House,
    Loader2,
    MapPin,
    MessageCircle,
    Minus,
    Package,
    PackageCheck,
    Pencil,
    Plus,
    ReceiptText,
    RefreshCw,
    Search,
    Shirt,
    Sparkles,
    Store,
    Trash2,
    Truck,
    X,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import { consumeAppLaunchParams, openAppWith, openChatAt } from "@/lib/app-launch";
import { loadCharacters } from "@/lib/character-storage";
import type { Character } from "@/lib/character-types";
import { loadChatContacts, loadChatSessions } from "@/lib/chat-storage";
import {
    describeFastestDelivery,
    formatLocalClock,
    formatLocalDateTime,
    isForeignTimeZone,
    listScheduleDays,
    resolveDeliveryTimeZone,
} from "@/lib/otodoke/otodoke-delivery";
import {
    canCancelOtodokeOrder,
    cancelOtodokeOrder,
    createCustomProduct,
    ensureOtodokeAddresses,
    fallbackOtodokeAddress,
    generateOtodokeAddresses,
    generateOtodokeShelf,
    hasOtodokeOrderNews,
    markOtodokeOrderSeen,
    placeOtodokeOrder,
    processOtodoke,
    runOtodokeReceipt,
    searchOtodokeProducts,
} from "@/lib/otodoke/otodoke-engine";
import {
    OTODOKE_UPDATED_EVENT,
    currentOtodokeStage,
    deleteCustomProduct,
    findOtodokeProduct,
    formatAddressLines,
    formatAddressShort,
    latestOtodokeUsage,
    loadOtodokeState,
    rememberViewedProduct,
    saveCustomProduct,
    saveOtodokeAddress,
    setDefaultOtodokeRecipient,
} from "@/lib/otodoke/otodoke-storage";
import {
    OTODOKE_CATEGORIES,
    OTODOKE_STAGE_LABELS,
    OTODOKE_TIME_SLOTS,
    OTODOKE_USAGE_STATES,
    OTODOKE_WRAPPING_LABELS,
    otodokeCategoryLabel,
    otodokeCategoryTone,
    type OtodokeAddress,
    type OtodokeCategory,
    type OtodokeDeliveryOption,
    type OtodokeOrder,
    type OtodokeProduct,
    type OtodokeShipmentStage,
    type OtodokeState,
    type OtodokeWrapping,
} from "@/lib/otodoke/otodoke-types";
import { worldlineSuffix } from "@/lib/worldline/worldline-storage";

type Props = {
    onClose: () => void;
    onNotice?: (message: string) => void;
};

type View =
    | { type: "home" }
    | { type: "search" }
    | { type: "product"; productId: string }
    | { type: "custom" }
    | { type: "checkout" }
    | { type: "addresses"; mode: "select" | "manage"; target?: "draft" | "default" }
    | { type: "addressEdit"; characterId: string }
    | { type: "complete"; orderId: string }
    | { type: "orders" }
    | { type: "order"; orderId: string };

type Draft = {
    productId: string;
    recipientId: string;
    quantity: number;
    option: OtodokeDeliveryOption;
    dayOffset: number;
    slotId: string;
    wrapping: OtodokeWrapping;
    giftMessage: string;
};

type Busy = "shelf" | "search" | "address" | null;

const STAGE_ORDER: OtodokeShipmentStage[] = ["ordered", "preparing", "shipped", "out_for_delivery", "delivered"];
const STAGE_SHORT: Record<OtodokeShipmentStage, string> = {
    ordered: "注文確定",
    preparing: "準備中",
    shipped: "発送",
    out_for_delivery: "配達中",
    delivered: "配達完了",
};

// 一次会话里只自动跑一次（没配 API 时别每次打开都失败一遍）
let autoShelfTried = false;
let autoAddressTried = false;

const yen = (value: number) => `¥${Math.max(0, Math.round(value)).toLocaleString("ja-JP")}`;

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error || "エラーが発生しました");
}

function localStamp(iso: string): string {
    const date = new Date(iso);
    return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function displayName(character: Character | undefined, fallback = "お届け先"): string {
    return character ? `${character.name}${worldlineSuffix(character.id)}` : fallback;
}

// ── 小部件 ─────────────────────────────────────────

function Avatar({ character, size = 34 }: { character?: Character; size?: number }) {
    if (character?.avatar) {
        // eslint-disable-next-line @next/next/no-img-element
        return <img className="otd-avatar" src={character.avatar} alt="" style={{ width: size, height: size }} />;
    }
    return <span className="otd-avatar" style={{ width: size, height: size }}>{(character?.name || "?").slice(0, 1)}</span>;
}

function Stars({ value, count, small }: { value: number; count?: number; small?: boolean }) {
    const width = `${(Math.max(0, Math.min(5, value)) / 5) * 100}%`;
    return (
        <span className={`otd-stars${small ? " is-small" : ""}`} aria-label={`星 ${value}`}>
            <span className="otd-stars-track">★★★★★<span className="otd-stars-fill" style={{ width }}>★★★★★</span></span>
            {count !== undefined && <small>{count.toLocaleString("ja-JP")}</small>}
        </span>
    );
}

function Thumb({ emoji, category, size = "md", badge }: { emoji: string; category: OtodokeCategory; size?: "sm" | "md" | "lg"; badge?: string }) {
    return (
        <span className={`otd-thumb is-${size}`} data-tone={otodokeCategoryTone(category)}>
            <span className="otd-thumb-emoji">{emoji}</span>
            {badge && <em className="otd-badge" data-badge={badge}>{badge}</em>}
        </span>
    );
}

function Price({ product, large }: { product: OtodokeProduct; large?: boolean }) {
    const off = product.listPrice && product.listPrice > product.price ? Math.round((1 - product.price / product.listPrice) * 100) : 0;
    return (
        <span className={`otd-price${large ? " is-large" : ""}`}>
            {off > 0 && <em>-{off}%</em>}
            {product.price > 0 ? <b>{yen(product.price)}</b> : <b className="is-free">非売品</b>}
            {off > 0 && product.listPrice && <s>{large ? "参考価格: " : ""}{yen(product.listPrice)}</s>}
        </span>
    );
}

function ProductCard({ product, timeZone, onOpen, compact }: { product: OtodokeProduct; timeZone: string; onOpen: () => void; compact?: boolean }) {
    return (
        <button type="button" className={`otd-card${compact ? " is-compact" : ""}`} onClick={onOpen}>
            <Thumb emoji={product.emoji} category={product.category} size={compact ? "sm" : "md"} badge={product.badges[0]} />
            <span className="otd-card-title">{product.title}</span>
            {product.rating > 0 && <Stars value={product.rating} count={product.reviewCount} small />}
            <Price product={product} />
            {!compact && <small className="otd-card-eta"><Truck size={12} />{describeFastestDelivery(timeZone)}</small>}
        </button>
    );
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
    return (
        <section className="otd-section">
            <div className="otd-section-head"><h3>{title}</h3>{action}</div>
            {children}
        </section>
    );
}

function StageBar({ order, now }: { order: OtodokeOrder; now: number }) {
    const stage = currentOtodokeStage(order, now);
    const index = STAGE_ORDER.indexOf(stage);
    return (
        <ol className="otd-stagebar" data-done={stage === "delivered" || undefined}>
            {STAGE_ORDER.map((item, position) => (
                <li key={item} data-state={position < index ? "past" : position === index ? "now" : "next"}>
                    <i />
                    <span>{STAGE_SHORT[item]}</span>
                </li>
            ))}
        </ol>
    );
}

function orderStatus(order: OtodokeOrder, now: number): { label: string; sub: string; tone: "teal" | "green" | "gray" | "amber" } {
    if (order.canceledAt) return { label: "キャンセル済み", sub: `${localStamp(order.canceledAt)} にキャンセルしました`, tone: "gray" };
    const stage = currentOtodokeStage(order, now);
    const eta = Date.parse(order.delivery.eta);
    if (stage === "delivered") {
        return { label: "配達完了", sub: `${formatLocalDateTime(eta, order.delivery.timeZone)} ${order.delivery.handoff}`, tone: "green" };
    }
    if (stage === "out_for_delivery") return { label: "配達中", sub: `本日お届け予定 · ${order.delivery.promisedLabel}`, tone: "amber" };
    return { label: OTODOKE_STAGE_LABELS[stage], sub: `お届け予定: ${order.delivery.promisedLabel}`, tone: "teal" };
}

function AddressBlock({ address, compact }: { address: OtodokeAddress; compact?: boolean }) {
    const lines = formatAddressLines(address);
    return (
        <div className={`otd-address-lines${compact ? " is-compact" : ""}`}>
            {(compact ? lines.slice(0, 2) : lines).map(line => <span key={line}>{line}</span>)}
            {!compact && address.phone && <span>電話番号: {address.phone}</span>}
            {!compact && address.note && <span className="otd-address-note">配達メモ: {address.note}</span>}
        </div>
    );
}

// ── 主体 ───────────────────────────────────────────

export function OtodokeApp({ onClose }: Props) {
    const [stack, setStack] = useState<View[]>([{ type: "home" }]);
    const [version, setVersion] = useState(0);
    // 只用来定时刷新（物流节点到点推进）；渲染时直接取当前时间
    const [tick, setTick] = useState(0);
    const [busy, setBusy] = useState<Busy>(null);
    const [error, setError] = useState("");
    const [query, setQuery] = useState("");
    const [category, setCategory] = useState<OtodokeCategory | "all">("all");
    const [draft, setDraft] = useState<Draft | null>(null);
    const bodyRef = useRef<HTMLDivElement>(null);

    const view = stack[stack.length - 1];
    const push = (next: View) => {
        setError("");
        setStack(current => [...current, next]);
    };
    const back = () => {
        setError("");
        if (stack.length <= 1) onClose();
        else setStack(current => current.slice(0, -1));
    };
    const goRoot = (next: View) => {
        setError("");
        setStack([next]);
    };

    useEffect(() => {
        const bump = () => setVersion(value => value + 1);
        window.addEventListener(OTODOKE_UPDATED_EVENT, bump);
        const timer = window.setInterval(() => setTick(value => value + 1), 20_000);
        return () => {
            window.removeEventListener(OTODOKE_UPDATED_EVENT, bump);
            window.clearInterval(timer);
        };
    }, []);

    // 从聊天卡片打开：直接进订单详情
    useEffect(() => {
        const apply = () => {
            const launch = consumeAppLaunchParams("otodoke");
            if (launch?.orderId) setStack([{ type: "orders" }, { type: "order", orderId: launch.orderId }]);
        };
        apply();
        window.addEventListener("app-launch-params", apply);
        return () => window.removeEventListener("app-launch-params", apply);
    }, []);

    // 每个角色补上地址卡；首次打开时自动让 AI 写地址、排商品
    useEffect(() => {
        const addresses = ensureOtodokeAddresses();
        void processOtodoke().catch(() => undefined);
        const fallbackIds = addresses.filter(address => address.source === "fallback").map(address => address.characterId);
        if (!autoAddressTried && fallbackIds.length > 0) {
            autoAddressTried = true;
            setBusy(current => current ?? "address");
            void generateOtodokeAddresses(fallbackIds)
                .catch(() => undefined)
                .finally(() => setBusy(current => (current === "address" ? null : current)));
        }
        if (!autoShelfTried && !loadOtodokeState().shelf) {
            autoShelfTried = true;
            const state = loadOtodokeState();
            const recipientId = state.defaultRecipientId ?? loadCharacters()[0]?.id;
            setBusy("shelf");
            void generateOtodokeShelf(recipientId)
                .catch(err => setError(errorText(err)))
                .finally(() => setBusy(current => (current === "shelf" ? null : current)));
        }
    }, []);

    useEffect(() => {
        bodyRef.current?.scrollTo({ top: 0 });
    }, [view]);

    void version;
    void tick;
    const now = Date.now();
    const state: OtodokeState = loadOtodokeState();
    const characters = loadCharacters();
    const contactIds = new Set(loadChatContacts().map(contact => contact.characterId));
    const findChar = (id?: string) => characters.find(character => character.id === id);
    const addressFor = (characterId: string): OtodokeAddress => {
        const saved = state.addresses[characterId] ?? fallbackOtodokeAddress(characterId);
        const character = findChar(characterId);
        return character && saved.source !== "manual" ? { ...saved, name: character.name } : saved;
    };
    const recipientId = state.defaultRecipientId && findChar(state.defaultRecipientId) ? state.defaultRecipientId : characters[0]?.id;
    const recipient = findChar(recipientId);
    const recipientTz = resolveDeliveryTimeZone(recipient?.timeZone);
    const ordersWithNews = state.orders.filter(order => hasOtodokeOrderNews(order)).length;

    const openProduct = (product: OtodokeProduct) => push({ type: "product", productId: product.id });

    const refreshShelf = async (forId = recipientId) => {
        setBusy("shelf");
        setError("");
        try {
            await generateOtodokeShelf(forId);
        } catch (err) {
            setError(errorText(err));
        } finally {
            setBusy(null);
        }
    };

    const runSearch = async (event?: FormEvent) => {
        event?.preventDefault();
        const keyword = query.trim();
        if (!keyword) return;
        if (view.type !== "search") push({ type: "search" });
        setBusy("search");
        setError("");
        try {
            await searchOtodokeProducts(keyword);
        } catch (err) {
            setError(errorText(err));
        } finally {
            setBusy(null);
        }
    };

    const startCheckout = (product: OtodokeProduct, quantity: number) => {
        if (!recipientId) {
            setError("先に「角色」でキャラクターを作ってください。");
            return;
        }
        setDraft({
            productId: product.id,
            recipientId,
            quantity,
            option: "express",
            dayOffset: 1,
            slotId: OTODOKE_TIME_SLOTS[0].id,
            wrapping: "standard",
            giftMessage: "",
        });
        push({ type: "checkout" });
    };

    // ── 头部 ──
    const header = (options: { title?: string; search?: boolean; close?: boolean }) => (
        <header className="otd-head">
            <div className="otd-head-row">
                <button type="button" className="otd-icon-btn" onClick={options.close ? onClose : back} aria-label={options.close ? "閉じる" : "戻る"}>
                    {options.close ? <X size={22} /> : <ChevronLeft size={24} />}
                </button>
                {options.title
                    ? <div className="otd-head-title">{options.title}</div>
                    : <div className="otd-logo"><Package size={20} strokeWidth={2.2} /><b>おとどけ</b><small>otodoke</small></div>}
                <span className="otd-head-spacer" />
            </div>
            {options.search && (
                <form className="otd-search" onSubmit={runSearch}>
                    <Search size={17} />
                    <input value={query} onChange={event => setQuery(event.target.value)} placeholder="おとどけで探す" enterKeyHint="search" />
                    {query && <button type="button" className="otd-search-clear" onClick={() => setQuery("")} aria-label="クリア"><X size={15} /></button>}
                    <button type="submit" className="otd-search-go" disabled={!query.trim() || busy === "search"}>検索</button>
                </form>
            )}
        </header>
    );

    const deliverTo = (target: "draft" | "default" = "default") => (
        <button type="button" className="otd-deliver-to" onClick={() => push({ type: "addresses", mode: "select", target })}>
            <MapPin size={16} />
            {recipient
                ? <span><b>{displayName(recipient)}さん</b>へお届け · {formatAddressShort(addressFor(recipient.id))}</span>
                : <span>お届け先がありません</span>}
            <ChevronRight size={16} />
        </button>
    );

    const tabs = (active: "home" | "orders" | "addresses") => (
        <nav className="otd-tabs">
            <button type="button" data-active={active === "home" || undefined} onClick={() => goRoot({ type: "home" })}><House size={21} /><span>ホーム</span></button>
            <button type="button" data-active={active === "orders" || undefined} onClick={() => goRoot({ type: "orders" })}>
                <ReceiptText size={21} /><span>注文履歴</span>{ordersWithNews > 0 && <i className="otd-dot" />}
            </button>
            <button type="button" data-active={active === "addresses" || undefined} onClick={() => goRoot({ type: "addresses", mode: "manage" })}><MapPin size={21} /><span>お届け先</span></button>
        </nav>
    );

    const errorBox = error ? <div className="otd-error" role="alert">{error}</div> : null;

    // ── ホーム ──
    if (view.type === "home") {
        const shelf = state.shelf;
        const items = shelf?.items ?? [];
        const filtered = category === "all" ? items : items.filter(item => item.category === category);
        const picks = items.filter(item => item.pick);
        const viewed = state.viewed.slice(0, 10);
        const pickFor = shelf?.pickFor;
        return (
            <section className="otd-app">
                {header({ search: true, close: true })}
                {deliverTo()}
                <div className="otd-body" ref={bodyRef}>
                    <div className="otd-chips" role="tablist">
                        <button type="button" data-active={category === "all" || undefined} onClick={() => setCategory("all")}>すべて</button>
                        {OTODOKE_CATEGORIES.filter(item => item.id !== "other").map(item => (
                            <button key={item.id} type="button" data-tone={item.tone} data-active={category === item.id || undefined} onClick={() => setCategory(item.id)}>{item.label}</button>
                        ))}
                    </div>
                    {errorBox}
                    {busy === "shelf" && items.length === 0 && (
                        <div className="otd-loading"><Loader2 className="otd-spin" size={22} /><span>おすすめ商品を探しています…</span></div>
                    )}
                    {!shelf && busy !== "shelf" && (
                        <div className="otd-empty">
                            <Store size={34} />
                            <p>商品はAIが毎回ちがうものを並べます。</p>
                            <button type="button" className="otd-btn is-primary" onClick={() => void refreshShelf()}><Sparkles size={16} />おすすめを読み込む</button>
                        </div>
                    )}
                    {category === "all" && picks.length > 0 && pickFor && (
                        <Section
                            title={`${pickFor.name}さんへのギフトに`}
                            action={recipient && recipient.id !== pickFor.characterId
                                ? <button type="button" className="otd-link" onClick={() => void refreshShelf(recipient.id)} disabled={busy === "shelf"}>{recipient.name}さん向けに選び直す</button>
                                : undefined}
                        >
                            <div className="otd-hscroll">
                                {picks.map(product => <ProductCard key={product.id} product={product} timeZone={recipientTz} onOpen={() => openProduct(product)} compact />)}
                            </div>
                        </Section>
                    )}
                    {category === "all" && viewed.length > 0 && (
                        <Section title="最近チェックした商品">
                            <div className="otd-hscroll">
                                {viewed.map(product => <ProductCard key={product.id} product={product} timeZone={recipientTz} onOpen={() => openProduct(product)} compact />)}
                            </div>
                        </Section>
                    )}
                    {category === "all" && (
                        <Section title="マイ出品" action={<button type="button" className="otd-link" onClick={() => push({ type: "custom" })}><Plus size={14} />出品する</button>}>
                            {state.customProducts.length === 0
                                ? <button type="button" className="otd-custom-cta" onClick={() => push({ type: "custom" })}><Pencil size={18} /><span><b>贈りたいものを自分で書く</b><small>手作りのもの、どこにも売っていないもの、なんでも。</small></span><ChevronRight size={16} /></button>
                                : (
                                    <div className="otd-hscroll">
                                        {state.customProducts.map(product => <ProductCard key={product.id} product={product} timeZone={recipientTz} onOpen={() => openProduct(product)} compact />)}
                                    </div>
                                )}
                        </Section>
                    )}
                    {items.length > 0 && (
                        <Section title={category === "all" ? "おすすめ商品" : otodokeCategoryLabel(category)}>
                            {filtered.length === 0
                                ? <p className="otd-muted">このカテゴリの商品はまだありません。</p>
                                : <div className="otd-grid">{filtered.map(product => <ProductCard key={product.id} product={product} timeZone={recipientTz} onOpen={() => openProduct(product)} />)}</div>}
                            <button type="button" className="otd-btn is-ghost otd-refresh" onClick={() => void refreshShelf()} disabled={busy === "shelf"}>
                                {busy === "shelf" ? <Loader2 className="otd-spin" size={16} /> : <RefreshCw size={16} />}
                                商品を入れ替える
                            </button>
                        </Section>
                    )}
                </div>
                {tabs("home")}
            </section>
        );
    }

    // ── 検索結果 ──
    if (view.type === "search") {
        const result = state.search;
        return (
            <section className="otd-app">
                {header({ search: true })}
                {deliverTo()}
                <div className="otd-body" ref={bodyRef}>
                    {errorBox}
                    {busy === "search" && <div className="otd-loading"><Loader2 className="otd-spin" size={22} /><span>「{query.trim()}」を検索しています…</span></div>}
                    {busy !== "search" && result && (
                        <>
                            <p className="otd-result-count">「{result.query}」の検索結果 {result.items.length}件</p>
                            <div className="otd-list">
                                {result.items.map(product => (
                                    <button key={product.id} type="button" className="otd-row-product" onClick={() => openProduct(product)}>
                                        <Thumb emoji={product.emoji} category={product.category} badge={product.badges[0]} />
                                        <span className="otd-row-product-text">
                                            <span className="otd-card-title">{product.title}</span>
                                            <small className="otd-brand">{product.brand}</small>
                                            {product.rating > 0 && <Stars value={product.rating} count={product.reviewCount} small />}
                                            <Price product={product} />
                                            <small className="otd-card-eta"><Truck size={12} />{describeFastestDelivery(recipientTz)}</small>
                                        </span>
                                    </button>
                                ))}
                            </div>
                        </>
                    )}
                    {busy !== "search" && !result && <p className="otd-muted otd-center">キーワードを入れて検索してください。</p>}
                </div>
                {tabs("home")}
            </section>
        );
    }

    // ── 商品ページ ──
    if (view.type === "product") {
        const product = findOtodokeProduct(view.productId, state);
        return (
            <ProductView
                key={view.productId}
                product={product}
                header={header({ search: true })}
                deliverTo={deliverTo()}
                recipient={recipient}
                recipientAddress={recipient ? addressFor(recipient.id) : null}
                recipientTz={recipientTz}
                orders={state.orders}
                characters={characters}
                errorBox={errorBox}
                bodyRef={bodyRef}
                onBuy={startCheckout}
                onChangeAddress={() => push({ type: "addresses", mode: "select", target: "default" })}
                onDelete={product?.custom ? () => {
                    deleteCustomProduct(product.id);
                    back();
                } : undefined}
            />
        );
    }

    // ── 自分で出品 ──
    if (view.type === "custom") {
        return (
            <CustomProductView
                header={header({ title: "贈りたいものを書く" })}
                onSave={product => {
                    saveCustomProduct(product);
                    setStack(current => [...current.slice(0, -1), { type: "product", productId: product.id }]);
                }}
            />
        );
    }

    // ── 注文内容の確認 ──
    if (view.type === "checkout") {
        const product = draft ? findOtodokeProduct(draft.productId, state) : null;
        const to = draft ? findChar(draft.recipientId) : undefined;
        if (!draft || !product || !to) {
            return (
                <section className="otd-app">
                    {header({ title: "注文内容の確認" })}
                    <div className="otd-body"><p className="otd-muted otd-center">注文する商品が見つかりません。</p></div>
                </section>
            );
        }
        return (
            <CheckoutView
                header={header({ title: "注文内容の確認" })}
                draft={draft}
                product={product}
                recipient={to}
                address={addressFor(to.id)}
                isContact={contactIds.has(to.id)}
                errorBox={errorBox}
                onChange={patch => setDraft(current => (current ? { ...current, ...patch } : current))}
                onChangeAddress={() => push({ type: "addresses", mode: "select", target: "draft" })}
                onPlace={() => {
                    try {
                        const order = placeOtodokeOrder({
                            product,
                            characterId: to.id,
                            quantity: draft.quantity,
                            giftMessage: draft.giftMessage,
                            wrapping: draft.wrapping,
                            option: draft.option,
                            schedule: draft.option === "scheduled" ? { dayOffset: draft.dayOffset, slotId: draft.slotId } : undefined,
                        });
                        setDraft(null);
                        setError("");
                        setStack([{ type: "home" }, { type: "complete", orderId: order.id }]);
                    } catch (err) {
                        setError(errorText(err));
                    }
                }}
            />
        );
    }

    // ── お届け先 ──
    if (view.type === "addresses") {
        const selecting = view.mode === "select";
        const currentId = selecting && view.target === "draft" ? draft?.recipientId : recipientId;
        const fallbackIds = characters.filter(character => (state.addresses[character.id]?.source ?? "fallback") === "fallback").map(character => character.id);
        return (
            <AddressListView
                key={`${view.mode}-${view.target ?? ""}`}
                header={header({ title: selecting ? "お届け先の選択" : "お届け先住所" })}
                characters={characters}
                addressFor={addressFor}
                defaultId={recipientId}
                currentId={currentId}
                selecting={selecting}
                contactIds={contactIds}
                busy={busy === "address"}
                fallbackCount={fallbackIds.length}
                errorBox={errorBox}
                onGenerate={async () => {
                    setBusy("address");
                    setError("");
                    try {
                        await generateOtodokeAddresses(fallbackIds);
                    } catch (err) {
                        setError(errorText(err));
                    } finally {
                        setBusy(null);
                    }
                }}
                onEdit={characterId => push({ type: "addressEdit", characterId })}
                onMakeDefault={characterId => setDefaultOtodokeRecipient(characterId)}
                onUse={characterId => {
                    if (view.target === "draft") setDraft(current => (current ? { ...current, recipientId: characterId } : current));
                    setDefaultOtodokeRecipient(characterId);
                    back();
                }}
                tabs={selecting ? null : tabs("addresses")}
                bodyRef={bodyRef}
            />
        );
    }

    if (view.type === "addressEdit") {
        const character = findChar(view.characterId);
        return (
            <AddressEditView
                key={view.characterId}
                header={header({ title: "住所の編集" })}
                character={character}
                address={addressFor(view.characterId)}
                onSave={address => {
                    saveOtodokeAddress(address);
                    back();
                }}
            />
        );
    }

    // ── 注文完了 ──
    if (view.type === "complete") {
        const order = state.orders.find(item => item.id === view.orderId);
        const to = findChar(order?.characterId);
        return (
            <section className="otd-app">
                {header({ title: "ご注文完了" })}
                <div className="otd-body" ref={bodyRef}>
                    {order && (
                        <div className="otd-complete">
                            <span className="otd-complete-icon"><Check size={34} strokeWidth={3} /></span>
                            <h2>ご注文ありがとうございます</h2>
                            <p>{displayName(to)}さんへのギフトを承りました。</p>
                            <div className="otd-complete-card">
                                <div className="otd-kv"><span>注文番号</span><b>{order.id}</b></div>
                                <div className="otd-kv"><span>お届け予定</span><b>{order.delivery.promisedLabel}</b></div>
                                <div className="otd-kv"><span>お届け先</span><b>{order.recipient.name}さん</b></div>
                                <div className="otd-complete-item">
                                    <Thumb emoji={order.item.emoji} category={order.item.category} size="sm" />
                                    <span>{order.item.title}{order.quantity > 1 ? ` ×${order.quantity}` : ""}</span>
                                </div>
                            </div>
                            <p className="otd-muted">届いたら{to?.name ?? "相手"}さんから反応があります。配送状況は注文履歴で確認できます。</p>
                            <button type="button" className="otd-btn is-primary is-wide" onClick={() => goRoot({ type: "orders" })}>注文履歴を見る</button>
                            <button type="button" className="otd-btn is-ghost is-wide" onClick={() => goRoot({ type: "home" })}>買い物を続ける</button>
                        </div>
                    )}
                </div>
            </section>
        );
    }

    // ── 注文履歴 ──
    if (view.type === "orders") {
        return (
            <section className="otd-app">
                {header({ title: "注文履歴", close: true })}
                <div className="otd-body" ref={bodyRef}>
                    {state.orders.length === 0 && (
                        <div className="otd-empty">
                            <PackageCheck size={34} />
                            <p>まだ注文がありません。</p>
                            <button type="button" className="otd-btn is-primary" onClick={() => goRoot({ type: "home" })}>商品を探す</button>
                        </div>
                    )}
                    {state.orders.map(order => {
                        const status = orderStatus(order, now);
                        const latest = latestOtodokeUsage(order);
                        const to = findChar(order.characterId);
                        return (
                            <button key={order.id} type="button" className="otd-order" onClick={() => push({ type: "order", orderId: order.id })}>
                                <div className="otd-order-head">
                                    <span>{localStamp(order.createdAt)} 注文</span>
                                    <span className="otd-order-to"><Avatar character={to} size={18} />{order.recipient.name}さんへ</span>
                                </div>
                                <div className="otd-order-status" data-tone={status.tone}>
                                    <b>{status.label}</b>
                                    <small>{status.sub}</small>
                                </div>
                                {!order.canceledAt && currentOtodokeStage(order, now) !== "delivered" && <StageBar order={order} now={now} />}
                                <div className="otd-order-item">
                                    <Thumb emoji={order.item.emoji} category={order.item.category} size="sm" />
                                    <span className="otd-order-title">{order.item.title}{order.quantity > 1 ? ` ×${order.quantity}` : ""}</span>
                                    {hasOtodokeOrderNews(order) && <em className="otd-new">NEW</em>}
                                    <ChevronRight size={16} />
                                </div>
                                {(order.review || latest) && (
                                    <div className="otd-order-feedback">
                                        {order.review && <Stars value={order.review.stars} small />}
                                        {latest && <span className="otd-usage-chip" data-state={latest.state}>{OTODOKE_USAGE_STATES[latest.state].label}</span>}
                                        {latest && <span className="otd-order-usage-text">{latest.status}</span>}
                                    </div>
                                )}
                            </button>
                        );
                    })}
                </div>
                {tabs("orders")}
            </section>
        );
    }

    // ── 注文の詳細 ──
    const order = state.orders.find(item => item.id === view.orderId);
    return (
        <OrderView
            key={view.orderId}
            header={header({ title: "注文の詳細" })}
            order={order ?? null}
            character={findChar(order?.characterId)}
            now={now}
            bodyRef={bodyRef}
            onReorder={product => push({ type: "product", productId: product.id })}
        />
    );
}

// ── 商品ページ ─────────────────────────────────────

function ProductView(props: {
    product: OtodokeProduct | null;
    header: ReactNode;
    deliverTo: ReactNode;
    recipient?: Character;
    recipientAddress: OtodokeAddress | null;
    recipientTz: string;
    orders: OtodokeOrder[];
    characters: Character[];
    errorBox: ReactNode;
    bodyRef: RefObject<HTMLDivElement | null>;
    onBuy: (product: OtodokeProduct, quantity: number) => void;
    onChangeAddress: () => void;
    onDelete?: () => void;
}) {
    const { product } = props;
    const [quantity, setQuantity] = useState(1);
    const [confirmDelete, setConfirmDelete] = useState(false);

    useEffect(() => {
        if (product) rememberViewedProduct(product);
        // 只在进入页面时记一次
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [product?.id]);

    if (!product) {
        return (
            <section className="otd-app">
                {props.header}
                <div className="otd-body"><p className="otd-muted otd-center">この商品は見つかりませんでした。</p></div>
            </section>
        );
    }
    const reviews = props.orders.filter(order => order.item.productId === product.id && order.review);
    const foreign = isForeignTimeZone(props.recipientTz);
    return (
        <section className="otd-app">
            {props.header}
            {props.deliverTo}
            <div className="otd-body otd-product" ref={props.bodyRef}>
                <div className="otd-product-brand">{product.custom ? "マイ出品" : <>ブランド: <span>{product.brand}</span></>}</div>
                <h1 className="otd-product-title">{product.title}</h1>
                {product.rating > 0 && <Stars value={product.rating} count={product.reviewCount} />}
                <div className="otd-product-hero">
                    <Thumb emoji={product.emoji} category={product.category} size="lg" />
                    {product.badges.length > 0 && (
                        <div className="otd-product-badges">{product.badges.map(badge => <em key={badge} className="otd-badge" data-badge={badge}>{badge}</em>)}</div>
                    )}
                </div>
                {product.tagline && <p className="otd-product-tagline">{product.tagline}</p>}
                <div className="otd-buybox">
                    <Price product={product} large />
                    <div className="otd-gift-note"><Gift size={14} />おとどけギフト · お支払いは不要です</div>
                    {props.recipient && props.recipientAddress && (
                        <button type="button" className="otd-buybox-ship" onClick={props.onChangeAddress}>
                            <Truck size={16} />
                            <span>
                                <b>{describeFastestDelivery(props.recipientTz)}</b>
                                <small>{props.recipient.name}さん · {formatAddressShort(props.recipientAddress)}{foreign ? `（現地時間 ${formatLocalClock(Date.now(), props.recipientTz)}）` : ""}</small>
                            </span>
                            <ChevronRight size={16} />
                        </button>
                    )}
                    <div className="otd-stock">在庫あり</div>
                    <label className="otd-qty">
                        <span>数量:</span>
                        <select value={quantity} onChange={event => setQuantity(Number(event.target.value))}>
                            {Array.from({ length: 9 }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1}</option>)}
                        </select>
                    </label>
                    {props.errorBox}
                    <button type="button" className="otd-btn is-primary is-wide" onClick={() => props.onBuy(product, quantity)} disabled={!props.recipient}>
                        <Gift size={17} />ギフトで贈る
                    </button>
                </div>
                {product.detail && (
                    <Section title="商品の説明">
                        <ul className="otd-detail">{product.detail.split("\n").filter(Boolean).map(line => <li key={line}>{line.replace(/^・/, "")}</li>)}</ul>
                    </Section>
                )}
                <Section title="おとどけギフトのレビュー">
                    {reviews.length === 0 && <p className="otd-muted">まだレビューはありません。贈った相手が使ってみたら、ここに感想が載ります。</p>}
                    {reviews.map(order => {
                        const reviewer = props.characters.find(character => character.id === order.characterId);
                        const review = order.review!;
                        return (
                            <article key={order.id} className="otd-review">
                                <div className="otd-review-who"><Avatar character={reviewer} size={26} /><b>{order.recipient.name}</b></div>
                                <div className="otd-review-head"><Stars value={review.stars} small /><b>{review.title}</b></div>
                                <small className="otd-muted">{formatLocalDateTime(Date.parse(review.at), order.delivery.timeZone)} にレビュー · ギフトで受け取り</small>
                                {review.body && <p>{review.body}</p>}
                            </article>
                        );
                    })}
                </Section>
                {props.onDelete && (
                    <div className="otd-danger-zone">
                        {confirmDelete
                            ? <>
                                <span>この出品を削除しますか？</span>
                                <button type="button" className="otd-btn is-danger" onClick={props.onDelete}>削除する</button>
                                <button type="button" className="otd-btn is-ghost" onClick={() => setConfirmDelete(false)}>やめる</button>
                            </>
                            : <button type="button" className="otd-link is-danger" onClick={() => setConfirmDelete(true)}><Trash2 size={14} />出品を削除</button>}
                    </div>
                )}
            </div>
        </section>
    );
}

// ── 自分で出品 ─────────────────────────────────────

function CustomProductView({ header, onSave }: { header: ReactNode; onSave: (product: OtodokeProduct) => void }) {
    const [title, setTitle] = useState("");
    const [emoji, setEmoji] = useState("🎁");
    const [price, setPrice] = useState("");
    const [category, setCategory] = useState<OtodokeCategory>("other");
    const [description, setDescription] = useState("");
    const submit = (event: FormEvent) => {
        event.preventDefault();
        if (!title.trim()) return;
        onSave(createCustomProduct({ title, emoji, price: Number(price) || 0, category, description }));
    };
    return (
        <section className="otd-app">
            {header}
            <form className="otd-body otd-form" onSubmit={submit}>
                <p className="otd-muted">おとどけに載っていないものも贈れます。書いた内容はそのまま相手に届きます。</p>
                <div className="otd-form-row">
                    <label className="otd-field is-emoji">
                        <span>絵文字</span>
                        <input value={emoji} onChange={event => setEmoji(event.target.value)} maxLength={8} />
                    </label>
                    <label className="otd-field is-grow">
                        <span>商品名 *</span>
                        <input value={title} onChange={event => setTitle(event.target.value)} placeholder="例: 手編みのマフラー（紺）" maxLength={60} required />
                    </label>
                </div>
                <div className="otd-form-row">
                    <label className="otd-field is-grow">
                        <span>カテゴリ</span>
                        <select value={category} onChange={event => setCategory(event.target.value as OtodokeCategory)}>
                            {OTODOKE_CATEGORIES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
                        </select>
                    </label>
                    <label className="otd-field">
                        <span>価格（円・任意）</span>
                        <input value={price} onChange={event => setPrice(event.target.value.replace(/[^\d]/g, ""))} inputMode="numeric" placeholder="0" />
                    </label>
                </div>
                <label className="otd-field">
                    <span>説明（1行に1つ）</span>
                    <textarea value={description} onChange={event => setDescription(event.target.value)} rows={5} placeholder={"例: 冬休みに編んだもの\n長さ 160cm\n少し編み目がゆがんでいる"} />
                </label>
                <p className="otd-muted">ファッションを選ぶと、届いたあと相手の衣装柜に入ることがあります。</p>
                <button type="submit" className="otd-btn is-primary is-wide" disabled={!title.trim()}>出品して商品ページへ</button>
            </form>
        </section>
    );
}

// ── 注文内容の確認 ─────────────────────────────────

function CheckoutView(props: {
    header: ReactNode;
    draft: Draft;
    product: OtodokeProduct;
    recipient: Character;
    address: OtodokeAddress;
    isContact: boolean;
    errorBox: ReactNode;
    onChange: (patch: Partial<Draft>) => void;
    onChangeAddress: () => void;
    onPlace: () => void;
}) {
    const { draft, product, recipient, address } = props;
    const tz = resolveDeliveryTimeZone(recipient.timeZone);
    const days = listScheduleDays(tz);
    const foreign = isForeignTimeZone(tz);
    const subtotal = product.price * draft.quantity;
    const options: { id: OtodokeDeliveryOption; label: string; sub: string }[] = [
        { id: "express", label: "お急ぎ便", sub: describeFastestDelivery(tz).replace(/^最短 /, "") },
        { id: "tomorrow", label: "明日お届け", sub: `${days[0]?.label ?? "明日"} 午前中` },
        { id: "scheduled", label: "日時指定便", sub: "7日先まで日付と時間帯を選べます" },
    ];
    return (
        <section className="otd-app">
            {props.header}
            <div className="otd-body otd-checkout">
                <div className="otd-panel">
                    <div className="otd-panel-head"><h3>お届け先</h3><button type="button" className="otd-link" onClick={props.onChangeAddress}>変更</button></div>
                    <div className="otd-recipient">
                        <Avatar character={recipient} size={30} />
                        <div>
                            <b>{address.name}さん</b>
                            <AddressBlock address={address} />
                        </div>
                    </div>
                </div>

                <div className="otd-panel">
                    <div className="otd-panel-head"><h3>お届け日時</h3>{foreign && <small className="otd-muted">お届け先の現地時間</small>}</div>
                    <div className="otd-radios">
                        {options.map(option => (
                            <label key={option.id} className="otd-radio" data-checked={draft.option === option.id || undefined}>
                                <input type="radio" name="otd-delivery" checked={draft.option === option.id} onChange={() => props.onChange({ option: option.id })} />
                                <span><b>{option.label}</b><small>{option.sub}</small></span>
                            </label>
                        ))}
                    </div>
                    {draft.option === "scheduled" && (
                        <div className="otd-schedule">
                            <div className="otd-chips is-wrap">
                                {days.map(day => (
                                    <button key={day.offset} type="button" data-active={draft.dayOffset === day.offset || undefined} onClick={() => props.onChange({ dayOffset: day.offset })}>{day.label}</button>
                                ))}
                            </div>
                            <div className="otd-chips is-wrap">
                                {OTODOKE_TIME_SLOTS.map(slot => (
                                    <button key={slot.id} type="button" data-active={draft.slotId === slot.id || undefined} onClick={() => props.onChange({ slotId: slot.id })}>{slot.label}</button>
                                ))}
                            </div>
                        </div>
                    )}
                </div>

                <div className="otd-panel">
                    <div className="otd-panel-head"><h3>ギフト設定</h3></div>
                    <div className="otd-chips is-wrap">
                        {(Object.keys(OTODOKE_WRAPPING_LABELS) as OtodokeWrapping[]).map(id => (
                            <button key={id} type="button" data-active={draft.wrapping === id || undefined} onClick={() => props.onChange({ wrapping: id })}>{OTODOKE_WRAPPING_LABELS[id]}</button>
                        ))}
                    </div>
                    <label className="otd-field">
                        <span>メッセージカード（任意）</span>
                        <textarea
                            value={draft.giftMessage}
                            onChange={event => props.onChange({ giftMessage: event.target.value.slice(0, 200) })}
                            rows={3}
                            placeholder={`${recipient.name}さんへのひとこと`}
                        />
                        <small className="otd-counter">{draft.giftMessage.length}/200</small>
                    </label>
                </div>

                <div className="otd-panel">
                    <div className="otd-panel-head"><h3>商品</h3></div>
                    <div className="otd-line-item">
                        <Thumb emoji={product.emoji} category={product.category} size="sm" />
                        <div className="otd-line-item-text">
                            <span>{product.title}</span>
                            <b>{product.price > 0 ? yen(product.price) : "非売品"}</b>
                        </div>
                        <div className="otd-stepper">
                            <button type="button" onClick={() => props.onChange({ quantity: Math.max(1, draft.quantity - 1) })} disabled={draft.quantity <= 1} aria-label="減らす"><Minus size={14} /></button>
                            <span>{draft.quantity}</span>
                            <button type="button" onClick={() => props.onChange({ quantity: Math.min(9, draft.quantity + 1) })} disabled={draft.quantity >= 9} aria-label="増やす"><Plus size={14} /></button>
                        </div>
                    </div>
                </div>

                <div className="otd-panel">
                    <div className="otd-panel-head"><h3>お支払い方法</h3></div>
                    <div className="otd-pay"><Check size={16} /><span><b>おとどけギフト</b><small>代金はかかりません（ウォレットからも引かれません）</small></span></div>
                </div>

                <div className="otd-panel otd-summary">
                    <div className="otd-kv"><span>商品の小計</span><span>{yen(subtotal)}</span></div>
                    <div className="otd-kv"><span>配送料・手数料</span><span>{yen(0)}</span></div>
                    <div className="otd-kv"><span>ギフト特典</span><span className="otd-minus">-{yen(subtotal)}</span></div>
                    <div className="otd-kv is-total"><span>ご請求額</span><b>{yen(0)}</b></div>
                </div>
                {props.errorBox}
                <p className="otd-muted otd-small">
                    配達が完了すると{recipient.name}さんに届き、感想やレビュー、使い心地がこのアプリに届きます。
                    {!props.isContact && `※${recipient.name}さんとはLINEがつながっていないため、チャットでのお礼は届きません。`}
                </p>
            </div>
            <div className="otd-sticky">
                <button type="button" className="otd-btn is-primary is-wide" onClick={props.onPlace}>注文を確定する</button>
            </div>
        </section>
    );
}

// ── お届け先一覧 ───────────────────────────────────

function AddressListView(props: {
    header: ReactNode;
    characters: Character[];
    addressFor: (characterId: string) => OtodokeAddress;
    defaultId?: string;
    currentId?: string;
    selecting: boolean;
    contactIds: Set<string>;
    busy: boolean;
    fallbackCount: number;
    errorBox: ReactNode;
    onGenerate: () => void;
    onEdit: (characterId: string) => void;
    onMakeDefault: (characterId: string) => void;
    onUse: (characterId: string) => void;
    tabs: ReactNode;
    bodyRef: RefObject<HTMLDivElement | null>;
}) {
    const [picked, setPicked] = useState(props.currentId ?? props.characters[0]?.id);
    return (
        <section className="otd-app">
            {props.header}
            <div className="otd-body otd-addresses" ref={props.bodyRef}>
                <p className="otd-result-count">登録済みのお届け先（{props.characters.length}件）</p>
                {props.characters.length === 0 && <p className="otd-muted otd-center">キャラクターがまだいません。</p>}
                {(props.fallbackCount > 0 || props.busy) && (
                    <div className="otd-hint">
                        {props.busy
                            ? <><Loader2 className="otd-spin" size={15} /><span>キャラクターの設定から住所を作っています…</span></>
                            : <>
                                <Sparkles size={15} />
                                <span>仮の住所が {props.fallbackCount} 件あります。</span>
                                <button type="button" className="otd-link" onClick={props.onGenerate}>AIで作る</button>
                            </>}
                    </div>
                )}
                {props.errorBox}
                {props.characters.map(character => {
                    const address = props.addressFor(character.id);
                    const isDefault = props.defaultId === character.id;
                    const checked = props.selecting && picked === character.id;
                    const tz = resolveDeliveryTimeZone(character.timeZone);
                    const foreign = isForeignTimeZone(tz);
                    const body = (
                        <>
                            {props.selecting && <span className="otd-radio-dot" aria-hidden="true" />}
                            <div className="otd-address-main">
                                <div className="otd-address-name">
                                    <Avatar character={character} size={22} />
                                    <b>{address.name}{worldlineSuffix(character.id)}</b>
                                    {isDefault && <em className="otd-tag">既定</em>}
                                    {address.source === "fallback" && <em className="otd-tag is-muted">仮</em>}
                                    {!props.contactIds.has(character.id) && <em className="otd-tag is-muted">LINE未登録</em>}
                                </div>
                                <AddressBlock address={address} />
                                {foreign && <small className="otd-muted">現地時間 {formatLocalClock(Date.now(), tz)}</small>}
                            </div>
                        </>
                    );
                    return (
                        <div key={character.id} className="otd-address-card" data-checked={checked || undefined} data-selecting={props.selecting || undefined}>
                            {props.selecting
                                ? <button type="button" className="otd-address-pick" onClick={() => setPicked(character.id)} aria-pressed={checked}>{body}</button>
                                : <div className="otd-address-pick">{body}</div>}
                            <div className="otd-address-actions">
                                <button type="button" className="otd-link" onClick={() => props.onEdit(character.id)}><Pencil size={13} />編集</button>
                                {!props.selecting && !isDefault && <button type="button" className="otd-link" onClick={() => props.onMakeDefault(character.id)}>既定に設定</button>}
                            </div>
                        </div>
                    );
                })}
            </div>
            {props.selecting && (
                <div className="otd-sticky">
                    <button type="button" className="otd-btn is-primary is-wide" disabled={!picked} onClick={() => picked && props.onUse(picked)}>この住所を使う</button>
                </div>
            )}
            {props.tabs}
        </section>
    );
}

function AddressEditView({ header, character, address, onSave }: {
    header: ReactNode;
    character?: Character;
    address: OtodokeAddress;
    onSave: (address: OtodokeAddress) => void;
}) {
    const [form, setForm] = useState(address);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const set = (patch: Partial<OtodokeAddress>) => setForm(current => ({ ...current, ...patch }));
    const regenerate = async () => {
        if (!character) return;
        setBusy(true);
        setError("");
        try {
            const [created] = await generateOtodokeAddresses([character.id], { force: true });
            if (created) setForm(created);
        } catch (err) {
            setError(errorText(err));
        } finally {
            setBusy(false);
        }
    };
    const field = (key: keyof OtodokeAddress, label: string, placeholder = "", grow = false) => (
        <label className={`otd-field${grow ? " is-grow" : ""}`}>
            <span>{label}</span>
            <input value={String(form[key] ?? "")} onChange={event => set({ [key]: event.target.value } as Partial<OtodokeAddress>)} placeholder={placeholder} />
        </label>
    );
    return (
        <section className="otd-app">
            {header}
            <form
                className="otd-body otd-form"
                onSubmit={event => {
                    event.preventDefault();
                    onSave({ ...form, line2: form.line2?.trim() || undefined, note: form.note?.trim() || undefined, source: "manual", updatedAt: new Date().toISOString() });
                }}
            >
                <button type="button" className="otd-btn is-ghost is-wide" onClick={() => void regenerate()} disabled={busy || !character}>
                    {busy ? <Loader2 className="otd-spin" size={16} /> : <Sparkles size={16} />}
                    設定からAIに住所を考えてもらう
                </button>
                {error && <div className="otd-error">{error}</div>}
                {field("name", "氏名")}
                <div className="otd-form-row">
                    {field("country", "国・地域", "日本")}
                    {field("postalCode", "郵便番号", "150-0001")}
                </div>
                {field("region", "都道府県・州", "東京都")}
                {field("city", "市区町村", "渋谷区神宮前")}
                {field("line1", "丁目・番地", "3-12-8")}
                {field("line2", "建物名・部屋番号（任意）", "メゾン青葉 203")}
                {field("phone", "電話番号", "090-1234-5678")}
                {field("note", "配達メモ（任意）", "不在時は宅配ボックスへ")}
                <button type="submit" className="otd-btn is-primary is-wide">この住所を保存</button>
            </form>
        </section>
    );
}

// ── 注文の詳細 ─────────────────────────────────────

function OrderView({ header, order, character, now, bodyRef, onReorder }: {
    header: ReactNode;
    order: OtodokeOrder | null;
    character?: Character;
    now: number;
    bodyRef: RefObject<HTMLDivElement | null>;
    onReorder: (product: OtodokeProduct) => void;
}) {
    const [confirmCancel, setConfirmCancel] = useState(false);
    const [retrying, setRetrying] = useState(false);

    useEffect(() => {
        if (order) markOtodokeOrderSeen(order.id);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [order?.id, order?.usage.length, order?.review?.at]);

    if (!order) {
        return (
            <section className="otd-app">
                {header}
                <div className="otd-body"><p className="otd-muted otd-center">注文が見つかりません。</p></div>
            </section>
        );
    }
    const status = orderStatus(order, now);
    const stage = currentOtodokeStage(order, now);
    const delivered = !order.canceledAt && stage === "delivered";
    const tz = order.delivery.timeZone;
    const foreign = isForeignTimeZone(tz);
    const events = order.tracking.filter(event => Date.parse(event.at) <= now).reverse();
    const session = loadChatSessions().find(item => !item.isGroup && item.contactId === order.characterId);
    const product = findOtodokeProduct(order.item.productId);
    const name = order.recipient.name;

    let feedback: ReactNode = null;
    if (delivered && !order.feedbackDoneAt) {
        if (order.feedbackError) {
            feedback = (
                <div className="otd-hint is-error">
                    <span>感想を受け取れませんでした：{order.feedbackError}</span>
                    <button
                        type="button"
                        className="otd-link"
                        disabled={retrying}
                        onClick={() => {
                            setRetrying(true);
                            void runOtodokeReceipt(order.id).finally(() => setRetrying(false));
                        }}
                    >
                        {retrying ? "依頼中…" : "もう一度"}
                    </button>
                </div>
            );
        } else {
            feedback = (
                <div className="otd-hint">
                    <Loader2 className="otd-spin" size={15} />
                    <span>{order.feedbackStartedAt ? `${name}さんが受け取りました。感想を書いています…` : "お受け取りを確認しています…"}</span>
                </div>
            );
        }
    }

    return (
        <section className="otd-app">
            {header}
            <div className="otd-body otd-order-detail" ref={bodyRef}>
                <div className="otd-panel">
                    <div className="otd-order-status is-large" data-tone={status.tone}>
                        <b>{status.label}</b>
                        <small>{status.sub}</small>
                    </div>
                    {!order.canceledAt && <StageBar order={order} now={now} />}
                    {feedback}
                </div>

                {order.review && (
                    <div className="otd-panel">
                        <div className="otd-panel-head"><h3>{name}さんのレビュー</h3><small className="otd-muted">{formatLocalDateTime(Date.parse(order.review.at), tz)}</small></div>
                        <article className="otd-review is-plain">
                            <div className="otd-review-head"><Stars value={order.review.stars} /><b>{order.review.title}</b></div>
                            {order.review.body && <p>{order.review.body}</p>}
                        </article>
                    </div>
                )}

                {order.usage.length > 0 && (
                    <div className="otd-panel">
                        <div className="otd-panel-head"><h3>使用状況</h3><small className="otd-muted">{foreign ? "お届け先の現地時間" : "ときどき更新されます"}</small></div>
                        <ol className="otd-usage">
                            {[...order.usage].reverse().map((entry, index) => (
                                <li key={`${entry.at}-${index}`} data-latest={index === 0 || undefined}>
                                    <div className="otd-usage-top">
                                        <span className="otd-usage-chip" data-state={entry.state}>{OTODOKE_USAGE_STATES[entry.state].label}</span>
                                        <small className="otd-muted">{formatLocalDateTime(Date.parse(entry.at), tz)}</small>
                                    </div>
                                    <b>{entry.status}</b>
                                    {entry.detail && <p>{entry.detail}</p>}
                                </li>
                            ))}
                        </ol>
                    </div>
                )}

                {(order.chatMessageId || order.yumeItemId || order.wardrobeOutfitId) && (
                    <div className="otd-jumps">
                        {order.chatMessageId && session && (
                            <button type="button" onClick={() => openChatAt(session.id, order.chatMessageId)}><MessageCircle size={16} />トークを見る</button>
                        )}
                        {order.yumeItemId && (
                            <button type="button" onClick={() => openAppWith("yume", { characterId: order.characterId, itemId: order.yumeItemId! })}><Sparkles size={16} />夢の跡で見る</button>
                        )}
                        {order.wardrobeOutfitId && (
                            <button type="button" onClick={() => openAppWith("wardrobe", { characterId: order.characterId, outfitId: order.wardrobeOutfitId! })}><Shirt size={16} />衣装で見る</button>
                        )}
                    </div>
                )}

                <div className="otd-panel">
                    <div className="otd-panel-head"><h3>配送状況</h3>{foreign && <small className="otd-muted">時刻はお届け先の現地時間</small>}</div>
                    <ol className="otd-tracking">
                        {events.map(event => (
                            <li key={`${event.stage}-${event.at}`}>
                                <span className="otd-tracking-time">{formatLocalDateTime(Date.parse(event.at), tz)}</span>
                                <span className="otd-tracking-text"><b>{event.label}</b>{event.place && <small>{event.place}</small>}</span>
                            </li>
                        ))}
                    </ol>
                    <div className="otd-kv"><span>配送方法</span><span>{order.delivery.option === "express" ? "お急ぎ便" : order.delivery.option === "tomorrow" ? "明日お届け" : "日時指定便"}</span></div>
                    <div className="otd-kv"><span>お届け予定</span><span>{order.delivery.promisedLabel}</span></div>
                </div>

                <div className="otd-panel">
                    <div className="otd-panel-head"><h3>お届け先</h3></div>
                    <div className="otd-recipient">
                        <Avatar character={character} size={30} />
                        <div><b>{name}さん</b><AddressBlock address={order.recipient} /></div>
                    </div>
                </div>

                <div className="otd-panel">
                    <div className="otd-panel-head"><h3>注文内容</h3><small className="otd-muted">{order.id}</small></div>
                    <div className="otd-line-item">
                        <Thumb emoji={order.item.emoji} category={order.item.category} size="sm" />
                        <div className="otd-line-item-text">
                            <span>{order.item.title}</span>
                            <small className="otd-muted">{order.item.brand} · 数量 {order.quantity}</small>
                        </div>
                    </div>
                    <div className="otd-kv"><span>ラッピング</span><span>{OTODOKE_WRAPPING_LABELS[order.wrapping]}</span></div>
                    {order.giftMessage && <div className="otd-message-card"><small>メッセージカード</small><p>{order.giftMessage}</p></div>}
                    <div className="otd-kv"><span>注文日時</span><span>{localStamp(order.createdAt)}</span></div>
                    <div className="otd-kv"><span>お支払い</span><span>おとどけギフト（{yen(0)}）</span></div>
                </div>

                <div className="otd-order-actions">
                    {product && <button type="button" className="otd-btn is-ghost is-wide" onClick={() => onReorder(product)}><Gift size={16} />もう一度贈る</button>}
                    {canCancelOtodokeOrder(order, now) && (
                        confirmCancel
                            ? (
                                <div className="otd-danger-zone">
                                    <span>発送前なのでキャンセルできます。キャンセルしますか？</span>
                                    <button type="button" className="otd-btn is-danger" onClick={() => { cancelOtodokeOrder(order.id); setConfirmCancel(false); }}>キャンセルする</button>
                                    <button type="button" className="otd-btn is-ghost" onClick={() => setConfirmCancel(false)}>戻る</button>
                                </div>
                            )
                            : <button type="button" className="otd-link is-danger otd-center" onClick={() => setConfirmCancel(true)}>注文をキャンセル</button>
                    )}
                </div>
            </div>
        </section>
    );
}
