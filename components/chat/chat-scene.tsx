"use client";

import { Loader2 } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
    CHAT_SCENES,
    CHAT_SCENE_ORDER,
    CHAT_SCENE_PACE_LABELS,
    formatClock,
    getSceneOpenStatus,
    loadChatSceneNotes,
    loadChatSceneSettings,
    saveChatSceneSettings,
    sceneLocalDate,
    type ActiveChatScene,
    type ChatSceneEnding,
    type ChatSceneId,
    type ChatScenePace,
} from "@/lib/chat-scene";
import { isLikelySmoker } from "@/lib/chat-scene-engine";

// ── 场景插画（SVG，按 360×200 画，裁切铺满） ──────────────────

function Silhouette({ x, scale = 1 }: { x: number; scale?: number }) {
    return (
        <g transform={`translate(${x} 200) scale(${scale})`} fill="#09080c">
            <circle cx="0" cy="-96" r="25" />
            <rect x="-11" y="-78" width="22" height="18" />
            <path d="M-60 4 Q-58 -58 0 -64 Q58 -58 60 4 Z" />
        </g>
    );
}

export function ChatSceneArt({ sceneId, clock }: { sceneId: ChatSceneId; clock?: string }) {
    const uid = useId().replace(/:/g, "");
    const vignette = (
        <>
            <defs>
                <radialGradient id={`vg-${uid}`} cx="50%" cy="45%" r="75%">
                    <stop offset="55%" stopColor="#000" stopOpacity="0" />
                    <stop offset="100%" stopColor="#000" stopOpacity="0.55" />
                </radialGradient>
            </defs>
            <rect width="360" height="200" fill={`url(#vg-${uid})`} />
        </>
    );
    if (sceneId === "veranda") {
        return (
            <svg className="chat-scene-art" viewBox="0 0 360 200" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
                <defs>
                    <linearGradient id={`sky-${uid}`} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0" stopColor="#151a44" />
                        <stop offset="1" stopColor="#343a80" />
                    </linearGradient>
                </defs>
                <rect width="360" height="200" fill={`url(#sky-${uid})`} />
                {[[40, 30], [90, 52], [150, 22], [210, 48], [250, 18], [330, 70], [20, 80]].map(([cx, cy]) => (
                    <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="1.3" fill="#fff" opacity="0.7" />
                ))}
                <circle cx="292" cy="44" r="32" fill="#fff4c9" opacity="0.16" />
                <circle cx="292" cy="44" r="16" fill="#fff4c9" />
                {[[0, 120, 40, 60], [44, 132, 30, 50], [80, 112, 46, 70], [132, 138, 36, 50], [176, 118, 40, 70], [222, 128, 52, 60], [280, 108, 38, 80], [322, 126, 40, 60]].map(([x, y, w, h]) => (
                    <g key={`${x}-${y}`}>
                        <rect x={x} y={y} width={w} height={h} fill="#141631" />
                        <rect x={x + 6} y={y + 8} width="5" height="4" fill="#ffd98a" opacity="0.75" />
                        <rect x={x + w - 12} y={y + 20} width="5" height="4" fill="#ffd98a" opacity="0.5" />
                    </g>
                ))}
                <rect x="0" y="136" width="360" height="7" fill="#6066ad" />
                {Array.from({ length: 19 }, (_, index) => (
                    <rect key={index} x={index * 20 + 4} y="143" width="5" height="57" fill="#3d4284" />
                ))}
                <Silhouette x={150} scale={0.92} />
                {vignette}
            </svg>
        );
    }
    if (sceneId === "konbini") {
        return (
            <svg className="chat-scene-art" viewBox="0 0 360 200" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
                <rect width="360" height="200" fill="#121318" />
                <rect x="26" y="24" width="308" height="134" fill="#eef3ff" />
                <rect x="26" y="24" width="103" height="14" fill="#2fa24f" />
                <rect x="129" y="24" width="103" height="14" fill="#f5a524" />
                <rect x="232" y="24" width="102" height="14" fill="#2b6fd6" />
                {[110, 190, 270].map(x => <rect key={x} x={x} y="38" width="3" height="120" fill="#c9d3ea" />)}
                {[[40, 70], [124, 86], [204, 64], [284, 92]].map(([x, y]) => (
                    <g key={x} opacity="0.55">
                        <rect x={x} y={y} width="56" height="5" fill="#9fb0d6" />
                        <rect x={x} y={y + 26} width="56" height="5" fill="#9fb0d6" />
                        <rect x={x + 6} y={y - 12} width="10" height="12" fill="#f08a8a" />
                        <rect x={x + 22} y={y - 10} width="12" height="10" fill="#8ad0f0" />
                    </g>
                ))}
                <rect x="0" y="158" width="360" height="42" fill="#1b1c24" />
                <ellipse cx="180" cy="168" rx="190" ry="26" fill="#e6f0ff" opacity="0.14" />
                <path className="chat-scene-steam" d="M138 112 C132 100 144 94 138 82" stroke="#fff" strokeOpacity="0.35" strokeWidth="4" fill="none" strokeLinecap="round" />
                <Silhouette x={96} scale={0.86} />
                {vignette}
            </svg>
        );
    }
    if (sceneId === "lasttrain") {
        return (
            <svg className="chat-scene-art" viewBox="0 0 360 200" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
                <rect width="360" height="200" fill="#14151c" />
                <rect x="40" y="26" width="74" height="8" rx="4" fill="#f4f6ff" />
                <rect x="190" y="26" width="74" height="8" rx="4" fill="#f4f6ff" />
                <ellipse cx="77" cy="34" rx="70" ry="22" fill="#f4f6ff" opacity="0.08" />
                <ellipse cx="227" cy="34" rx="70" ry="22" fill="#f4f6ff" opacity="0.08" />
                <rect x="236" y="62" width="104" height="26" rx="3" fill="#0b0b0f" stroke="#2c2c36" />
                <text x="288" y="80" fill="#ff9a3c" fontSize="13" textAnchor="middle" fontFamily="monospace">終電 {clock || "0:12"}</text>
                <rect x="0" y="98" width="360" height="48" fill="#0b0c11" />
                <rect x="0" y="120" width="360" height="3" fill="#2b2d38" />
                <rect x="0" y="135" width="360" height="3" fill="#2b2d38" />
                <rect x="0" y="146" width="360" height="6" fill="#f2c21b" />
                <rect x="0" y="152" width="360" height="48" fill="#2a2c37" />
                <Silhouette x={140} scale={0.9} />
                {vignette}
            </svg>
        );
    }
    return (
        <svg className="chat-scene-art" viewBox="0 0 360 200" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
            <defs>
                <pattern id={`tile-${uid}`} width="22" height="22" patternUnits="userSpaceOnUse">
                    <path d="M22 0H0V22" fill="none" stroke="#ffffff" strokeOpacity="0.06" />
                </pattern>
                <linearGradient id={`vend-${uid}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor="#d9efff" />
                    <stop offset="1" stopColor="#7cc0f2" />
                </linearGradient>
                <linearGradient id={`pole-${uid}`} x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0" stopColor="#6c6c74" />
                    <stop offset="0.5" stopColor="#b9b9c2" />
                    <stop offset="1" stopColor="#5c5c64" />
                </linearGradient>
            </defs>
            <rect width="360" height="200" fill="#1a181f" />
            <rect width="360" height="200" fill={`url(#tile-${uid})`} />
            <ellipse cx="330" cy="120" rx="90" ry="96" fill="#8cc8ff" opacity="0.12" />
            <rect x="300" y="34" width="70" height="170" fill={`url(#vend-${uid})`} />
            <rect x="307" y="42" width="9" height="58" fill="#d76a7a" />
            <rect x="321" y="42" width="9" height="58" fill="#5fbf8f" />
            <rect x="335" y="42" width="9" height="58" fill="#d76a7a" />
            <rect x="349" y="42" width="9" height="58" fill="#5fbf8f" />
            <rect x="196" y="118" width="14" height="82" fill={`url(#pole-${uid})`} />
            <rect x="186" y="112" width="34" height="8" rx="3" fill="#9a9aa3" />
            <g className="chat-scene-smoke">
                <path d="M152 92 C142 76 160 66 150 50 C142 38 156 28 150 14" stroke="#fff" strokeOpacity="0.16" strokeWidth="7" fill="none" strokeLinecap="round" />
                <path d="M164 98 C158 86 170 80 166 68" stroke="#fff" strokeOpacity="0.12" strokeWidth="5" fill="none" strokeLinecap="round" />
            </g>
            <Silhouette x={124} />
            {vignette}
        </svg>
    );
}

// ── 选场景 ───────────────────────────────────────────

export function ChatScenePicker({
    characterId,
    characterName,
    timeZone,
    onStart,
    onClose,
}: {
    characterId: string;
    characterName: string;
    timeZone?: string | null;
    onStart: (options: { sceneId: ChatSceneId; pace: ChatScenePace; leaveNote: boolean }) => void;
    onClose: () => void;
}) {
    const initial = useMemo(() => loadChatSceneSettings(), []);
    const recommended: ChatSceneId = useMemo(() => (isLikelySmoker(characterId) ? "smoking" : "veranda"), [characterId]);
    const [sceneId, setSceneId] = useState<ChatSceneId>(initial.lastSceneId ?? recommended);
    const [pace, setPace] = useState<ChatScenePace>(initial.pace);
    const [nightOnly, setNightOnly] = useState(initial.nightOnly);
    const [leaveNote, setLeaveNote] = useState(initial.leaveNote);
    const status = getSceneOpenStatus(timeZone, nightOnly);
    const lastNote = useMemo(() => loadChatSceneNotes(characterId)[0], [characterId]);

    return (
        <div className="chat-scene-mask" onClick={onClose} data-ui="modal">
            <div className="chat-scene-sheet" onClick={event => event.stopPropagation()}>
                <div className="chat-scene-grab" />
                <div className="chat-scene-sheet-head">
                    <h3>场景模式</h3>
                    <span>和{characterName}换个地方说话</span>
                </div>
                <div className="chat-scene-grid">
                    {CHAT_SCENE_ORDER.map(id => {
                        const def = CHAT_SCENES[id];
                        return (
                            <button key={id} type="button" className={`chat-scene-card${id === sceneId ? " on" : ""}`} onClick={() => setSceneId(id)}>
                                <span className="chat-scene-card-art"><ChatSceneArt sceneId={id} /></span>
                                <span className="chat-scene-card-text">
                                    <b>{def.name}{id === recommended && <em>TA常去</em>}</b>
                                    <small>{def.subtitle}</small>
                                </span>
                            </button>
                        );
                    })}
                </div>
                <div className="chat-scene-settings">
                    <label>
                        <span>说话节奏</span>
                        <select value={pace} onChange={event => setPace(event.target.value as ChatScenePace)}>
                            {(Object.keys(CHAT_SCENE_PACE_LABELS) as ChatScenePace[]).map(key => (
                                <option key={key} value={key}>{CHAT_SCENE_PACE_LABELS[key]}</option>
                            ))}
                        </select>
                    </label>
                    <label>
                        <span>只在深夜开放（22:00–5:00）</span>
                        <input type="checkbox" checked={nightOnly} onChange={event => setNightOnly(event.target.checked)} />
                    </label>
                    <label>
                        <span>结束时留下「今夜のひとこと」</span>
                        <input type="checkbox" checked={leaveNote} onChange={event => setLeaveNote(event.target.checked)} />
                    </label>
                </div>
                {!status.open && <p className="chat-scene-closed">{characterName}那边现在 {status.localClock}，22:00 以后才开。</p>}
                {lastNote && <p className="chat-scene-last">上次的今夜のひとこと：「{lastNote.line}」</p>}
                <button
                    type="button"
                    className="chat-scene-go"
                    disabled={!status.open}
                    onClick={() => {
                        saveChatSceneSettings({ pace, nightOnly, leaveNote, lastSceneId: sceneId });
                        onStart({ sceneId, pace, leaveNote });
                    }}
                >
                    走吧
                </button>
            </div>
        </div>
    );
}

// ── 场景进行中：顶部插画 + 倒计时 ─────────────────────────

function Ring({ progress }: { progress: number }) {
    const r = 9;
    const c = 2 * Math.PI * r;
    return (
        <svg className="chat-scene-ring" width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
            <circle cx="11" cy="11" r={r} fill="none" stroke="#ffffff" strokeOpacity="0.18" strokeWidth="3" />
            <circle
                cx="11"
                cy="11"
                r={r}
                fill="none"
                stroke="#ff8a3d"
                strokeWidth="3"
                strokeLinecap="round"
                strokeDasharray={`${c * (1 - progress)} ${c}`}
                transform="rotate(-90 11 11)"
            />
        </svg>
    );
}

export function ChatSceneBanner({
    scene,
    timeZone,
    onLeave,
    onTimeUp,
}: {
    scene: ActiveChatScene;
    timeZone?: string | null;
    onLeave: () => void;
    onTimeUp: () => void;
}) {
    const [now, setNow] = useState(() => Date.now());
    const firedRef = useRef(false);
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, []);
    const def = CHAT_SCENES[scene.sceneId];
    const start = new Date(scene.startedAt).getTime();
    const end = new Date(scene.endsAt).getTime();
    const remain = Math.max(0, end - now);
    useEffect(() => {
        if (remain > 0 || firedRef.current) return;
        firedRef.current = true;
        onTimeUp();
    }, [remain, onTimeUp]);
    const seconds = Math.ceil(remain / 1000);
    const local = sceneLocalDate(timeZone, new Date(now));
    const trainClock = formatClock(sceneLocalDate(timeZone, new Date(end))).replace(/^0/, "");
    return (
        <div className="chat-scene-banner chat-room-main-pane" data-scene={scene.sceneId}>
            <ChatSceneArt sceneId={scene.sceneId} clock={trainClock} />
            <div className="chat-scene-chips">
                <span className="chat-scene-chip">{def.icon} {def.name} · {formatClock(local)}</span>
                <span className="chat-scene-chip">
                    <Ring progress={Math.min(1, Math.max(0, 1 - remain / Math.max(1, end - start)))} />
                    {def.timerLabel} {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
                </span>
            </div>
            <button type="button" className="chat-scene-leave" onClick={onLeave}>回去</button>
        </div>
    );
}

// ── 结束：今夜のひとこと ─────────────────────────────────

export function ChatSceneEndingView({
    ending,
    timeZone,
    onRetry,
    onKeep,
    onOpenKeepsake,
    onClose,
}: {
    ending: ChatSceneEnding;
    timeZone?: string | null;
    onRetry: () => void;
    onKeep: () => void;
    onOpenKeepsake: () => void;
    onClose: () => void;
}) {
    const def = CHAT_SCENES[ending.sceneId];
    const at = sceneLocalDate(timeZone, new Date(ending.at || ending.endedAt));
    const stamp = `${at.getMonth() + 1}/${String(at.getDate()).padStart(2, "0")} ${formatClock(at)}`;
    return (
        <div className="chat-scene-ending" data-scene={ending.sceneId} role="dialog" aria-label="今夜のひとこと">
            <p className="chat-scene-ending-title">— {def.endTitle} —</p>
            <div className="chat-scene-note">
                <span className="chat-scene-note-tape" />
                <small>今夜のひとこと</small>
                {ending.status === "loading" && (
                    <p className="chat-scene-note-line loading"><Loader2 size={16} className="chat-scene-spin" />{ending.characterName}在想最后说什么……</p>
                )}
                {ending.status === "error" && <p className="chat-scene-note-error">{ending.error}</p>}
                {ending.status === "done" && <p className="chat-scene-note-line">{ending.line}</p>}
                <div className="chat-scene-note-sign">{ending.characterName}　{stamp}</div>
            </div>
            {ending.status === "done" && Boolean(ending.topics?.length) && (
                <div className="chat-scene-topics">
                    <h5>今晚聊到</h5>
                    <div>{ending.topics?.map(topic => <span key={topic}>{topic}</span>)}</div>
                </div>
            )}
            <div className="chat-scene-ending-actions">
                {ending.status === "error" && <button type="button" className="primary" onClick={onRetry}>再试一次</button>}
                {ending.status === "done" && !ending.yumeItemId && (
                    <button type="button" className="primary" onClick={onKeep}>收进回忆仓库</button>
                )}
                {ending.status === "done" && ending.yumeItemId && (
                    <button type="button" className="kept" onClick={onOpenKeepsake}>已收进夢の跡：{ending.keepsake?.name ?? "这一晚"} ›</button>
                )}
                <button type="button" onClick={onClose}>回到 LINE</button>
            </div>
            {ending.status === "done" && <p className="chat-scene-ending-hint">这句话已经写进{ending.characterName}的记忆</p>}
            <span className="chat-scene-ember" aria-hidden="true" />
        </div>
    );
}
