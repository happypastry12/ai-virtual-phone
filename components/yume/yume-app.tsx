"use client";

import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { consumeAppLaunchParams, openChatAt } from "@/lib/app-launch";
import { loadCharacters } from "@/lib/character-storage";
import type { Character } from "@/lib/character-types";
import { pixelEmoji } from "@/lib/yume/pixel-emoji";
import { bringUpYumeItem, getYumeMilestones, yumeDateLabel } from "@/lib/yume/yume-engine";
import { YUME_CATEGORIES, YUME_CATEGORY_LABELS, type YumeCategory } from "@/lib/yume/yume-icons";
import {
    YUME_FLOOR_COLS,
    YUME_SHELF_SLOTS,
    YUME_SLOT_COUNT,
    YUME_UPDATED_EVENT,
    isYumeAutoCollectOn,
    loadYumeRooms,
    moveYumeItem,
    placeYumeItem,
    setYumeAutoCollect,
    updateYumeItem,
    type YumeItem,
    type YumeRoom,
} from "@/lib/yume/yume-storage";
import { worldlineSuffix } from "@/lib/worldline/worldline-storage";

type View = "list" | "room" | "dex";

type Props = {
    onClose: () => void;
    onNotice?: (message: string) => void;
};

const SHELF_X = [58, 68, 79, 89];

function ensurePixelFont(): void {
    if (typeof document === "undefined" || document.getElementById("ym-pixel-font")) return;
    const link = document.createElement("link");
    link.id = "ym-pixel-font";
    link.rel = "stylesheet";
    link.href = "https://fonts.googleapis.com/css2?family=DotGothic16&display=swap";
    document.head.appendChild(link);
}

function slotCenter(slot: number): { x: number; y: number } {
    if (slot < YUME_SHELF_SLOTS) return { x: SHELF_X[slot], y: 21 };
    const index = slot - YUME_SHELF_SLOTS;
    const col = index % YUME_FLOOR_COLS;
    const row = Math.floor(index / YUME_FLOOR_COLS);
    return { x: 7 + 17.2 * (col + 0.5), y: 41 + 14 * (row + 0.5) };
}

function nearestSlot(x: number, y: number): number {
    let best = 0;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let slot = 0; slot < YUME_SLOT_COUNT; slot += 1) {
        const center = slotCenter(slot);
        const distance = (center.x - x) ** 2 + (center.y - y) ** 2;
        if (distance < bestDistance) {
            bestDistance = distance;
            best = slot;
        }
    }
    return best;
}

function PixelIcon({ emoji, className }: { emoji: string; className?: string }) {
    const src = useMemo(() => pixelEmoji(emoji), [emoji]);
    if (!src) return <span className={`ym-icon ym-icon-fallback ${className ?? ""}`}>{emoji}</span>;
    // eslint-disable-next-line @next/next/no-img-element
    return <img className={`ym-icon ${className ?? ""}`} src={src} alt="" draggable={false} />;
}

function CharacterAvatar({ character }: { character: Character }) {
    if (character.avatar) {
        // eslint-disable-next-line @next/next/no-img-element
        return <img className="ym-char-av" src={character.avatar} alt="" />;
    }
    return <span className="ym-char-av">{(character.name || "?").slice(0, 1)}</span>;
}

export function YumeApp({ onClose, onNotice }: Props) {
    const [characters, setCharacters] = useState<Character[]>([]);
    const [rooms, setRooms] = useState<YumeRoom[]>([]);
    const [view, setView] = useState<View>("list");
    const [currentId, setCurrentId] = useState<string | null>(null);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [expanded, setExpanded] = useState(false);
    const [menuFocus, setMenuFocus] = useState(0);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [tab, setTab] = useState<YumeCategory | "all">("all");
    const [drag, setDrag] = useState<{ id: string; x: number; y: number } | null>(null);
    const dragRef = useRef<{ id: string; startX: number; startY: number; moved: boolean; x: number; y: number } | null>(null);
    const roomRef = useRef<HTMLDivElement | null>(null);

    const refresh = useCallback(() => {
        setCharacters(loadCharacters());
        setRooms(loadYumeRooms());
    }, []);

    const openRoom = useCallback((characterId: string, itemId?: string) => {
        setCurrentId(characterId);
        setView("room");
        setExpanded(false);
        setMenuFocus(0);
        setError("");
        setSelectedId(itemId ?? null);
        if (itemId) updateYumeItem(characterId, itemId, { seenAt: new Date().toISOString() });
        refresh();
    }, [refresh]);

    useEffect(() => {
        ensurePixelFont();
        refresh();
        const launch = consumeAppLaunchParams("yume");
        if (launch?.characterId) openRoom(launch.characterId, launch.itemId);
        const onUpdated = () => setRooms(loadYumeRooms());
        const onLaunch = (event: Event) => {
            if ((event as CustomEvent).detail?.appId !== "yume") return;
            const params = consumeAppLaunchParams("yume");
            if (params?.characterId) openRoom(params.characterId, params.itemId);
        };
        window.addEventListener(YUME_UPDATED_EVENT, onUpdated);
        window.addEventListener("app-launch-params", onLaunch);
        return () => {
            window.removeEventListener(YUME_UPDATED_EVENT, onUpdated);
            window.removeEventListener("app-launch-params", onLaunch);
        };
    }, [refresh, openRoom]);

    const room = useMemo(() => rooms.find(item => item.characterId === currentId) ?? null, [rooms, currentId]);
    const owner = useMemo(() => characters.find(item => item.id === currentId) ?? null, [characters, currentId]);
    const items = useMemo(() => room?.items ?? [], [room]);
    const selected = useMemo(() => items.find(item => item.id === selectedId) ?? null, [items, selectedId]);
    const newest = useMemo(() => [...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [items]);
    const unseen = useMemo(() => newest.filter(item => !item.seenAt), [newest]);

    const selectItem = (item: YumeItem) => {
        setSelectedId(item.id);
        setExpanded(false);
        setMenuFocus(0);
        setError("");
        if (!item.seenAt) updateYumeItem(item.characterId, item.id, { seenAt: new Date().toISOString() });
    };

    // ── 拖动 ─────────────────────────────────────────
    const onItemPointerDown = (event: ReactPointerEvent<HTMLButtonElement>, item: YumeItem) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        dragRef.current = { id: item.id, startX: event.clientX, startY: event.clientY, moved: false, x: 0, y: 0 };
    };
    const onItemPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
        const state = dragRef.current;
        const box = roomRef.current?.getBoundingClientRect();
        if (!state || !box) return;
        if (!state.moved && Math.hypot(event.clientX - state.startX, event.clientY - state.startY) < 6) return;
        state.moved = true;
        state.x = Math.min(96, Math.max(4, ((event.clientX - box.left) / box.width) * 100));
        state.y = Math.min(96, Math.max(8, ((event.clientY - box.top) / box.height) * 100));
        setDrag({ id: state.id, x: state.x, y: state.y });
    };
    const onItemPointerUp = (item: YumeItem) => {
        const state = dragRef.current;
        dragRef.current = null;
        if (state?.moved && currentId) {
            moveYumeItem(currentId, item.id, nearestSlot(state.x, state.y));
            setDrag(null);
            return;
        }
        setDrag(null);
        selectItem(item);
    };

    // ── 对话框里的操作 ─────────────────────────────────
    const handleBringUp = async () => {
        if (!selected || !currentId) return;
        setBusy(true);
        setError("");
        try {
            await bringUpYumeItem(currentId, selected.id);
            onNotice?.(`${owner?.name ?? "TA"} 会在 LINE 里聊起这件事`);
            setSelectedId(null);
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setBusy(false);
        }
    };

    const handleShelve = () => {
        if (!selected || !currentId) return;
        if (selected.slot === undefined) {
            if (!placeYumeItem(currentId, selected.id)) {
                setError("房间放满了，先收起一件吧。");
                return;
            }
            onNotice?.("摆回房间了");
        } else {
            moveYumeItem(currentId, selected.id, undefined);
            onNotice?.("收进图鉴了");
        }
        setSelectedId(null);
    };

    const dialog = selected && (
        <div className="ym-layer" onClick={() => setSelectedId(null)}>
            <div className="ym-menu" onClick={event => event.stopPropagation()}>
                <button type="button" className={menuFocus === 0 ? "on" : ""} onPointerEnter={() => setMenuFocus(0)} onClick={() => setExpanded(value => !value)}>ながめる</button>
                <button
                    type="button"
                    className={menuFocus === 1 ? "on" : ""}
                    onPointerEnter={() => setMenuFocus(1)}
                    disabled={busy}
                    onClick={() => void handleBringUp()}
                >
                    {busy ? <Loader2 size={13} className="ym-spin" /> : null}はなしにだす
                </button>
                <button type="button" className={menuFocus === 2 ? "on" : ""} onPointerEnter={() => setMenuFocus(2)} onClick={handleShelve}>
                    {selected.slot === undefined ? "かざる" : "しまう"}
                </button>
            </div>
            <div className="ym-dialog" onClick={event => event.stopPropagation()}>
                <div className="ym-dialog-inner">
                    {expanded && <PixelIcon emoji={selected.emoji} className="ym-dialog-icon" />}
                    <b>〔{selected.name}〕</b>
                    <p>{selected.description}</p>
                    {expanded && (
                        <div className="ym-detail">
                            {selected.quote && <span>当时：「{selected.quote}」</span>}
                            {selected.comment && <span>{owner?.name ?? "TA"}：{selected.comment}</span>}
                            <span>{YUME_CATEGORY_LABELS[selected.category]} · {selected.sourceLabel} · {yumeDateLabel(selected.sourceAt || selected.createdAt, owner?.timeZone)}</span>
                            {selected.mentionedAt && <span>已经和 TA 聊过这件事</span>}
                        </div>
                    )}
                    {selected.sourceSessionId && (
                        <button type="button" className="ym-jump" onClick={() => openChatAt(selected.sourceSessionId as string, selected.sourceMessageId)}>
                            📅 跳到 {yumeDateLabel(selected.sourceAt || selected.createdAt, owner?.timeZone)} 的聊天 ›
                        </button>
                    )}
                    {error && <div className="ym-error">{error}</div>}
                </div>
            </div>
        </div>
    );

    // ── 角色列表 ─────────────────────────────────────
    if (view === "list" || !currentId) {
        const sorted = [...characters].sort((a, b) => (
            (rooms.find(item => item.characterId === b.id)?.items.length ?? 0) - (rooms.find(item => item.characterId === a.id)?.items.length ?? 0)
        ));
        return (
            <section className="ym-app ym-app-list">
                <header className="ym-head">
                    <button type="button" className="ym-icon-btn" onClick={onClose} aria-label="返回桌面"><ChevronLeft size={22} /></button>
                    <span className="ym-head-title"><b>夢の跡</b><small>回忆变成的东西，都收在这里</small></span>
                </header>
                <main className="ym-scroll">
                    {sorted.length === 0 && <p className="ym-hint">还没有角色。</p>}
                    {sorted.map(character => {
                        const count = rooms.find(item => item.characterId === character.id)?.items.length ?? 0;
                        const fresh = rooms.find(item => item.characterId === character.id)?.items.filter(item => !item.seenAt).length ?? 0;
                        return (
                            <button key={character.id} type="button" className="ym-list-row" onClick={() => openRoom(character.id)}>
                                <CharacterAvatar character={character} />
                                <span className="ym-list-text">
                                    <b>{character.name}{worldlineSuffix(character.id)}の物置</b>
                                    <small>{count ? `もの ${count}${fresh ? `　あたらしい ${fresh}` : ""}` : "まだ からっぽ"}</small>
                                </span>
                                <ChevronRight size={18} />
                            </button>
                        );
                    })}
                    <p className="ym-hint">聊天里长按消息选「收进仓库」，或者等 TA 每天自己挑一件。待機所的情報、喫煙所的今夜のひとこと也能收进来。</p>
                </main>
            </section>
        );
    }

    const name = owner?.name ?? "TA";

    // ── 图鉴 ─────────────────────────────────────────
    if (view === "dex") {
        const filtered = newest.filter(item => tab === "all" || item.category === tab);
        const milestones = getYumeMilestones(currentId).filter(item => !item.done);
        const latest = unseen[0] ?? null;
        const autoOn = isYumeAutoCollectOn(currentId);
        return (
            <section className="ym-app">
                <header className="ym-head">
                    <button type="button" className="ym-icon-btn" onClick={() => setView("room")} aria-label="返回房间"><ChevronLeft size={22} /></button>
                    <span className="ym-head-title"><b>図鑑</b><small>あつめた もの {items.length}/？？</small></span>
                    <button type="button" className="ym-head-btn" onClick={() => setView("room")}>房间</button>
                </header>
                <main className="ym-scroll">
                    {latest && (
                        <button type="button" className="ym-drop" onClick={() => selectItem(latest)}>
                            <span className="ym-drop-icon"><PixelIcon emoji={latest.emoji} /></span>
                            <span className="ym-drop-text">
                                <em>あたらしい ものが ながれついた！</em>
                                <b>{latest.name}</b>
                                {latest.comment && <small>{name}：{latest.comment}</small>}
                            </span>
                        </button>
                    )}
                    <div className="ym-tabs">
                        <button type="button" className={tab === "all" ? "on" : ""} onClick={() => setTab("all")}>全部</button>
                        {YUME_CATEGORIES.map(category => (
                            <button key={category} type="button" className={tab === category ? "on" : ""} onClick={() => setTab(category)}>{YUME_CATEGORY_LABELS[category]}</button>
                        ))}
                    </div>
                    <div className="ym-grid">
                        {filtered.map(item => (
                            <button key={item.id} type="button" className={`ym-cell${item.slot === undefined ? " stored" : ""}`} onClick={() => selectItem(item)}>
                                {!item.seenAt && <span className="ym-new">NEW</span>}
                                <span className="ym-cell-icon"><PixelIcon emoji={item.emoji} /></span>
                                <b>{item.name}</b>
                                <small>{yumeDateLabel(item.sourceAt || item.createdAt, owner?.timeZone)}</small>
                            </button>
                        ))}
                        {tab === "all" && milestones.map(item => (
                            <div key={item.id} className="ym-cell locked">
                                <span className="ym-cell-icon ym-locked-icon">{item.id === "anniversary" ? "?" : "★"}</span>
                                <b>？？？</b>
                                <small>{item.unlocked ? "もうすぐ……" : item.id === "anniversary" ? `${item.label}（${item.hint}）` : item.label}</small>
                            </div>
                        ))}
                    </div>
                    {filtered.length === 0 && tab !== "all" && <p className="ym-hint">这一类还没有东西。</p>}
                    <div className="ym-settings">
                        <label>
                            <span>自动收藏<small>每天最多 1 件，{name}自己挑</small></span>
                            <input type="checkbox" checked={autoOn} onChange={event => { setYumeAutoCollect(currentId, event.target.checked); refresh(); }} />
                        </label>
                        <div>
                            <span>手动收藏</span>
                            <em>长按聊天消息 → 收进仓库</em>
                        </div>
                    </div>
                </main>
                {dialog}
            </section>
        );
    }

    // ── 房间 ─────────────────────────────────────────
    const placed = items.filter(item => typeof item.slot === "number");
    return (
        <section className="ym-app">
            <header className="ym-head">
                <button type="button" className="ym-icon-btn" onClick={() => { setView("list"); setSelectedId(null); }} aria-label="返回"><ChevronLeft size={22} /></button>
                <span className="ym-head-title"><b>夢の跡</b><small>{name}の物置</small></span>
                <button type="button" className="ym-head-btn" onClick={() => { setView("dex"); setSelectedId(null); }}>図鑑</button>
            </header>
            <main className="ym-scroll">
                <div className="ym-room" ref={roomRef}>
                    <div className="ym-wall" />
                    <div className="ym-window" />
                    <div className="ym-shelf" />
                    <div className="ym-floor" />
                    <div className="ym-rug" />
                    <div className="ym-sign">おもいでの へや。</div>
                    {placed.map(item => {
                        const center = drag?.id === item.id ? { x: drag.x, y: drag.y } : slotCenter(item.slot as number);
                        const onShelf = (item.slot as number) < YUME_SHELF_SLOTS && drag?.id !== item.id;
                        return (
                            <button
                                key={item.id}
                                type="button"
                                className={`ym-item${onShelf ? " shelf" : ""}${selectedId === item.id ? " selected" : ""}${drag?.id === item.id ? " dragging" : ""}`}
                                style={{ left: `${center.x}%`, top: `${center.y}%` }}
                                onPointerDown={event => onItemPointerDown(event, item)}
                                onPointerMove={onItemPointerMove}
                                onPointerUp={() => onItemPointerUp(item)}
                                onPointerCancel={() => { dragRef.current = null; setDrag(null); }}
                                aria-label={item.name}
                            >
                                <PixelIcon emoji={item.emoji} />
                                {!item.seenAt && <span className="ym-bang">!</span>}
                            </button>
                        );
                    })}
                    {items.length === 0 && <div className="ym-empty">まだ なにもない。</div>}
                </div>
                <div className="ym-stats">
                    <span>もの <b>{items.length}</b>　あたらしい <b>{unseen.length}</b></span>
                    <span>{placed.length < items.length ? `图鉴里还收着 ${items.length - placed.length} 件` : "タップで しらべる"}</span>
                </div>
                <div className="ym-recent">
                    <h5>さいきん ながれついた もの</h5>
                    {newest.length === 0 && <p className="ym-hint">聊天里长按消息选「收进仓库」，或者等 {name} 每天自己挑一件。</p>}
                    {newest.slice(0, 3).map(item => (
                        <button key={item.id} type="button" onClick={() => selectItem(item)}>
                            <span className="ym-recent-icon"><PixelIcon emoji={item.emoji} /></span>
                            <span className="ym-recent-text"><b>{item.name}</b><small>{item.sourceLabel}</small></span>
                            <em>{yumeDateLabel(item.sourceAt || item.createdAt, owner?.timeZone)}</em>
                        </button>
                    ))}
                </div>
            </main>
            {dialog}
        </section>
    );
}
