"use client";

import { ChevronLeft, ChevronRight, Loader2, RefreshCw, Lock, Settings2, Sparkles, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { consumeAppLaunchParams, openAppWith } from "@/lib/app-launch";
import { CHAT_SCENES, requestChatScenePicker } from "@/lib/chat-scene";
import { isLikelySmoker } from "@/lib/chat-scene-engine";
import { injectBirthdayBbs, notifyBirthdayProgress } from "@/lib/birthday/birthday-engine";
import { findDirectSession } from "@/lib/fan-card";
import { loadCharacters } from "@/lib/character-storage";
import type { Character } from "@/lib/character-types";
import { loadChatContacts } from "@/lib/chat-storage";
import {
    addFriendPost,
    createHomepage,
    getHomepageUserName,
    postToHomepageBbs,
    regenerateHomepageTheme,
    registerHomepageVisit,
    updateHomepageContent,
} from "@/lib/homepage/homepage-engine";
import {
    DEFAULT_LABELS,
    HOMEPAGE_FREQUENCY_LABELS,
    HOMEPAGE_UPDATED_EVENT,
    deleteHomepage,
    isKiriban,
    loadHomepage,
    loadHomepages,
    updateHomepage,
    type CharacterHomepage,
    type HomepageFrequency,
} from "@/lib/homepage/homepage-storage";
import { worldlineSuffix } from "@/lib/worldline/worldline-storage";
import { homepagePrankScript } from "@/lib/prank/prank-engine";
import { PRANK_OPEN_EVENT, loadPrankFrequency } from "@/lib/prank/prank-storage";

type View = "list" | "top" | "profile" | "bbs";

type Props = {
    onClose: () => void;
    onNotice?: (message: string) => void;
};

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error || "出错了");
}

function slugOf(name: string): string {
    const ascii = name.normalize("NFKD").replace(/[^a-z0-9]/gi, "").toLowerCase();
    return ascii || `hp${Math.abs(Array.from(name).reduce((sum, ch) => sum * 31 + ch.charCodeAt(0), 7) % 99999)}`;
}

function formatDate(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    return `${date.getMonth() + 1}/${date.getDate()}`;
}

function formatPostTime(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function relativeTime(iso?: string): string {
    if (!iso) return "";
    const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    if (minutes < 1) return "刚刚";
    if (minutes < 60) return `${minutes} 分钟前`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours} 小时前`;
    return `${Math.round(hours / 24)} 天前`;
}

function motifBackground(page: CharacterHomepage): string {
    const motif = Array.from(page.theme.motif || "⭐");
    const first = motif[0] || "⭐";
    const second = motif[1] || first;
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='88' height='88'><rect width='88' height='88' fill='${page.theme.background}'/>`
        + `<text x='22' y='34' font-size='26' text-anchor='middle'>${first}</text>`
        + `<text x='66' y='78' font-size='26' text-anchor='middle' transform='rotate(-14 66 70)'>${second}</text></svg>`;
    return `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}")`;
}

function Avatar({ character, size = 44 }: { character?: Character | null; size?: number }) {
    if (character?.avatar) {
        // eslint-disable-next-line @next/next/no-img-element
        return <img className="hp-avatar" src={character.avatar} alt="" style={{ width: size, height: size }} />;
    }
    return (
        <span className="hp-avatar hp-avatar-fallback" style={{ width: size, height: size, fontSize: size * 0.45 }}>
            {(character?.name || "?").slice(0, 1)}
        </span>
    );
}

export function HomepageApp({ onClose, onNotice }: Props) {
    const [characters, setCharacters] = useState<Character[]>([]);
    const [pages, setPages] = useState<CharacterHomepage[]>([]);
    const [view, setView] = useState<View>("list");
    const [currentId, setCurrentId] = useState<string | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string>("");
    const [visit, setVisit] = useState<{ counter: number; kiriban: boolean } | null>(null);
    const [showSettings, setShowSettings] = useState(false);
    const [draftName, setDraftName] = useState("");
    const [draftBody, setDraftBody] = useState("");

    const refresh = useCallback(() => {
        setCharacters(loadCharacters());
        setPages(loadHomepages());
    }, []);

    const openPage = useCallback((characterId: string, nextView: View = "top") => {
        setCurrentId(characterId);
        setError("");
        setShowSettings(false);
        if (loadHomepage(characterId)) {
            setVisit(nextView === "top" ? registerHomepageVisit(characterId) : null);
            setView(nextView);
        } else {
            setView("list");
        }
        setDraftName(getHomepageUserName(characterId));
        refresh();
    }, [refresh]);

    useEffect(() => {
        refresh();
        const launch = consumeAppLaunchParams("homepage");
        if (launch?.characterId) openPage(launch.characterId, (launch.page as View) || "top");
        const onUpdated = () => refresh();
        const onLaunch = (event: Event) => {
            if ((event as CustomEvent).detail?.appId !== "homepage") return;
            const params = consumeAppLaunchParams("homepage");
            if (params?.characterId) openPage(params.characterId, (params.page as View) || "top");
        };
        window.addEventListener(HOMEPAGE_UPDATED_EVENT, onUpdated);
        window.addEventListener("app-launch-params", onLaunch);
        return () => {
            window.removeEventListener(HOMEPAGE_UPDATED_EVENT, onUpdated);
            window.removeEventListener("app-launch-params", onLaunch);
        };
    }, [refresh, openPage]);

    const page = useMemo(() => pages.find(item => item.characterId === currentId) ?? null, [pages, currentId]);
    const owner = useMemo(() => characters.find(item => item.id === currentId) ?? null, [characters, currentId]);
    const labels = page?.labels ?? DEFAULT_LABELS;

    const run = useCallback(async (key: string, task: () => Promise<unknown>, done?: string) => {
        setBusy(key);
        setError("");
        try {
            await task();
            refresh();
            if (done) onNotice?.(done);
        } catch (err) {
            setError(errorText(err));
        } finally {
            setBusy(null);
        }
    }, [onNotice, refresh]);

    // 生日事件：看了掲示板上的可疑留言就算查过了
    useEffect(() => {
        if (view !== "bbs" || !currentId) return;
        const progressed = notifyBirthdayProgress(currentId, "bbs");
        if (progressed) onNotice?.(`🎂 找到线索了：${progressed.script.bbs.found}`);
    }, [view, currentId, onNotice]);

    const handleCreate = (characterId: string) => run(`create:${characterId}`, async () => {
        await createHomepage(characterId);
        injectBirthdayBbs(characterId);
        openPage(characterId, "top");
    }, "主页开好了");

    const contactIds = useMemo(() => new Set(loadChatContacts().map(contact => contact.characterId)), [characters]);
    const sortedCharacters = useMemo(() => {
        const has = new Set(pages.map(item => item.characterId));
        return [...characters].sort((a, b) => Number(has.has(b.id)) - Number(has.has(a.id))
            || Number(contactIds.has(b.id)) - Number(contactIds.has(a.id)));
    }, [characters, pages, contactIds]);

    // ── 列表 ───────────────────────────────────────────
    if (view === "list" || !page) {
        return (
            <section className="hp-app hp-app-list">
                <header className="hp-list-header">
                    <button type="button" className="hp-icon-btn" onClick={onClose} aria-label="返回桌面"><ChevronLeft size={20} /></button>
                    <div>
                        <h1>主页</h1>
                        <p>角色们自己搭的平成风个人网站</p>
                    </div>
                </header>
                <main className="hp-list">
                    {error && <div className="hp-error">{error}</div>}
                    {sortedCharacters.length === 0 && <div className="hp-empty">还没有角色。先去「角色」里建一个吧。</div>}
                    {sortedCharacters.map(character => {
                        const homepage = pages.find(item => item.characterId === character.id);
                        const creating = busy === `create:${character.id}`;
                        return (
                            <div key={character.id} className="hp-list-row">
                                <Avatar character={character} />
                                <div className="hp-list-text">
                                    <b>{character.name}{worldlineSuffix(character.id)}</b>
                                    <span>{homepage ? `${homepage.title} · ${relativeTime(homepage.updatedAt)}更新` : "还没有主页"}</span>
                                </div>
                                {homepage ? (
                                    <button type="button" className="hp-pill" onClick={() => openPage(character.id, "top")}>去看看<ChevronRight size={14} /></button>
                                ) : (
                                    <button type="button" className="hp-pill hp-pill-primary" disabled={Boolean(busy)} onClick={() => void handleCreate(character.id)}>
                                        {creating ? <><Loader2 size={14} className="hp-spin" />搭建中</> : "让 TA 开主页"}
                                    </button>
                                )}
                            </div>
                        );
                    })}
                    <p className="hp-hint">开主页、更新资料、回帖都会用 TA 的聊天 API 调用一次模型。</p>
                </main>
            </section>
        );
    }

    const url = `http://${slugOf(owner?.name || page.title)}.homepage.jp/${view === "top" ? "" : view === "profile" ? "profile.html" : "bbs.cgi"}`;
    const chrome = (title: string, dark: boolean) => (
        <div className={`hp-browser-bar${dark ? " dark" : ""}`}>
            <div className="hp-browser-row">
                <button type="button" className="hp-icon-btn" onClick={() => (view === "top" ? setView("list") : setView("top"))} aria-label="返回">
                    <ChevronLeft size={20} />
                </button>
                <span className="hp-browser-title">{title}</span>
                <button type="button" className="hp-icon-btn" onClick={() => setShowSettings(true)} aria-label="主页设置"><Settings2 size={18} /></button>
            </div>
            <div className="hp-address"><Lock size={11} />{url}</div>
        </div>
    );

    const settingsSheet = showSettings && (
        <div className="hp-sheet-mask" onClick={() => setShowSettings(false)}>
            <div className="hp-sheet" onClick={event => event.stopPropagation()}>
                <div className="hp-sheet-grab" />
                <h3>主页设置</h3>
                <label className="hp-sheet-row">
                    <span>资料更新频率</span>
                    <select
                        value={page.frequency}
                        onChange={event => {
                            const frequency = event.target.value as HomepageFrequency;
                            updateHomepage(page.characterId, current => ({ ...current, frequency }));
                            refresh();
                        }}
                    >
                        {(Object.keys(HOMEPAGE_FREQUENCY_LABELS) as HomepageFrequency[]).map(key => (
                            <option key={key} value={key}>{HOMEPAGE_FREQUENCY_LABELS[key]}</option>
                        ))}
                    </select>
                </label>
                <label className="hp-sheet-row">
                    <span>自动更新后，TA 来 LINE 叫我看</span>
                    <input type="checkbox" checked={page.notifyOnUpdate} onChange={event => {
                        const notifyOnUpdate = event.target.checked;
                        updateHomepage(page.characterId, current => ({ ...current, notifyOnUpdate }));
                        refresh();
                    }} />
                </label>
                <label className="hp-sheet-row">
                    <span>其他角色偶尔来掲示板留言</span>
                    <input type="checkbox" checked={page.friendPosts} onChange={event => {
                        const friendPosts = event.target.checked;
                        updateHomepage(page.characterId, current => ({ ...current, friendPosts }));
                        refresh();
                    }} />
                </label>
                <div className="hp-sheet-actions">
                    <button type="button" disabled={Boolean(busy)} onClick={() => void run("update", () => updateHomepageContent(page.characterId), "资料更新好了")}>
                        {busy === "update" ? <Loader2 size={14} className="hp-spin" /> : <RefreshCw size={14} />}让 TA 现在更新资料
                    </button>
                    <button type="button" disabled={Boolean(busy)} onClick={() => void run("theme", () => regenerateHomepageTheme(page.characterId), "换好样式了")}>
                        {busy === "theme" ? <Loader2 size={14} className="hp-spin" /> : <Sparkles size={14} />}换个样式
                    </button>
                    <button type="button" disabled={Boolean(busy)} onClick={() => void run("friend", async () => {
                        const result = await addFriendPost(page.characterId);
                        if (!result) throw new Error("没有能来留言的好友角色（需要是你的 LINE 好友，并且绑了 API）。");
                    }, "有人来留言了")}>
                        {busy === "friend" ? <Loader2 size={14} className="hp-spin" /> : <Sparkles size={14} />}叫个朋友来留言
                    </button>
                    <button type="button" className="danger" onClick={() => {
                        if (!window.confirm(`删除「${page.title}」？资料和留言都会清空。`)) return;
                        deleteHomepage(page.characterId);
                        setShowSettings(false);
                        setView("list");
                        refresh();
                    }}>
                        <Trash2 size={14} />删除这个主页
                    </button>
                </div>
                {error && <div className="hp-error">{error}</div>}
            </div>
        </div>
    );

    // ── 首页（平成风）───────────────────────────────────
    if (view === "top") {
        const counter = visit?.counter ?? page.counter;
        const digits = String(counter).padStart(6, "0").split("");
        const [beforeN, afterN] = labels.visitor.split("{n}");
        return (
            <section className="hp-app">
                {chrome(page.title, true)}
                <main className="hp-retro" style={{ backgroundImage: motifBackground(page), backgroundColor: page.theme.background }}>
                    <h1 className="hp-retro-title" style={{ backgroundImage: `linear-gradient(90deg, ${page.theme.titleFrom}, ${page.theme.titleTo})` }}>{page.title}</h1>
                    <div className="hp-band" style={{ background: page.theme.bandBg, color: page.theme.bandColor }}>
                        <span className="hp-band-track">{page.tagline}　　{page.tagline}　　</span>
                    </div>
                    <div className="hp-counter">
                        {beforeN}<span className="hp-digits">{digits.map((digit, index) => <b key={index}>{digit}</b>)}</span>{afterN}
                    </div>
                    {visit?.kiriban && (
                        <button type="button" className="hp-kiriban" onClick={() => { setDraftBody(`キリ番 ${counter} 踏みました！`); setView("bbs"); }}>
                            🎉 キリ番 {counter}！去{labels.bbs}报告一下
                        </button>
                    )}
                    <nav className="hp-links" style={{ color: page.theme.linkColor }}>
                        <button type="button" onClick={() => setView("profile")}>{labels.profile}</button>
                        <button type="button" onClick={() => setView("bbs")}>
                            {labels.bbs}{page.posts.some(post => post.authorType === "character" && Date.now() - new Date(post.createdAt).getTime() < 86_400_000) && <span className="hp-new">NEW!</span>}
                        </button>
                        <button type="button" onClick={() => openAppWith("standby", { characterId: page.characterId })}>配信待機所</button>
                        <button type="button" onClick={() => {
                            const chat = findDirectSession(page.characterId);
                            if (!chat) {
                                onNotice?.("先加 TA 的 LINE 好友，才能一起去");
                                return;
                            }
                            requestChatScenePicker(chat.id);
                            window.dispatchEvent(new CustomEvent("open-app", { detail: { appId: "chat", sessionId: chat.id } }));
                        }}>
                            {CHAT_SCENES[isLikelySmoker(page.characterId) ? "smoking" : "veranda"].name}
                        </button>
                        <button type="button" onClick={() => openAppWith("yume", { characterId: page.characterId })}>夢の跡</button>
                        {loadPrankFrequency(page.characterId) !== "off" && (
                            <button
                                type="button"
                                className="hp-prank-link"
                                onClick={() => window.dispatchEvent(new CustomEvent(PRANK_OPEN_EVENT, { detail: { characterId: page.characterId, script: homepagePrankScript(page.characterId) } }))}
                            >
                                {homepagePrankScript(page.characterId).title}
                            </button>
                        )}
                    </nav>
                    <div className="hp-log">
                        <h4>■ {labels.log}</h4>
                        {page.logs.slice(0, 6).map((log, index) => (
                            <div key={log.id}>{formatDate(log.at)}　{log.text}{index === 0 && Date.now() - new Date(log.at).getTime() < 3 * 86_400_000 && <span className="hp-new">NEW!</span>}</div>
                        ))}
                    </div>
                    <div className="hp-88s">
                        <span style={{ background: page.theme.bandBg, color: page.theme.bandColor }}>{owner?.name || "?"}<br />LINK FREE</span>
                        <span className="hp-88-alt">since<br />{formatPostTime(page.createdAt).slice(0, 10)}</span>
                    </div>
                    <p className="hp-small">推奨 800×600 ｜ Netscape Navigator 4.0</p>
                </main>
                {settingsSheet}
            </section>
        );
    }

    // ── 资料页（清爽风）─────────────────────────────────
    if (view === "profile") {
        const recentChanges = page.fields.filter(field => field.changedAt).sort((a, b) => (b.changedAt || "").localeCompare(a.changedAt || ""));
        return (
            <section className="hp-app">
                {chrome(labels.profile, false)}
                <main className="hp-profile">
                    <nav className="hp-profile-nav">
                        <button type="button" onClick={() => setView("top")}><i style={{ background: "#ff6a1a" }} />トップ</button>
                        <button type="button" className="on"><i style={{ background: "#2bd42b" }} />{labels.profile}</button>
                        <button type="button" onClick={() => setView("bbs")}><i style={{ background: "#1ac8ff" }} />{labels.bbs}</button>
                    </nav>
                    <div className="hp-profile-card">
                        {recentChanges[0] && (
                            <div className="hp-updated"><RefreshCw size={12} />{relativeTime(recentChanges[0].changedAt)}更新了「{recentChanges[0].label}」</div>
                        )}
                        <div className="hp-profile-name">{owner?.name || page.title}</div>
                        <div className="hp-profile-photo"><Avatar character={owner} size={150} /></div>
                        <dl className="hp-fields">
                            {page.fields.map(field => (
                                <div key={field.label}>
                                    <dt>{field.label}</dt>
                                    <dd>
                                        {field.value}
                                        {field.changedAt && Date.now() - new Date(field.changedAt).getTime() < 7 * 86_400_000 && <span className="hp-newtag">NEW</span>}
                                        {field.previous && <s>{field.previous}</s>}
                                    </dd>
                                </div>
                            ))}
                        </dl>
                    </div>
                    <button type="button" className="hp-freq" onClick={() => setShowSettings(true)}>
                        <Settings2 size={16} />资料更新频率<span>{HOMEPAGE_FREQUENCY_LABELS[page.frequency]} ▾</span>
                    </button>
                    {error && <div className="hp-error">{error}</div>}
                </main>
                {settingsSheet}
            </section>
        );
    }

    // ── 掲示板 ─────────────────────────────────────────
    const submit = () => {
        const body = draftBody.trim();
        if (!body || busy) return;
        setDraftBody("");
        void run("post", () => postToHomepageBbs(page.characterId, { authorName: draftName, body }));
    };
    return (
        <section className="hp-app">
            {chrome(labels.bbs, true)}
            <main className="hp-bbs">
                <div className="hp-bbs-head">★☆ {labels.bbs} ☆★</div>
                <div className="hp-bbs-form">
                    <label>お名前<input value={draftName} onChange={event => setDraftName(event.target.value)} maxLength={20} /></label>
                    <label>本文<textarea value={draftBody} onChange={event => setDraftBody(event.target.value)} maxLength={400} rows={3} /></label>
                    <div className="hp-bbs-buttons">
                        <button type="button" disabled={!draftBody.trim() || Boolean(busy)} onClick={submit}>{busy === "post" ? "送信中…" : "投稿する"}</button>
                        <button type="button" onClick={() => setDraftBody("")}>リセット</button>
                    </div>
                    {error && <div className="hp-error">{error}</div>}
                </div>
                {page.posts.length === 0 && <div className="hp-bbs-empty">まだ書き込みがありません。一番乗りしよう。</div>}
                {page.posts.map(post => (
                    <article key={post.id} className="hp-post">
                        <div className="hp-post-head">
                            <b className={post.authorType === "user" ? "me" : ""}>[{post.number}] {post.authorName}</b>
                            <span>{formatPostTime(post.createdAt)}</span>
                        </div>
                        <div className="hp-post-body">{post.body}</div>
                        {post.reply && <div className="hp-post-reply"><em>管理人：</em>{post.reply.body}</div>}
                        {post.replyPending && <div className="hp-post-reply pending"><Loader2 size={12} className="hp-spin" />管理人が返信を書いています…</div>}
                    </article>
                ))}
                {isKiriban(page.counter) && <p className="hp-small dark">※ キリ番を踏んだ人は報告してね</p>}
            </main>
            {settingsSheet}
        </section>
    );
}
