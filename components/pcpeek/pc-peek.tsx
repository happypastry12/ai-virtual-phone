"use client";

import { ChevronLeft, Loader2, RotateCw, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { openChatAt } from "@/lib/app-launch";
import { applyBirthdayPcInjection, notifyBirthdayProgress } from "@/lib/birthday/birthday-engine";
import { findCharacter } from "@/lib/character-task";
import { getZonedWallClockDate } from "@/lib/character-time";
import { loadChatMessages } from "@/lib/chat-storage";
import { getPcPeekStatus, preparePcSnapshot, reportPcPeekCaught, type PcCaughtResult } from "@/lib/pcpeek/pcpeek-engine";
import { countPcSnapshot, loadPcPeekLog, loadPcSnapshot, recordPcPeek, savePcSnapshot, type PcFile, type PcFileKind, type PcSnapshot } from "@/lib/pcpeek/pcpeek-storage";
import { PcWallpaper } from "./pc-wallpaper";

type Stage = "intro" | "loading" | "desktop";
type PcWindow = { id: string; kind: "folder" | "note" | "image" | "video" | "zip" | "browser" | "trash"; file?: PcFile };

type Props = {
    characterId: string;
    onClose: () => void;
};

// ── 图标 ───────────────────────────────────────────

export function PcIcon({ kind, size = 40 }: { kind: PcFileKind; size?: number }) {
    const s = { width: size, height: size };
    switch (kind) {
        case "folder":
            return (
                <svg {...s} viewBox="0 0 48 48" aria-hidden="true">
                    <path d="M4 12a3 3 0 0 1 3-3h11l4 5h19a3 3 0 0 1 3 3v21a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3Z" fill="#f2b632" />
                    <path d="M4 18h40v20a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3Z" fill="#ffd25e" />
                </svg>
            );
        case "zip":
            return (
                <svg {...s} viewBox="0 0 48 48" aria-hidden="true">
                    <path d="M4 12a3 3 0 0 1 3-3h11l4 5h19a3 3 0 0 1 3 3v21a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3Z" fill="#d9a23a" />
                    <path d="M4 18h40v20a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3Z" fill="#f5c85a" />
                    {[20, 25, 30, 35].map(y => <rect key={y} x={y % 10 === 0 ? 22 : 25} y={y} width="3" height="3" fill="#5a3a12" />)}
                </svg>
            );
        case "image":
            return (
                <svg {...s} viewBox="0 0 48 48" aria-hidden="true">
                    <rect x="7" y="9" width="34" height="30" rx="3" fill="#fff" stroke="#c9d3e3" strokeWidth="2" />
                    <circle cx="17" cy="18" r="3.5" fill="#f4c542" />
                    <path d="M9 35 L19 24 L26 31 L31 26 L39 35 Z" fill="#5fb37a" />
                </svg>
            );
        case "video":
            return (
                <svg {...s} viewBox="0 0 48 48" aria-hidden="true">
                    <rect x="7" y="10" width="34" height="28" rx="4" fill="#fff" stroke="#c9d3e3" strokeWidth="2" />
                    <rect x="16" y="18" width="16" height="12" rx="3" fill="#e5362f" />
                    <path d="M22 21 L27 24 L22 27 Z" fill="#fff" />
                </svg>
            );
        case "doc":
            return (
                <svg {...s} viewBox="0 0 48 48" aria-hidden="true">
                    <path d="M12 5h17l9 9v29H12Z" fill="#fff" stroke="#c9d3e3" strokeWidth="2" />
                    <rect x="16" y="20" width="18" height="14" rx="2" fill="#2b62c9" />
                    <text x="25" y="31" textAnchor="middle" fontSize="10" fontWeight="700" fill="#fff" fontFamily="sans-serif">W</text>
                </svg>
            );
        case "browser":
            return (
                <svg {...s} viewBox="0 0 48 48" aria-hidden="true">
                    <circle cx="24" cy="24" r="17" fill="#3d8bfd" />
                    <path d="M7 24h34M24 7c-6 5-6 29 0 34M24 7c6 5 6 29 0 34M10 15h28M10 33h28" stroke="#dbe9ff" strokeWidth="2" fill="none" />
                </svg>
            );
        case "trash":
            return (
                <svg {...s} viewBox="0 0 48 48" aria-hidden="true">
                    <path d="M13 15h22l-2 26H15Z" fill="#9fb4c9" />
                    <rect x="10" y="10" width="28" height="5" rx="2" fill="#c7d6e5" />
                    <path d="M19 20v16M24 20v16M29 20v16" stroke="#6f87a0" strokeWidth="2" />
                </svg>
            );
        default:
            return (
                <svg {...s} viewBox="0 0 48 48" aria-hidden="true">
                    <path d="M12 5h17l9 9v29H12Z" fill="#fff" stroke="#c9d3e3" strokeWidth="2" />
                    <path d="M29 5v9h9" fill="#e6ecf4" />
                    {[20, 25, 30, 35].map(y => <rect key={y} x="17" y={y} width={y === 35 ? 10 : 16} height="2" fill="#9aa7b8" />)}
                </svg>
            );
    }
}

function windowKindOf(file: PcFile): PcWindow["kind"] {
    switch (file.kind) {
        case "folder": return "folder";
        case "image": return "image";
        case "video": return "video";
        case "zip": return "zip";
        case "browser": return "browser";
        case "trash": return "trash";
        default: return "note";
    }
}

// ── 组件 ───────────────────────────────────────────

export function PcPeek({ characterId, onClose }: Props) {
    const character = useMemo(() => findCharacter(characterId), [characterId]);
    const name = character?.name ?? "TA";
    const [stage, setStage] = useState<Stage>("intro");
    const [snapshot, setSnapshot] = useState<PcSnapshot | null>(() => loadPcSnapshot(characterId));
    const [error, setError] = useState("");
    const [exitNote, setExitNote] = useState("");
    const [landscape, setLandscape] = useState(true);
    const [size, setSize] = useState({ w: 390, h: 760 });
    const [windows, setWindows] = useState<PcWindow[]>([]);
    const [danger, setDanger] = useState(0);
    const [caught, setCaught] = useState<(PcCaughtResult & { trapName?: string }) | null>(null);
    const [lineText, setLineText] = useState("");
    const [eventNote, setEventNote] = useState("");
    const [now, setNow] = useState(() => new Date());
    const rootRef = useRef<HTMLDivElement | null>(null);
    const dangerRef = useRef(0);
    const seenRef = useRef<string[]>([]);
    const caughtRef = useRef(false);
    const status = useMemo(() => getPcPeekStatus(characterId), [characterId]);
    const log = useMemo(() => loadPcPeekLog(characterId), [characterId, stage]);

    useLayoutEffect(() => {
        const node = rootRef.current;
        if (!node) return;
        const update = () => setSize({ w: node.clientWidth, h: node.clientHeight });
        update();
        const observer = new ResizeObserver(update);
        observer.observe(node);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        const timer = window.setInterval(() => setNow(new Date()), 15_000);
        return () => window.clearInterval(timer);
    }, []);

    const triggerCaught = useCallback((trapName?: string) => {
        if (caughtRef.current) return;
        caughtRef.current = true;
        recordPcPeek(characterId, true);
        const result = reportPcPeekCaught(characterId, seenRef.current, trapName);
        setCaught({ ...result, trapName });
    }, [characterId]);

    const bumpDanger = useCallback((amount: number) => {
        if (caughtRef.current) return;
        const next = Math.min(100, dangerRef.current + amount);
        dangerRef.current = next;
        setDanger(next);
        if (next >= 100 || Math.random() < next / 260) triggerCaught();
    }, [triggerCaught]);

    // 待得越久越危险
    useEffect(() => {
        if (stage !== "desktop") return;
        const timer = window.setInterval(() => bumpDanger(Math.max(1, status.risk / 20)), 5000);
        return () => window.clearInterval(timer);
    }, [stage, status.risk, bumpDanger]);

    // 被发现后：等 TA 在 LINE 上的那句话
    useEffect(() => {
        if (!caught?.sessionId) return;
        const sessionId = caught.sessionId;
        const check = () => {
            const reply = loadChatMessages(sessionId)
                .filter(message => message.role === "assistant" && !message.mediaType && message.content.trim() && message.createdAt >= caught.caughtAt)
                .pop();
            if (reply) setLineText(reply.content.split("\n")[0]);
        };
        check();
        const timer = window.setInterval(check, 1200);
        window.addEventListener("chat-messages-updated", check);
        return () => {
            window.clearInterval(timer);
            window.removeEventListener("chat-messages-updated", check);
        };
    }, [caught]);

    const startPeek = async () => {
        setStage("loading");
        setError("");
        setExitNote("");
        try {
            const prepared = await preparePcSnapshot(characterId);
            // 生日事件进行中：桌面上多一个线索文件
            const injected = applyBirthdayPcInjection(prepared);
            const next = injected === prepared ? prepared : savePcSnapshot(injected);
            setSnapshot(next);
            dangerRef.current = 0;
            seenRef.current = [];
            caughtRef.current = false;
            setDanger(0);
            setWindows([]);
            setCaught(null);
            setLineText("");
            setStage("desktop");
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
            setStage("intro");
        }
    };

    const leave = () => {
        if (!caughtRef.current) {
            recordPcPeek(characterId, false);
            setExitNote(`没被发现，安全撤退。看了 ${seenRef.current.length} 样东西。`);
        } else {
            setExitNote(`上次被${name}发现了……`);
        }
        setStage("intro");
        setWindows([]);
    };

    const openFile = (file: PcFile) => {
        if (caughtRef.current) return;
        seenRef.current = [...seenRef.current, file.name];
        const kind = windowKindOf(file);
        setWindows(list => {
            const rest = list.filter(item => item.file?.id !== file.id);
            // 文件夹 + 一个文件窗口最多同时开两个
            const keep = kind === "folder" ? [] : rest.filter(item => item.kind === "folder").slice(-1);
            return [...keep, { id: `${file.id}_${Date.now()}`, kind, file }];
        });
        if (file.trap) {
            window.setTimeout(() => triggerCaught(file.name), 900);
            return;
        }
        if (file.id.startsWith("event_")) {
            const progressed = notifyBirthdayProgress(characterId, "pc");
            if (progressed) {
                setEventNote(`🎂 找到线索了：${progressed.script.pc.found}`);
                window.setTimeout(() => setEventNote(""), 5000);
            }
        }
        bumpDanger(Math.max(4, status.risk / 3));
    };

    const closeWindow = (id: string) => setWindows(list => list.filter(item => item.id !== id));

    const local = getZonedWallClockDate(now, character?.timeZone);
    const clock = `${String(local.getHours()).padStart(2, "0")}:${String(local.getMinutes()).padStart(2, "0")}`;
    const date = `${local.getFullYear()}/${String(local.getMonth() + 1).padStart(2, "0")}/${String(local.getDate()).padStart(2, "0")}`;

    // ── 偷看前 ───────────────────────────────────────
    if (stage !== "desktop" || !snapshot) {
        const counts = snapshot ? countPcSnapshot(snapshot) : null;
        return (
            <div className="pc-root pc-intro" ref={rootRef}>
                <header className="pc-intro-head">
                    <button type="button" className="pc-icon-btn" onClick={onClose} aria-label="返回"><ChevronLeft size={22} /></button>
                    <b>PC拝見</b>
                </header>
                <main className="pc-intro-body">
                    <div className="pc-target">
                        {character?.avatar
                            // eslint-disable-next-line @next/next/no-img-element
                            ? <img src={character.avatar} alt="" />
                            : <span>{name.slice(0, 1)}</span>}
                        <div><b>{name}</b><small>选一台要偷看的设备</small></div>
                    </div>
                    <div className="pc-device-tabs">
                        <button type="button" onClick={onClose}>📱 手机</button>
                        <button type="button" className="on">💻 电脑 <em>NEW</em></button>
                    </div>
                    <div className="pc-preview">
                        {snapshot ? <PcWallpaper style={snapshot.wallpaper.style} accent={snapshot.wallpaper.accent} /> : <div className="pc-preview-blank" />}
                        <span>{snapshot ? "点开后横屏查看" : "还没看过这台电脑"}</span>
                    </div>
                    <div className="pc-rows">
                        <div><span>最后使用</span><em>{status.minutesAgo} 分钟前（TA{status.doing}）</em></div>
                        <div>
                            <span>被发现的概率</span>
                            <em className="pc-risk"><i style={{ width: `${status.risk}%` }} />{status.risk}%</em>
                        </div>
                        <div>
                            <span>这台电脑里</span>
                            <em>{counts ? `桌面 ${counts.desktop} 项 · 记事本 ${counts.notes} 篇 · 浏览记录 ${counts.history} 条` : "第一次看要先开机"}</em>
                        </div>
                        {log.peeks > 0 && <div><span>偷看过</span><em>{log.peeks} 次，被抓 {log.caught} 次</em></div>}
                    </div>
                    {error && <p className="pc-error">{error}</p>}
                    {exitNote && <p className="pc-note">{exitNote}</p>}
                    <button type="button" className="pc-go" disabled={stage === "loading"} onClick={() => void startPeek()}>
                        {stage === "loading" ? <><Loader2 size={16} className="pc-spin" />{snapshot ? "正在开机……" : "正在开机（第一次会久一点）"}</> : `偷看${name}的电脑`}
                    </button>
                    <p className="pc-hint">看得越久、点得越多，越容易被发现。被发现时 TA 会马上在 LINE 里找你。第一次看、或隔了 6 小时以上再看时，会调用一次模型。</p>
                </main>
            </div>
        );
    }

    // ── 桌面 ─────────────────────────────────────────
    const screenW = landscape ? size.h : size.w;
    const screenH = landscape ? size.w : size.h;
    const screenStyle = landscape
        // 逆时针转 90°：手机向左横过来（Home 条在右边）时是正的
        ? { width: screenW, height: screenH, transform: `translateY(${size.h}px) rotate(-90deg)`, transformOrigin: "top left" }
        : { width: screenW, height: screenH };

    const renderWindowBody = (win: PcWindow) => {
        const file = win.file;
        if (win.kind === "folder" || win.kind === "trash") {
            const children = file?.children ?? [];
            return (
                <div className="pc-explorer">
                    <div className="pc-explorer-nav"><span>← → ↑</span><span className="pc-path">デスクトップ ＞ {file?.name}</span></div>
                    <div className="pc-explorer-main">
                        <ul className="pc-explorer-side">
                            <li>💻 PC</li><li>🖥 デスクトップ</li><li>🖼 写真</li><li>📄 ドキュメント</li><li>⬇ ダウンロード</li>
                        </ul>
                        <div className="pc-explorer-grid">
                            {children.length === 0 && <p className="pc-empty">{win.kind === "trash" ? "ごみ箱は空です" : "このフォルダーは空です"}</p>}
                            {children.map(child => (
                                <button key={child.id} type="button" className="pc-file" onClick={() => openFile(child)}>
                                    <span className="pc-file-icon"><PcIcon kind={child.kind} size={34} />{child.locked && <i className="pc-lock">🔒</i>}</span>
                                    <span className="pc-file-name">{child.name}</span>
                                </button>
                            ))}
                        </div>
                    </div>
                </div>
            );
        }
        if (win.kind === "browser") {
            return (
                <ul className="pc-history">
                    {snapshot.browser.length === 0 && <li className="pc-empty">履歴はありません</li>}
                    {snapshot.browser.map(entry => (
                        <li key={entry.id}><b>{entry.title}</b><small>{entry.url}</small></li>
                    ))}
                </ul>
            );
        }
        if (file?.locked) {
            return <div className="pc-locked-body">🔒 このファイルは保護されています<small>（パスワードが必要です）</small></div>;
        }
        if (win.kind === "zip") {
            const children = file?.children ?? [];
            return children.length ? (
                <ul className="pc-history">{children.map(child => <li key={child.id}><b>{child.name}</b><small>{child.kind}</small></li>)}</ul>
            ) : <div className="pc-locked-body">🔒 パスワードを入力してください<small>（わからない）</small></div>;
        }
        if (win.kind === "image" || win.kind === "video") {
            return (
                <div className={`pc-media ${win.kind}`}>
                    {win.kind === "video" && <span className="pc-play">▶</span>}
                    <p>{file?.caption || file?.name}</p>
                </div>
            );
        }
        return <pre className="pc-notepad">{file?.content || "（空白）"}</pre>;
    };

    const windowTitle = (win: PcWindow) => {
        if (win.kind === "browser") return "🌐 ブラウザ — 履歴";
        if (win.kind === "folder" || win.kind === "trash") return `📁 ${win.file?.name ?? ""}`;
        if (win.kind === "note") return `📝 ${win.file?.name ?? ""} — メモ帳`;
        if (win.kind === "image") return `🖼 ${win.file?.name ?? ""} — フォト`;
        if (win.kind === "video") return `▶ ${win.file?.name ?? ""}`;
        return `🗜 ${win.file?.name ?? ""}`;
    };

    return (
        <div className="pc-root pc-desktop-root" ref={rootRef}>
            <div className={`pc-screen${screenH > screenW ? " portrait" : ""}`} style={screenStyle}>
                <PcWallpaper style={snapshot.wallpaper.style} accent={snapshot.wallpaper.accent} />
                <div className="pc-icons">
                    {snapshot.desktop.map(file => (
                        <button key={file.id} type="button" className="pc-desk-icon" onClick={() => openFile(file)}>
                            <span className="pc-desk-icon-img"><PcIcon kind={file.kind} size={36} />{file.addedAt && <i className="pc-new-dot" />}</span>
                            <span className="pc-desk-icon-name">{file.name}</span>
                        </button>
                    ))}
                </div>
                <div className={`pc-sticky${caught ? " caught" : ""}`}>
                    {caught && <span className="pc-bareta">⚠ バレた!</span>}
                    <b>{snapshot.sticky.title}</b>
                    {snapshot.sticky.lines.map((line, index) => <span key={index}>・{line}</span>)}
                </div>
                <div className={`pc-windows${windows.length > 1 ? " two" : ""}`}>
                    {windows.map((win, index) => (
                        <div key={win.id} className={`pc-window pc-window-${win.kind}${index === windows.length - 1 ? " top" : ""}`} style={{ zIndex: 10 + index }}>
                            <div className="pc-window-bar">
                                <span>{windowTitle(win)}</span>
                                <i>— ▢</i>
                                <button type="button" onClick={() => closeWindow(win.id)} aria-label="关闭"><X size={14} /></button>
                            </div>
                            <div className="pc-window-body">{renderWindowBody(win)}</div>
                        </div>
                    ))}
                </div>
                {eventNote && <div className="pc-event-note">{eventNote}</div>}
                {caught && (
                    <div className="pc-line-banner">
                        <span className="pc-line-logo">LINE</span>
                        <span className="pc-line-text"><b>{name}</b>{lineText || "……"}</span>
                        <em>現在</em>
                    </div>
                )}
                <div className="pc-taskbar">
                    <span className="pc-weather">☁ <b>{snapshot.weather.temp}</b> {snapshot.weather.text}</span>
                    <span className="pc-start"><i /><i /><i /><i /></span>
                    <span className="pc-search">🔍 検索</span>
                    <span className="pc-eye" title="被发现的危险">👁 {Math.round(danger)}%</span>
                    <span className="pc-clock">{clock}<br />{date}</span>
                    <div className="pc-danger" style={{ width: `${danger}%` }} />
                </div>
                <div className="pc-controls">
                    <button type="button" onClick={leave}><ChevronLeft size={14} />离开</button>
                    <button type="button" onClick={() => setLandscape(value => !value)}><RotateCw size={13} />{landscape ? "竖屏" : "横屏"}</button>
                </div>
                {caught && (
                    <div className="pc-caught">
                        <p>被{name}发现了。TA 正在 LINE 上找你。</p>
                        <div>
                            {caught.sessionId && <button type="button" className="primary" onClick={() => openChatAt(caught.sessionId as string)}>去 LINE 解释</button>}
                            <button type="button" onClick={leave}>关掉电脑</button>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
