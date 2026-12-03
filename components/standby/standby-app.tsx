"use client";

import { BookOpen, ChevronLeft, ChevronRight, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { consumeAppLaunchParams } from "@/lib/app-launch";
import { notifyBirthdayProgress } from "@/lib/birthday/birthday-engine";
import { loadCharacters } from "@/lib/character-storage";
import { resolveTaskUserName } from "@/lib/character-task";
import type { Character } from "@/lib/character-types";
import {
    bragStandbyWin,
    STANDBY_CHAMPION_WINS,
    finishStandbyRound,
    planStandbyRound,
    requestStandbyInfo,
    resolveStandbyRound,
    summonStandbyVariants,
    type StandbyOutcome,
    type StandbyRankEntry,
    type StandbyRoundPlan,
} from "@/lib/standby/standby-engine";
import {
    STANDBY_SPEED_LABELS,
    STANDBY_UPDATED_EVENT,
    deleteStandbyRecord,
    formatSeconds,
    loadStandbyRecords,
    loadStandbySettings,
    saveStandbySettings,
    updateStandbyRecord,
    type StandbyInfo,
    type StandbyRecord,
    type StandbySettings,
    type StandbyVariant,
} from "@/lib/standby/standby-storage";
import { worldlineSuffix } from "@/lib/worldline/worldline-storage";

type Phase = "ready" | "waiting" | "go" | "result";

type Props = {
    onClose: () => void;
    onNotice?: (message: string) => void;
};

type UserPress = { ms: number | null; falseStart: boolean };

/** 对手按下后，再等用户多久（好把用户的时间也记下来） */
const LATE_WINDOW_MS = 1200;
/** 对手全员抢跑时，等用户多久 */
const NOBODY_TIMEOUT_MS = 4000;
const CONFETTI_COLORS = ["#ff5a5a", "#ffd34d", "#5ad1ff", "#7dff8a", "#ff8ad8", "#ffffff"];

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error || "出错了");
}

/** 头像下的短名：「1年目の佐伯」→「1年目」 */
function shortLabel(name: string): string {
    const index = name.lastIndexOf("の");
    const head = index > 0 ? name.slice(0, index) : name;
    const chars = Array.from(head);
    return chars.length > 5 ? chars.slice(0, 5).join("") : head;
}

function pick<T>(list: T[]): T | undefined {
    return list.length ? list[Math.floor(Math.random() * list.length)] : undefined;
}

function formatDay(iso: string): string {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? "" : `${date.getMonth() + 1}/${date.getDate()}`;
}

function VariantAvatar({ variant, size = 38 }: { variant?: StandbyVariant | null; size?: number }) {
    if (!variant) {
        return <span className="sb-av sb-av-user" style={{ width: size, height: size, fontSize: size * 0.42 }}>你</span>;
    }
    return (
        <span className="sb-av" style={{ width: size, height: size, fontSize: size * 0.5, background: variant.color }}>
            {variant.emoji}
        </span>
    );
}

function CharacterAvatar({ character, size = 44 }: { character: Character; size?: number }) {
    if (character.avatar) {
        // eslint-disable-next-line @next/next/no-img-element
        return <img className="sb-char-av" src={character.avatar} alt="" style={{ width: size, height: size }} />;
    }
    return (
        <span className="sb-char-av" style={{ width: size, height: size, fontSize: size * 0.45 }}>
            {(character.name || "?").slice(0, 1)}
        </span>
    );
}

function RankRow({ entry, place }: { entry: StandbyRankEntry; place: number }) {
    const time = entry.falseStart ? "フライング" : entry.ms === null ? "—" : `${formatSeconds(entry.ms)}s`;
    return (
        <div className={entry.isUser ? "me" : undefined}>
            <b>{entry.ms === null ? "-" : place}</b>
            <span className="n">{entry.isUser ? "あなた" : entry.name}</span>
            <span className="s">{time}</span>
        </div>
    );
}

export function StandbyApp({ onClose, onNotice }: Props) {
    const [characters, setCharacters] = useState<Character[]>([]);
    const [records, setRecords] = useState<StandbyRecord[]>([]);
    const [settings, setSettings] = useState<StandbySettings>(() => loadStandbySettings());
    const [currentId, setCurrentId] = useState<string | null>(null);
    const [phase, setPhase] = useState<Phase>("ready");
    const [falseStarters, setFalseStarters] = useState<string[]>([]);
    const [flash, setFlash] = useState("");
    const [liveId, setLiveId] = useState<string | null>(null);
    const [outcome, setOutcome] = useState<StandbyOutcome | null>(null);
    const [say, setSay] = useState<{ speakerId: string | null; text: string } | null>(null);
    const [info, setInfo] = useState<StandbyInfo | null>(null);
    const [rematchHint, setRematchHint] = useState("");
    const [bragged, setBragged] = useState(false);
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState("");
    const [showRules, setShowRules] = useState(false);
    const [showInfos, setShowInfos] = useState(false);
    const [roundNo, setRoundNo] = useState(0);
    const [birthdayClue, setBirthdayClue] = useState("");

    /** 按键判定用的阶段：「！」真正画出来以后才切到 go */
    const armedRef = useRef<Phase>("ready");
    const planRef = useRef<StandbyRoundPlan | null>(null);
    const goAtRef = useRef<number | null>(null);
    const timersRef = useRef<number[]>([]);
    const rafRef = useRef<number | null>(null);
    const timerElRef = useRef<HTMLSpanElement | null>(null);
    const finishRef = useRef<(press: UserPress) => void>(() => undefined);

    const refresh = useCallback(() => {
        setCharacters(loadCharacters());
        setRecords(loadStandbyRecords());
        setSettings(loadStandbySettings());
    }, []);

    const record = useMemo(() => records.find(item => item.characterId === currentId) ?? null, [records, currentId]);
    const owner = useMemo(() => characters.find(item => item.id === currentId) ?? null, [characters, currentId]);
    const userName = useMemo(() => (currentId ? resolveTaskUserName(currentId) : "あなた"), [currentId]);
    const variantById = useMemo(() => new Map((record?.variants ?? []).map(variant => [variant.id, variant])), [record]);

    const clearTimers = useCallback(() => {
        timersRef.current.forEach(id => window.clearTimeout(id));
        timersRef.current = [];
        if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
    }, []);

    const later = useCallback((fn: () => void, ms: number) => {
        timersRef.current.push(window.setTimeout(fn, ms));
    }, []);

    const resetRound = useCallback(() => {
        clearTimers();
        planRef.current = null;
        goAtRef.current = null;
        armedRef.current = "ready";
        setPhase("ready");
        setFalseStarters([]);
        setFlash("");
        setLiveId(null);
        setOutcome(null);
        setSay(null);
        setInfo(null);
        setRematchHint("");
        setBragged(false);
        setBirthdayClue("");
        setError("");
    }, [clearTimers]);

    const openGame = useCallback((characterId: string) => {
        resetRound();
        setShowRules(false);
        setCurrentId(characterId);
        refresh();
    }, [refresh, resetRound]);

    const leaveGame = useCallback(() => {
        resetRound();
        setShowRules(false);
        setCurrentId(null);
        refresh();
    }, [refresh, resetRound]);

    useEffect(() => {
        refresh();
        const launch = consumeAppLaunchParams("standby");
        if (launch?.characterId) openGame(launch.characterId);
        const onUpdated = () => setRecords(loadStandbyRecords());
        const onLaunch = (event: Event) => {
            if ((event as CustomEvent).detail?.appId !== "standby") return;
            const params = consumeAppLaunchParams("standby");
            if (params?.characterId) openGame(params.characterId);
        };
        window.addEventListener(STANDBY_UPDATED_EVENT, onUpdated);
        window.addEventListener("app-launch-params", onLaunch);
        return () => {
            window.removeEventListener(STANDBY_UPDATED_EVENT, onUpdated);
            window.removeEventListener("app-launch-params", onLaunch);
            clearTimers();
        };
    }, [refresh, openGame, clearTimers]);

    // ── 一局的流程 ─────────────────────────────────────

    finishRef.current = (press: UserPress) => {
        const plan = planRef.current;
        const current = currentId ? loadStandbyRecords().find(item => item.characterId === currentId) : null;
        if (!plan || !current || armedRef.current === "result") return;
        clearTimers();
        armedRef.current = "result";
        const result = resolveStandbyRound(current, plan, press, userName);
        const saved = finishStandbyRound(current.characterId, result);
        if (result.win && saved?.wins === STANDBY_CHAMPION_WINS) onNotice?.("解锁新衣装「待機所チャンピオン」，去衣装柜看看");
        const variants = new Map(current.variants.map(variant => [variant.id, variant]));
        if (result.win) {
            const progressed = notifyBirthdayProgress(current.characterId, "standby");
            if (progressed) setBirthdayClue(progressed.script.standby.line);
            const loser = result.runnerUpId ? variants.get(result.runnerUpId) : undefined;
            setSay({ speakerId: loser?.id ?? null, text: loser?.lose || "……約束だし、一つだけ教えるよ。" });
            const rematchVariant = saved?.rematch && !current.rematch ? variants.get(saved.rematch.variantId) : undefined;
            setRematchHint(rematchVariant ? `😤「${rematchVariant.name}」好像不服气` : "");
        } else if (result.winnerId) {
            const winner = variants.get(result.winnerId);
            setSay({ speakerId: winner?.id ?? null, text: (winner && pick(winner.win)) || "お先に〜" });
        } else {
            setSay({ speakerId: null, text: "誰も押さなかった……" });
        }
        setOutcome(result);
        setLiveId(result.winnerId);
        setRoundNo(n => n + 1);
        setPhase("result");
        setRecords(loadStandbyRecords());
    };

    const rivalPressed = useCallback((variantId: string) => {
        if (armedRef.current !== "go") return;
        setLiveId(variantId);
        later(() => finishRef.current({ ms: null, falseStart: false }), LATE_WINDOW_MS);
    }, [later]);

    // 「！」提交到 DOM 后，下一帧开始计时（这一帧就会画出来）
    useLayoutEffect(() => {
        if (phase !== "go" || armedRef.current !== "waiting") return;
        rafRef.current = requestAnimationFrame(() => {
            const plan = planRef.current;
            if (!plan || armedRef.current !== "waiting") return;
            goAtRef.current = performance.now();
            armedRef.current = "go";
            const pressed = plan.rivals.filter((rival): rival is { variantId: string; ms: number } => rival.ms !== null);
            if (pressed.length) {
                const fastest = pressed.reduce((best, rival) => (rival.ms < best.ms ? rival : best));
                later(() => rivalPressed(fastest.variantId), fastest.ms);
            } else {
                later(() => finishRef.current({ ms: null, falseStart: false }), NOBODY_TIMEOUT_MS);
            }
            const tick = () => {
                if (armedRef.current !== "go" || goAtRef.current === null) return;
                if (timerElRef.current) timerElRef.current.textContent = `${formatSeconds(performance.now() - goAtRef.current)}s`;
                rafRef.current = requestAnimationFrame(tick);
            };
            tick();
        });
    }, [phase, later, rivalPressed]);

    const startRound = useCallback(() => {
        const current = currentId ? loadStandbyRecords().find(item => item.characterId === currentId) : null;
        if (!current) return;
        if (!current.variants.some(variant => variant.enabled)) {
            setError("至少留一个对手。");
            return;
        }
        resetRound();
        const plan = planStandbyRound(current, loadStandbySettings());
        planRef.current = plan;
        armedRef.current = "waiting";
        setPhase("waiting");
        const names = new Map(current.variants.map(variant => [variant.id, variant.name]));
        for (const rival of plan.rivals) {
            if (rival.ms !== null || rival.falseStartAt === undefined) continue;
            later(() => {
                if (armedRef.current !== "waiting") return;
                setFalseStarters(list => [...list, rival.variantId]);
                setFlash(`${names.get(rival.variantId) ?? ""} がフライング！`);
                later(() => setFlash(""), 1100);
            }, rival.falseStartAt);
        }
        later(() => {
            if (armedRef.current === "waiting") setPhase("go");
        }, plan.waitMs);
    }, [currentId, later, resetRound]);

    const handlePress = (event: ReactPointerEvent<HTMLButtonElement>) => {
        if (event.button > 0) return;
        const now = performance.now();
        const stamp = event.nativeEvent.timeStamp;
        const at = stamp > 0 && stamp <= now + 5 ? stamp : now;
        switch (armedRef.current) {
            case "ready":
                startRound();
                return;
            case "waiting":
                finishRef.current({ ms: null, falseStart: true });
                return;
            case "go": {
                const goAt = goAtRef.current ?? at;
                finishRef.current({ ms: Math.max(1, Math.round(at - goAt)), falseStart: false });
                return;
            }
            default:
        }
    };

    const toggleVariant = (variantId: string) => {
        if (!record || (armedRef.current !== "ready" && armedRef.current !== "result")) return;
        const target = record.variants.find(variant => variant.id === variantId);
        if (!target) return;
        if (target.enabled && record.variants.filter(variant => variant.enabled).length <= 1) {
            setError("至少留一个对手。");
            return;
        }
        updateStandbyRecord(record.characterId, current => ({
            ...current,
            variants: current.variants.map(variant => (variant.id === variantId ? { ...variant, enabled: !variant.enabled } : variant)),
        }));
        setError("");
        setRecords(loadStandbyRecords());
    };

    // ── 召集、情報、炫耀 ─────────────────────────────────

    const handleSummon = async (characterId: string, again = false) => {
        setBusy(`summon:${characterId}`);
        setError("");
        try {
            await summonStandbyVariants(characterId);
            if (again) {
                resetRound();
                refresh();
            } else {
                openGame(characterId);
            }
            onNotice?.(again ? "换了一批对手" : "对手到齐了");
        } catch (err) {
            setError(errorText(err));
        } finally {
            setBusy(null);
        }
    };

    const handleInfo = async () => {
        if (!record || !outcome?.win || info || outcome.userMs === null) return;
        setBusy("info");
        setError("");
        try {
            const got = await requestStandbyInfo(record.characterId, {
                userMs: outcome.userMs,
                runnerUpId: outcome.runnerUpId,
                beatCount: outcome.beatIds.length,
            });
            setInfo(got);
            setSay({ speakerId: outcome.runnerUpId, text: got.line });
            setRecords(loadStandbyRecords());
        } catch (err) {
            setError(errorText(err));
        } finally {
            setBusy(null);
        }
    };

    const handleBrag = async () => {
        if (!record || !outcome?.win || outcome.userMs === null || bragged) return;
        setBusy("brag");
        setError("");
        try {
            await bragStandbyWin(record.characterId, { userMs: outcome.userMs, beatIds: outcome.beatIds });
            setBragged(true);
            onNotice?.("已经发到 LINE 了");
        } catch (err) {
            setError(errorText(err));
        } finally {
            setBusy(null);
        }
    };

    const confetti = useMemo(() => Array.from({ length: 36 }, (_, index) => ({
        key: `${roundNo}-${index}`,
        left: Math.random() * 100,
        delay: Math.random() * 0.6,
        duration: 1.8 + Math.random() * 1.4,
        rotate: Math.random() * 360,
        color: CONFETTI_COLORS[index % CONFETTI_COLORS.length],
    })), [roundNo]);

    const sortedCharacters = useMemo(() => {
        const has = new Set(records.map(item => item.characterId));
        return [...characters].sort((a, b) => Number(has.has(b.id)) - Number(has.has(a.id)));
    }, [characters, records]);

    // ── 列表 ───────────────────────────────────────────
    if (!currentId || !record) {
        return (
            <section className="sb-app sb-app-list">
                <header className="sb-list-header">
                    <button type="button" className="sb-icon-btn" onClick={onClose} aria-label="返回桌面"><ChevronLeft size={20} /></button>
                    <div>
                        <h1>配信待機所</h1>
                        <p>和各种不同的 TA 抢频道权</p>
                    </div>
                </header>
                <main className="sb-list">
                    {error && <div className="sb-error">{error}</div>}
                    {sortedCharacters.length === 0 && <div className="sb-empty">还没有角色。先去「角色」里建一个吧。</div>}
                    {sortedCharacters.map(character => {
                        const saved = records.find(item => item.characterId === character.id);
                        const summoning = busy === `summon:${character.id}`;
                        return (
                            <div key={character.id} className={`sb-list-row${character.id === currentId ? " focus" : ""}`}>
                                <CharacterAvatar character={character} />
                                <div className="sb-list-text">
                                    <b>{character.name}{worldlineSuffix(character.id)}</b>
                                    <span>{saved ? `${saved.variants.length} 个不同的 TA · ${saved.wins} 胜 ${saved.losses} 败` : "还没召集对手"}</span>
                                </div>
                                {saved ? (
                                    <button type="button" className="sb-pill" onClick={() => openGame(character.id)}>去待機<ChevronRight size={14} /></button>
                                ) : (
                                    <button type="button" className="sb-pill sb-pill-primary" disabled={Boolean(busy)} onClick={() => void handleSummon(character.id)}>
                                        {summoning ? <><Loader2 size={14} className="sb-spin" />召集中</> : "召集对手"}
                                    </button>
                                )}
                            </div>
                        );
                    })}
                    <p className="sb-hint">召集对手、赢了以后问「情報」，各用 TA 的聊天 API 调用一次模型；抢按钮本身不花 token。</p>
                </main>
            </section>
        );
    }

    // ── 游戏 ───────────────────────────────────────────
    const enabledVariants = record.variants.filter(variant => variant.enabled);
    const liveVariant = liveId && liveId !== "user" ? variantById.get(liveId) ?? null : null;
    const onAir = Boolean(liveId);
    const speaker = say?.speakerId ? variantById.get(say.speakerId) ?? null : null;
    const userIndex = outcome ? outcome.ranking.findIndex(entry => entry.isUser) : -1;
    const bigText = outcome ? (outcome.win ? "勝ち！" : outcome.userFalseStart ? "フライング…" : outcome.winnerId ? "負け…" : "流局…") : "";

    return (
        <section className="sb-app">
            <header className="sb-head">
                <button type="button" className="sb-icon-btn" onClick={leaveGame} aria-label="返回"><ChevronLeft size={22} /></button>
                <span className="sb-title">配信待機所</span>
                <button type="button" className="sb-rule-btn" onClick={() => setShowRules(true)}>ルール</button>
            </header>

            <div className={`sb-stage${phase === "go" && !onAir ? " is-go" : ""}`}>
                <div className="sb-lamp" />
                <div className="sb-mon" />
                <div className="sb-desk" />
                <span className={`sb-tag${onAir ? " live" : ""}`}>{onAir ? "LIVE" : "待機中"}</span>
                {!onAir && phase !== "go" && phase !== "result" && (
                    <div className="sb-msg">{phase === "ready" ? "準備できたら押してね" : "まもなく配信開始します"}</div>
                )}
                {flash && <div className="sb-flash-text">{flash}</div>}
                {phase === "go" && !onAir && <div className="sb-bang">！</div>}
                {phase === "go" && <span className="sb-timer" ref={timerElRef}>0.000s</span>}
                {onAir && (
                    <>
                        <div className="sb-onair"><VariantAvatar variant={liveVariant} size={60} /></div>
                        <div className="sb-capbar"><i />{liveId === "user" ? userName : liveVariant?.name} が配信中</div>
                    </>
                )}
                {phase === "result" && outcome && (
                    <div className={`sb-big ${outcome.win ? "win" : "lose"}${Array.from(bigText).length > 4 ? " long" : ""}`}>{bigText}</div>
                )}
            </div>

            <div className="sb-rivals" style={{ ["--sb-cols" as string]: String(record.variants.length + 1) }}>
                {record.variants.map(variant => {
                    const rankEntry = outcome?.ranking.find(entry => entry.key === variant.id);
                    const falseStarted = falseStarters.includes(variant.id) || Boolean(rankEntry?.falseStart);
                    return (
                        <button
                            key={variant.id}
                            type="button"
                            className={`sb-rv${variant.enabled ? "" : " off"}${liveId === variant.id ? " live" : ""}`}
                            onClick={() => toggleVariant(variant.id)}
                            title={`${variant.name}｜${variant.tag}`}
                        >
                            <VariantAvatar variant={variant} />
                            {falseStarted && variant.enabled && <em className="sb-rv-x">✕</em>}
                            <span>{shortLabel(variant.name)}</span>
                        </button>
                    );
                })}
                <div className={`sb-rv me${liveId === "user" ? " live" : ""}`}>
                    <VariantAvatar variant={null} />
                    <span>あなた</span>
                </div>
            </div>

            {phase === "result" && outcome?.win ? (
                <button type="button" className="sb-go gold" disabled={Boolean(info) || busy === "info"} onClick={() => void handleInfo()}>
                    {busy === "info" ? "聞き出し中…" : info ? "情報ゲット！" : "情報を聞く"}
                </button>
            ) : phase === "result" ? (
                <div className="sb-go dead"><span>ライブ中</span></div>
            ) : (
                <button type="button" className={`sb-go${phase === "go" ? " hot" : phase === "ready" ? " ready" : ""}`} onPointerDown={handlePress}>
                    {phase === "ready" ? "待機開始" : "ライブ開始"}
                </button>
            )}

            <div className="sb-panel">
                {phase !== "result" || !outcome ? (
                    <div className="sb-card sb-trash">
                        <h5>开局前的垃圾话</h5>
                        {enabledVariants.map(variant => (
                            <div key={variant.id}>
                                <i style={{ background: variant.color }} />
                                <em>{shortLabel(variant.name)}</em>
                                <span>{variant.trash || "……"}</span>
                            </div>
                        ))}
                        {phase === "ready" && (
                            <p className="sb-tip">点头像可以让 TA 这局不参加 · 今日 {record.dayWins} 胜 {record.dayLosses} 败</p>
                        )}
                    </div>
                ) : (
                    <>
                        <div className="sb-say">
                            <VariantAvatar variant={speaker} size={40} />
                            <div className="sb-say-who">{speaker?.name ?? owner?.name}</div>
                            <div className="sb-say-text">{busy === "info" ? "……" : say?.text}</div>
                        </div>
                        <div className="sb-card sb-rank">
                            {outcome.ranking.slice(0, 3).map((entry, index) => <RankRow key={entry.key} entry={entry} place={index + 1} />)}
                            {userIndex >= 3 && <RankRow entry={outcome.ranking[userIndex]} place={userIndex + 1} />}
                        </div>
                        <div className="sb-btns">
                            <button type="button" className="primary" onClick={startRound}>もう一回</button>
                            {outcome.win ? (
                                <button type="button" disabled={bragged || busy === "brag"} onClick={() => void handleBrag()}>
                                    {bragged ? "已发到 LINE" : busy === "brag" ? "发送中…" : "LINE で自慢する"}
                                </button>
                            ) : (
                                <button type="button" onClick={leaveGame}>やめる</button>
                            )}
                        </div>
                        <div className="sb-memo">
                            <span>🏆 今日 {record.dayWins} 胜 {record.dayLosses} 败</span>
                            {info && <span>🧠 已写进{owner?.name ?? " TA "}的记忆</span>}
                            {info && <span>🗃 已收进回忆仓库</span>}
                            {outcome.win && record.wins === 1 && <span>🎮 初勝利のコントローラー 收进了回忆仓库</span>}
                            {outcome.win && outcome.mercy && <span>🤫 其实有人偷偷放水了</span>}
                            {!outcome.win && settings.mercy && record.streak >= 5 && <span>🤫 下一局有人打算放水</span>}
                            {rematchHint && <span>{rematchHint}</span>}
                            {outcome.win && birthdayClue && <span>🎂 生日事件的线索：{birthdayClue}</span>}
                        </div>
                    </>
                )}
                {error && <div className="sb-error">{error}</div>}
            </div>

            {phase === "result" && outcome?.win && (
                <div className="sb-confetti" aria-hidden="true">
                    {confetti.map(piece => (
                        <i
                            key={piece.key}
                            style={{
                                left: `${piece.left}%`,
                                background: piece.color,
                                animationDelay: `${piece.delay}s`,
                                animationDuration: `${piece.duration}s`,
                                rotate: `${piece.rotate}deg`,
                            }}
                        />
                    ))}
                </div>
            )}

            {showRules && (
                <div className="sb-sheet-mask" onClick={() => setShowRules(false)}>
                    <div className="sb-sheet" onClick={event => event.stopPropagation()}>
                        <div className="sb-sheet-grab" />
                        <h3>ルール</h3>
                        <p className="sb-rules">
                            点「待機開始」后，「！」会在 1.5～5 秒之间随机出现。看到「！」就按「ライブ開始」，最先按下的人拿到频道开播；「！」出现前按算フライング，直接判负。
                            <br />
                            对手是各种不同的{owner?.name ?? " TA "}，速度会跟着你最近几局的手速调整。赢了的话，排第二的那个 TA 会按约定告诉你一件平时不说的事。
                        </p>
                        <label className="sb-sheet-row">
                            <span>连输 5 局后，有人偷偷放水</span>
                            <input type="checkbox" checked={settings.mercy} onChange={event => setSettings(saveStandbySettings({ mercy: event.target.checked }))} />
                        </label>
                        <label className="sb-sheet-row">
                            <span>赢了以后，输家会来 LINE 约再战</span>
                            <input type="checkbox" checked={settings.rematch} onChange={event => setSettings(saveStandbySettings({ rematch: event.target.checked }))} />
                        </label>
                        <div className="sb-variant-list">
                            {record.variants.map(variant => (
                                <div key={variant.id} className={variant.enabled ? "" : "off"}>
                                    <VariantAvatar variant={variant} size={34} />
                                    <span>
                                        <b>{variant.name}</b>
                                        <small>{variant.tag}{variant.tag ? " · " : ""}{STANDBY_SPEED_LABELS[variant.speed]}</small>
                                    </span>
                                </div>
                            ))}
                        </div>
                        <div className="sb-sheet-actions">
                            <button type="button" onClick={() => setShowInfos(value => !value)}>
                                <BookOpen size={14} />拿到的情報（{record.infos.length}）
                            </button>
                            {showInfos && (
                                <div className="sb-infos">
                                    {record.infos.length === 0 && <p>还没有。赢一局试试。</p>}
                                    {record.infos.map(item => (
                                        <div key={item.id}>
                                            <b>{item.title}</b>
                                            <span>{item.variantName}：{item.line}</span>
                                            <small>{formatDay(item.at)} · {formatSeconds(item.ms)}s</small>
                                        </div>
                                    ))}
                                </div>
                            )}
                            <button type="button" disabled={Boolean(busy)} onClick={() => void handleSummon(record.characterId, true)}>
                                {busy === `summon:${record.characterId}` ? <Loader2 size={14} className="sb-spin" /> : <RefreshCw size={14} />}换一批对手
                            </button>
                            <button
                                type="button"
                                className="danger"
                                onClick={() => {
                                    if (!window.confirm("删除对手名单和战绩？拿到的情報也会清空（已经写进记忆的不受影响）。")) return;
                                    deleteStandbyRecord(record.characterId);
                                    leaveGame();
                                }}
                            >
                                <Trash2 size={14} />删除对手名单和战绩
                            </button>
                        </div>
                        {error && <div className="sb-error">{error}</div>}
                    </div>
                </div>
            )}
        </section>
    );
}
