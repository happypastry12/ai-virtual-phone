"use client";

import { ChevronLeft, Loader2, MessageCircle, RotateCw, Sparkles, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { consumeAppLaunchParams, openChatAt } from "@/lib/app-launch";
import { loadBirthday } from "@/lib/birthday/birthday-storage";
import { loadCharacters } from "@/lib/character-storage";
import type { Character } from "@/lib/character-types";
import { loadChatContacts, loadChatSessions } from "@/lib/chat-storage";
import {
    WORLDLINE_DEFAULT_CHIPS,
    closeWorldline,
    describeShift,
    enableWorldlineDelivery,
    listWorldlineParcels,
    observeWorldline,
    pruneWorldlines,
    reobserveWorldline,
    suggestWorldlineChips,
    worldlineDisplayName,
} from "@/lib/worldline/worldline-engine";
import {
    WORLDLINE_UPDATED_EVENT,
    getWorldlineOf,
    loadParcelReceipt,
    loadWorldlineChips,
    loadWorldlines,
    nextWorldlineLabel,
    type WorldlineRecord,
} from "@/lib/worldline/worldline-storage";

type Props = {
    onClose: () => void;
    onNotice?: (message: string) => void;
};

type View = { type: "lab" } | { type: "profile"; id: string };
type Busy = "observe" | "chips" | "reobserve" | "close" | null;

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error || "出错了");
}

function dateLabel(iso: string): string {
    const date = new Date(iso);
    const now = new Date();
    if (date.toDateString() === now.toDateString()) return "今天";
    return `${date.getMonth() + 1}/${date.getDate()}`;
}

/** 账号栏是乱码：那条世界线的链接连不上 */
function garbled(seed: string, length = 9): string {
    const symbols = "◇□▽&◆○△☆◎▲■＃";
    let hash = 0;
    for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    let text = "";
    for (let i = 0; i < length; i += 1) {
        hash = (hash * 1103515245 + 12345) >>> 0;
        text += symbols[hash % symbols.length];
    }
    return text;
}

function bases(): Character[] {
    return loadCharacters().filter(character => !getWorldlineOf(character.id));
}

function defaultBaseId(list: Character[]): string {
    const contactIds = new Set(loadChatContacts().map(contact => contact.characterId));
    return list.find(character => contactIds.has(character.id))?.id ?? list[0]?.id ?? "";
}

function Silhouette() {
    const body = "M60 62 C 34 62 25 76 22 102 L 15 152 C 14 160 25 162 27 154 L 35 110 L 37 212 C 37 220 53 220 53 212 L 57 152 L 63 152 L 67 212 C 67 220 83 220 83 212 L 85 110 L 93 154 C 95 162 106 160 105 152 L 98 102 C 95 76 86 62 60 62 Z";
    return (
        <svg className="wl-silhouette" viewBox="0 0 120 224" aria-hidden>
            <defs>
                <pattern id="wl-scan" width="4" height="4" patternUnits="userSpaceOnUse">
                    <rect width="4" height="1.4" fill="rgba(255,255,255,0.12)" />
                </pattern>
            </defs>
            <g transform="translate(-3 0)" fill="rgba(39, 216, 255, 0.55)">
                <circle cx="60" cy="36" r="21" />
                <path d={body} />
            </g>
            <g transform="translate(3 0)" fill="rgba(255, 45, 120, 0.55)">
                <circle cx="60" cy="36" r="21" />
                <path d={body} />
            </g>
            <g fill="#2f3550">
                <circle cx="60" cy="36" r="21" />
                <path d={body} />
            </g>
            <g fill="url(#wl-scan)">
                <circle cx="60" cy="36" r="21" />
                <path d={body} />
            </g>
        </svg>
    );
}

/** 资料页里的「越境便」：没开通时开通，开通后看寄过的东西 */
function ParcelSummary({ record, name, onChat }: { record: WorldlineRecord; name: string; onChat?: () => void }) {
    const parcels = record.deliveryAt ? listWorldlineParcels(record.id) : [];
    const sent = parcels.filter(message => message.role === "user").length;
    const received = parcels.length - sent;
    const opened = record.deliveryAt ? new Date(record.deliveryAt) : null;
    return (
        <section className="wl-card wl-parcel-summary">
            <div className="wl-diff-head">
                <b>📦 越境便</b>
                <span className="wl-parcel-summary-state">{opened ? `${opened.getMonth() + 1}/${opened.getDate()} 开通` : "还没开通"}</span>
            </div>
            {opened ? (
                <>
                    <p className="wl-parcel-summary-stats">寄出 {sent} 件 · 收到 {received} 件</p>
                    {parcels.slice(0, 4).map(message => {
                        const incoming = message.role === "assistant";
                        const state = incoming ? (loadParcelReceipt(message.id) ? "已收下" : "未收下") : "已寄出";
                        return (
                            <div key={message.id} className="wl-parcel-summary-row">
                                <span>{incoming ? "↙" : "↗"}</span>
                                <b>{message.mediaData?.fanLaunch?.emoji} {message.mediaData?.fanTitle}</b>
                                <small>{state}</small>
                            </div>
                        );
                    })}
                    {onChat && <button type="button" className="wl-text-btn wl-parcel-summary-link" onClick={onChat}>去聊天里寄东西</button>}
                </>
            ) : (
                <>
                    <p className="wl-parcel-summary-desc">做好以后，你和世界線 {record.label} 的{name}就能互相寄小东西了（人和活物寄不了），收到的东西会放进 TA 的「夢の跡」。开通后 TA 会马上知道。</p>
                    <button type="button" className="wl-soft-btn" onClick={() => enableWorldlineDelivery(record.id)}>开通越境便</button>
                </>
            )}
        </section>
    );
}

export function WorldlineApp({ onClose, onNotice }: Props) {
    const [characters, setCharacters] = useState<Character[]>(() => bases());
    const [baseId, setBaseId] = useState<string>(() => defaultBaseId(bases()));
    const [view, setView] = useState<View>({ type: "lab" });
    const [records, setRecords] = useState<WorldlineRecord[]>(() => loadWorldlines());
    const [chipsFor, setChipsFor] = useState<{ baseId: string; chips: string[] }>({ baseId: "", chips: [] });
    const [selectedFor, setSelectedFor] = useState<{ baseId: string; chips: string[] }>({ baseId: "", chips: [] });
    const [free, setFree] = useState("");
    const [shift, setShift] = useState(62);
    const [busy, setBusy] = useState<Busy>(null);
    const [error, setError] = useState("");
    const [confirmClose, setConfirmClose] = useState(false);

    const base = characters.find(character => character.id === baseId) ?? null;
    const suggestions = chipsFor.baseId === baseId && chipsFor.chips.length
        ? chipsFor.chips
        : (loadWorldlineChips(baseId).length ? loadWorldlineChips(baseId) : WORLDLINE_DEFAULT_CHIPS);
    const suggested = loadWorldlineChips(baseId).length > 0 || (chipsFor.baseId === baseId && chipsFor.chips.length > 0);
    const selected = selectedFor.baseId === baseId ? selectedFor.chips : [];
    const baseRecords = useMemo(() => records.filter(record => record.baseId === baseId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [records, baseId]);

    useEffect(() => {
        const reload = () => {
            setRecords(loadWorldlines());
            setCharacters(bases());
        };
        pruneWorldlines();
        reload();
        window.addEventListener(WORLDLINE_UPDATED_EVENT, reload);
        return () => window.removeEventListener(WORLDLINE_UPDATED_EVENT, reload);
    }, []);

    useEffect(() => {
        const apply = () => {
            const launch = consumeAppLaunchParams("worldline");
            if (!launch) return;
            const record = launch.record ? loadWorldlines().find(item => item.id === launch.record) : null;
            if (record) {
                setBaseId(record.baseId);
                setView({ type: "profile", id: record.id });
                return;
            }
            if (launch.characterId) {
                const target = getWorldlineOf(launch.characterId)?.baseId ?? launch.characterId;
                setBaseId(target);
                setView({ type: "lab" });
            }
        };
        apply();
        window.addEventListener("app-launch-params", apply);
        return () => window.removeEventListener("app-launch-params", apply);
    }, []);

    const toggleChip = (chip: string) => {
        const next = selected.includes(chip) ? selected.filter(item => item !== chip) : [...selected, chip];
        setSelectedFor({ baseId, chips: next });
    };

    const askChips = async () => {
        if (!base || busy) return;
        setBusy("chips");
        setError("");
        try {
            const chips = await suggestWorldlineChips(base.id);
            setChipsFor({ baseId: base.id, chips });
        } catch (err) {
            setError(errorText(err));
        } finally {
            setBusy(null);
        }
    };

    const observe = async () => {
        if (!base || busy) return;
        if (selected.length === 0 && !free.trim()) {
            setError("先选几个关键词，或者写一句你想象中的 TA。");
            return;
        }
        setBusy("observe");
        setError("");
        try {
            const record = await observeWorldline({ baseId: base.id, chips: selected, free, shift });
            setRecords(loadWorldlines());
            setSelectedFor({ baseId: base.id, chips: [] });
            setFree("");
            setConfirmClose(false);
            setView({ type: "profile", id: record.id });
            onNotice?.(`观测完成：世界線 ${record.label}`);
        } catch (err) {
            setError(errorText(err));
        } finally {
            setBusy(null);
        }
    };

    if (view.type === "profile") {
        const record = records.find(item => item.id === view.id);
        if (!record) {
            return (
                <section className="wl-app">
                    <header className="wl-head">
                        <button type="button" className="wl-icon-btn" onClick={() => setView({ type: "lab" })} aria-label="返回"><ChevronLeft size={24} /></button>
                        <div className="wl-head-title"><b>世界線ラボ</b><small>这条世界线已经关闭了</small></div>
                    </header>
                </section>
            );
        }
        const owner = loadCharacters().find(character => character.id === record.baseId);
        const name = owner?.name ?? "？";
        const birthday = loadBirthday(record.baseId);
        const sessionId = record.sessionId && loadChatSessions().some(session => session.id === record.sessionId)
            ? record.sessionId
            : loadChatSessions().find(session => !session.isGroup && session.contactId === record.characterId)?.id;

        const reobserve = async () => {
            if (busy) return;
            setBusy("reobserve");
            setError("");
            try {
                await reobserveWorldline(record.id);
                setRecords(loadWorldlines());
                onNotice?.("重新观测好了，聊天记录还在");
            } catch (err) {
                setError(errorText(err));
            } finally {
                setBusy(null);
            }
        };
        const close = async () => {
            if (busy) return;
            setBusy("close");
            try {
                await closeWorldline(record.id);
                setRecords(loadWorldlines());
                setConfirmClose(false);
                setView({ type: "lab" });
                onNotice?.(`世界線 ${record.label} 已关闭`);
            } catch (err) {
                setError(errorText(err));
            } finally {
                setBusy(null);
            }
        };

        return (
            <section className="wl-app">
                <header className="wl-head">
                    <button type="button" className="wl-icon-btn" onClick={() => { setConfirmClose(false); setView({ type: "lab" }); }} aria-label="返回"><ChevronLeft size={24} /></button>
                    <div className="wl-head-title">
                        <b>{worldlineDisplayName(record, name)}</b>
                        <small>观测完成 · 世界線 {record.label}</small>
                    </div>
                    <button type="button" className="wl-icon-btn" onClick={() => void reobserve()} disabled={Boolean(busy)} aria-label="重新观测" title="重新观测">
                        {busy === "reobserve" ? <Loader2 size={20} className="wl-spin" /> : <RotateCw size={20} />}
                    </button>
                </header>
                <div className="wl-body">
                    <article className="wl-card wl-profile">
                        <div className="wl-profile-top">
                            <button type="button" className="wl-talent-back" onClick={() => setView({ type: "lab" })}>← タレント一覧へ戻る</button>
                            <span className="wl-world-badge">WORLD {record.label}</span>
                        </div>
                        <div className="wl-profile-main">
                            <div className="wl-profile-text">
                                <h1 className="wl-glitch-name" data-text={name}>{name}</h1>
                                <p className="wl-reading">
                                    {record.profile.kana && <span>{record.profile.kana}</span>}
                                    {record.profile.romaji && <span>{record.profile.romaji}</span>}
                                </p>
                                <p className="wl-tagline">{record.profile.tagline}</p>
                            </div>
                            <Silhouette />
                        </div>
                    </article>
                    <section className="wl-card wl-rows">
                        <div className="wl-row"><span>誕生日</span><b>{birthday ? `${birthday.month}月${birthday.day}日` : "不明"}</b></div>
                        <div className="wl-row"><span>ファンネーム</span><b>{record.profile.fanName || "—"}</b></div>
                        <div className="wl-row"><span>Accounts</span><b className="wl-garbled">{garbled(record.id)}</b></div>
                    </section>
                    {record.profile.diffs.length > 0 && (
                        <section className="wl-card wl-diff">
                            <div className="wl-diff-head"><b>和本线的差异</b><span className="wl-diff-score">{record.profile.score}%</span></div>
                            <table>
                                <thead>
                                    <tr><th aria-label="比较项" /><th>{record.title}</th><th>本线</th></tr>
                                </thead>
                                <tbody>
                                    {record.profile.diffs.map(diff => (
                                        <tr key={diff.aspect}>
                                            <td>{diff.aspect}</td>
                                            <td className="wl-diff-original">{diff.original}</td>
                                            <td className="wl-diff-main">{diff.main}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </section>
                    )}
                    <ParcelSummary record={record} name={name} onChat={sessionId ? () => openChatAt(sessionId) : undefined} />
                    {error && <p className="wl-error">{error}</p>}
                    <button type="button" className="wl-primary" disabled={!sessionId} onClick={() => sessionId && openChatAt(sessionId)}>
                        <MessageCircle size={18} />去这条世界线聊天
                    </button>
                    {confirmClose ? (
                        <div className="wl-confirm">
                            <p>关闭后，这条世界线的 TA、聊天记录和记忆都会删掉，不能恢复。</p>
                            <div>
                                <button type="button" className="wl-ghost" onClick={() => setConfirmClose(false)}>再想想</button>
                                <button type="button" className="wl-danger" onClick={() => void close()} disabled={busy === "close"}>
                                    {busy === "close" ? <Loader2 size={16} className="wl-spin" /> : null}关闭世界線 {record.label}
                                </button>
                            </div>
                        </div>
                    ) : (
                        <button type="button" className="wl-text-btn" onClick={() => setConfirmClose(true)}>关闭这条世界线</button>
                    )}
                </div>
            </section>
        );
    }

    return (
        <section className="wl-app">
            <header className="wl-head">
                <button type="button" className="wl-icon-btn" onClick={onClose} aria-label="返回"><ChevronLeft size={24} /></button>
                <div className="wl-head-title"><b>世界線ラボ</b><small>观测另一条世界线的 TA</small></div>
            </header>
            <div className="wl-body">
                <p className="wl-intro">
                    写下你想象中的 TA，AI 会生成另一条世界线上的 TA——比如出道前大家想象出来的<b>「原作」</b>、如果 TA 是反派、如果 TA 没当主播……
                </p>
                {characters.length === 0 ? (
                    <section className="wl-card wl-empty">还没有角色，先去「角色」里建一个吧。</section>
                ) : (
                    <>
                        <section className="wl-card">
                            <div className="wl-field-head">
                                <span>观测对象</span>
                                <select
                                    className="wl-select"
                                    value={baseId}
                                    onChange={event => { setBaseId(event.target.value); setError(""); }}
                                    aria-label="观测对象"
                                >
                                    {characters.map(character => <option key={character.id} value={character.id}>{character.name}</option>)}
                                </select>
                            </div>
                            <div className="wl-chips">
                                {suggestions.map(chip => (
                                    <button
                                        key={chip}
                                        type="button"
                                        className={`wl-chip${selected.includes(chip) ? " is-on" : ""}`}
                                        aria-pressed={selected.includes(chip)}
                                        onClick={() => toggleChip(chip)}
                                    >
                                        {chip}
                                    </button>
                                ))}
                                <button type="button" className="wl-chip wl-chip-ask" onClick={() => void askChips()} disabled={Boolean(busy)}>
                                    {busy === "chips" ? <Loader2 size={14} className="wl-spin" /> : <Sparkles size={14} />}
                                    {suggested ? "换一批" : `让${base?.name ?? "TA"}列几个`}
                                </button>
                            </div>
                            <textarea
                                className="wl-free"
                                rows={3}
                                value={free}
                                maxLength={400}
                                onChange={event => setFree(event.target.value)}
                                placeholder="写下你想象中的 TA：冷静、话很少、电脑特别厉害……"
                            />
                        </section>
                        <section className="wl-card">
                            <div className="wl-field-head"><span>偏移程度</span><b className="wl-shift-value">{shift}%</b></div>
                            <input
                                className="wl-range"
                                type="range"
                                min={0}
                                max={100}
                                value={shift}
                                onChange={event => setShift(Number(event.target.value))}
                                style={{ "--wl-fill": `${shift}%` } as CSSProperties}
                                aria-label="偏移程度"
                            />
                            <div className="wl-range-labels"><span>有点不一样</span><span>完全另一个人</span></div>
                            <p className="wl-shift-hint">{describeShift(shift)}</p>
                        </section>
                        <p className="wl-warning">
                            <TriangleAlert size={15} />
                            <span>对消灭防止：两条世界线的 TA<b>永远不会出现在同一个群聊里，也不会互相发消息</b>；本线的 TA 也看不到你们的聊天。</span>
                        </p>
                        {error && <p className="wl-error">{error}</p>}
                        <button type="button" className="wl-primary" onClick={() => void observe()} disabled={Boolean(busy) || !base}>
                            {busy === "observe" ? <Loader2 size={18} className="wl-spin" /> : null}観測する
                        </button>
                        {baseRecords.length > 0 && (
                            <section className="wl-card wl-list">
                                <b className="wl-list-title">已观测的世界线</b>
                                {baseRecords.map(record => (
                                    <button key={record.id} type="button" className="wl-list-row" onClick={() => { setError(""); setConfirmClose(false); setView({ type: "profile", id: record.id }); }}>
                                        <span className="wl-list-label">{record.label}</span>
                                        <span className="wl-list-name">{worldlineDisplayName(record, base?.name ?? "")}</span>
                                        <span className="wl-list-date">· {dateLabel(record.createdAt)}</span>
                                    </button>
                                ))}
                            </section>
                        )}
                    </>
                )}
            </div>
            {busy === "observe" && (
                <div className="wl-observing" role="status">
                    <div className="wl-observing-text" data-text="観測中">観測中</div>
                    <small>正在连接世界線 {base ? nextWorldlineLabel(base.id) : ""}……</small>
                </div>
            )}
        </section>
    );
}
