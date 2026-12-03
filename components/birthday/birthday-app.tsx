"use client";

import { Check, ChevronLeft, ChevronRight, Loader2, Lock } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { consumeAppLaunchParams, openAppWith } from "@/lib/app-launch";
import {
    chooseBirthdayGate,
    daysUntilBirthday,
    detectBirthday,
    finishBirthdayEvent,
    isInvestigationDone,
    startBirthdayEvent,
} from "@/lib/birthday/birthday-engine";
import {
    BIRTHDAY_UPDATED_EVENT,
    loadActiveBirthdayEvent,
    loadBirthday,
    loadBirthdayEvents,
    loadLatestBirthdayEvent,
    saveBirthday,
    type BirthdayStepId,
} from "@/lib/birthday/birthday-storage";
import { loadCharacters } from "@/lib/character-storage";
import type { Character } from "@/lib/character-types";
import { loadHomepage } from "@/lib/homepage/homepage-storage";
import { pixelEmoji } from "@/lib/yume/pixel-emoji";
import { worldlineSuffix } from "@/lib/worldline/worldline-storage";

type View = "list" | "detail" | "gate" | "clear";

type Props = {
    onClose: () => void;
    onNotice?: (message: string) => void;
};

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error || "出错了");
}

function Avatar({ character, size = 44 }: { character?: Character | null; size?: number }) {
    if (character?.avatar) {
        // eslint-disable-next-line @next/next/no-img-element
        return <img className="bd-avatar" src={character.avatar} alt="" style={{ width: size, height: size }} />;
    }
    return <span className="bd-avatar" style={{ width: size, height: size }}>{(character?.name || "?").slice(0, 1)}</span>;
}

function countdown(deadline: string, now: number): string {
    const ms = new Date(deadline).getTime() - now;
    if (ms <= 0) return "配信中";
    const minutes = Math.floor(ms / 60_000);
    return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** 把生日卡画成 PNG 下载 */
function downloadCard(text: string, signer: string, title: string): void {
    const canvas = document.createElement("canvas");
    canvas.width = 720;
    canvas.height = 960;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#2a1f3d";
    ctx.fillRect(0, 0, 720, 960);
    ctx.fillStyle = "#fbf6ea";
    ctx.save();
    ctx.translate(360, 480);
    ctx.rotate(0.03);
    ctx.fillRect(-280, -380, 560, 760);
    ctx.restore();
    ctx.fillStyle = "#8a7a70";
    ctx.font = "24px sans-serif";
    ctx.fillText("BIRTHDAY CARD", 120, 170);
    ctx.fillStyle = "#2a2420";
    ctx.font = "36px serif";
    let y = 260;
    for (const paragraph of text.split("\n")) {
        let line = "";
        for (const ch of Array.from(paragraph)) {
            if (ctx.measureText(line + ch).width > 470) {
                ctx.fillText(line, 120, y);
                y += 58;
                line = ch;
            } else {
                line += ch;
            }
        }
        ctx.fillText(line, 120, y);
        y += 70;
    }
    ctx.fillStyle = "#7a6c63";
    ctx.font = "26px sans-serif";
    ctx.fillText(`— ${signer}`, 400, 790);
    ctx.fillText(title, 120, 840);
    const link = document.createElement("a");
    link.href = canvas.toDataURL("image/png");
    link.download = `birthday-card-${signer}.png`;
    link.click();
}

export function BirthdayApp({ onClose, onNotice }: Props) {
    const [characters, setCharacters] = useState<Character[]>([]);
    const [tick, setTick] = useState(0);
    const [view, setView] = useState<View>("list");
    const [currentId, setCurrentId] = useState<string | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState("");
    const [now, setNow] = useState(() => Date.now());
    const [lineIndex, setLineIndex] = useState(0);
    const [picked, setPicked] = useState<number | null>(null);

    const refresh = useCallback(() => {
        setCharacters(loadCharacters());
        setTick(value => value + 1);
    }, []);

    const openCharacter = useCallback((characterId: string) => {
        setCurrentId(characterId);
        setError("");
        const latest = loadLatestBirthdayEvent(characterId);
        setView(latest?.status === "cleared" && !loadActiveBirthdayEvent(characterId) && Date.now() - new Date(latest.clearedAt ?? 0).getTime() < 6 * 3_600_000 ? "clear" : "detail");
        refresh();
    }, [refresh]);

    useEffect(() => {
        refresh();
        const launch = consumeAppLaunchParams("birthday");
        if (launch?.characterId) openCharacter(launch.characterId);
        const onUpdated = () => setTick(value => value + 1);
        const onLaunch = (event: Event) => {
            if ((event as CustomEvent).detail?.appId !== "birthday") return;
            const params = consumeAppLaunchParams("birthday");
            if (params?.characterId) openCharacter(params.characterId);
        };
        const timer = window.setInterval(() => setNow(Date.now()), 30_000);
        window.addEventListener(BIRTHDAY_UPDATED_EVENT, onUpdated);
        window.addEventListener("app-launch-params", onLaunch);
        return () => {
            window.clearInterval(timer);
            window.removeEventListener(BIRTHDAY_UPDATED_EVENT, onUpdated);
            window.removeEventListener("app-launch-params", onLaunch);
        };
    }, [refresh, openCharacter]);

    const character = useMemo(() => characters.find(item => item.id === currentId) ?? null, [characters, currentId]);
    // tick 变化时重新读
    const active = useMemo(() => (currentId ? loadActiveBirthdayEvent(currentId) : null), [currentId, tick]);
    const latest = useMemo(() => (currentId ? loadLatestBirthdayEvent(currentId) : null), [currentId, tick]);
    const birthday = useMemo(() => (currentId ? loadBirthday(currentId) : null), [currentId, tick]);

    const run = async (key: string, task: () => Promise<unknown>) => {
        setBusy(key);
        setError("");
        try {
            await task();
            refresh();
        } catch (err) {
            setError(errorText(err));
        } finally {
            setBusy(null);
        }
    };

    // ── 角色列表 ─────────────────────────────────────
    if (view === "list" || !currentId || !character) {
        const rows = [...characters].sort((a, b) => (daysUntilBirthday(a.id) ?? 999) - (daysUntilBirthday(b.id) ?? 999));
        return (
            <section className="bd-app bd-light">
                <header className="bd-head">
                    <button type="button" className="bd-icon-btn" onClick={onClose} aria-label="返回桌面"><ChevronLeft size={22} /></button>
                    <span className="bd-head-title"><b>生日事件</b><small>每年角色生日自动开始的寻物小冒险</small></span>
                </header>
                <main className="bd-scroll">
                    {rows.map(item => {
                        const days = daysUntilBirthday(item.id);
                        const day = loadBirthday(item.id);
                        const running = loadActiveBirthdayEvent(item.id);
                        const cleared = loadBirthdayEvents(item.id).filter(event => event.status === "cleared").length;
                        return (
                            <button key={item.id} type="button" className="bd-row" onClick={() => openCharacter(item.id)}>
                                <Avatar character={item} />
                                <span className="bd-row-text">
                                    <b>{item.name}{worldlineSuffix(item.id)}</b>
                                    <small>{day ? `生日 ${day.month}/${day.day} · ${days === 0 ? "就是今天" : `还有 ${days} 天`}` : "还没设置生日"}{cleared ? ` · 通关 ${cleared} 次` : ""}</small>
                                </span>
                                {running && <em className="bd-live">开催中</em>}
                                <ChevronRight size={18} />
                            </button>
                        );
                    })}
                    <p className="bd-hint">设置好生日后：生日前一天会让角色写好剧情（调用一次模型），当天 9 点（角色当地时间）自动开始。</p>
                </main>
            </section>
        );
    }

    const name = character.name;

    // ── 没有进行中的事件 ───────────────────────────────
    if (!active && view !== "clear") {
        const detected = detectBirthday(character.id);
        const days = daysUntilBirthday(character.id);
        const history = loadBirthdayEvents(character.id).filter(event => event.status === "cleared").reverse();
        return (
            <section className="bd-app bd-light">
                <header className="bd-head">
                    <button type="button" className="bd-icon-btn" onClick={() => setView("list")} aria-label="返回"><ChevronLeft size={22} /></button>
                    <span className="bd-head-title"><b>{name}的生日</b><small>{birthday ? `${birthday.month}月${birthday.day}日 · ${days === 0 ? "就是今天" : `还有 ${days} 天`}` : "还没设置生日"}</small></span>
                </header>
                <main className="bd-scroll">
                    <div className="bd-card">
                        <h4>生日</h4>
                        <div className="bd-date">
                            <select value={birthday?.month ?? ""} onChange={event => {
                                const month = Number(event.target.value);
                                if (month) saveBirthday(character.id, { month, day: birthday?.day ?? 1 });
                                else saveBirthday(character.id, null);
                                refresh();
                            }}>
                                <option value="">月</option>
                                {Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{i + 1} 月</option>)}
                            </select>
                            <select value={birthday?.day ?? ""} disabled={!birthday} onChange={event => {
                                if (!birthday) return;
                                saveBirthday(character.id, { month: birthday.month, day: Number(event.target.value) });
                                refresh();
                            }}>
                                <option value="">日</option>
                                {Array.from({ length: 31 }, (_, i) => <option key={i} value={i + 1}>{i + 1} 日</option>)}
                            </select>
                            {detected && (!birthday || birthday.month !== detected.month || birthday.day !== detected.day) && (
                                <button type="button" onClick={() => { saveBirthday(character.id, detected); refresh(); }}>
                                    用资料里的 {detected.month}/{detected.day}
                                </button>
                            )}
                        </div>
                        <p>生日前一天会让{name}写好今年的剧情，当天 9 点自动开始：TA 会在 LINE 上求救，朋友会来问，主页和电脑里会出现线索。</p>
                    </div>
                    <button type="button" className="bd-start" disabled={Boolean(busy)} onClick={() => void run("start", async () => {
                        await startBirthdayEvent(character.id, { rehearsal: true });
                        setView("detail");
                        onNotice?.("生日事件开始了");
                    })}>
                        {busy === "start" ? <><Loader2 size={16} className="bd-spin" />{name}正在写剧情……</> : "不等生日，现在就开始（演练）"}
                    </button>
                    {error && <p className="bd-error">{error}</p>}
                    {history.length > 0 && (
                        <div className="bd-card">
                            <h4>通关记录</h4>
                            {history.map(event => (
                                <button key={event.id} type="button" className="bd-history" onClick={() => setView("clear")}>
                                    <b>{event.year} · {event.script.title}</b>
                                    <small>{event.card?.text.split("\n")[0]}</small>
                                </button>
                            ))}
                        </div>
                    )}
                </main>
            </section>
        );
    }

    // ── 通关 ─────────────────────────────────────────
    if (view === "clear" || !active) {
        const event = latest;
        if (!event || event.status !== "cleared") {
            return (
                <section className="bd-app"><header className="bd-head"><button type="button" className="bd-icon-btn" onClick={() => setView("detail")}><ChevronLeft size={22} /></button></header></section>
            );
        }
        const cardItemId = event.rewards?.yumeItemIds[1] ?? event.rewards?.yumeItemIds[0];
        return (
            <section className="bd-app bd-clear">
                <header className="bd-head">
                    <button type="button" className="bd-icon-btn" onClick={() => setView("detail")} aria-label="返回"><ChevronLeft size={22} /></button>
                </header>
                <main className="bd-scroll">
                    <h2 className="bd-mission">MISSION CLEAR</h2>
                    <p className="bd-mission-sub">{event.script.item.name}を とりもどした！</p>
                    <div className="bd-rewards-row">
                        <div className="bd-outfit">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={pixelEmoji(event.script.item.emoji, 16)} alt="" />
                            <b>{event.script.outfit ? `新衣装「${event.script.outfit.name}」` : event.script.item.name}</b>
                            <small>{event.script.outfit ? "立绘可以在衣装柜上传，还能拍绿幕照" : event.script.item.reveal}</small>
                        </div>
                        <div className="bd-card-paper">
                            <small>BIRTHDAY CARD</small>
                            <p>{event.card?.text}</p>
                            <em>— {name}</em>
                        </div>
                    </div>
                    <div className="bd-chips">
                        <span>🗃 回忆仓库 +「{event.script.item.name}」「誕生日カード」</span>
                        {event.script.outfit && <span>👗 衣装柜 +「{event.script.outfit.name}」</span>}
                        <span>💬 {name}今晚的 LINE 会一直围着这次冒险聊</span>
                    </div>
                    <button type="button" className="bd-gold" onClick={() => downloadCard(event.card?.text ?? "", name, `${event.year} ${event.script.title}`)}>保存生日卡</button>
                    <button type="button" className="bd-dark" onClick={() => openAppWith("yume", { characterId: character.id, ...(cardItemId ? { itemId: cardItemId } : {}) })}>去回忆仓库看看</button>
                    {event.script.outfit && (
                        <button type="button" className="bd-dark" onClick={() => openAppWith("wardrobe", { characterId: character.id, ...(event.rewards?.outfitId ? { outfitId: event.rewards.outfitId } : {}) })}>去衣装柜看看</button>
                    )}
                </main>
            </section>
        );
    }

    // ── 门后（像素 RPG） ───────────────────────────────
    const script = active.script;
    if (view === "gate") {
        const lines = script.gate.lines.length ? script.gate.lines : ["……"];
        const atChoice = lineIndex >= lines.length && picked === null;
        const chosen = picked !== null ? script.gate.choices[picked] : null;
        return (
            <section className="bd-app bd-rpg" onClick={() => { if (!atChoice && picked === null && lineIndex < lines.length) setLineIndex(index => index + 1); }}>
                <div className="bd-rpg-top"><span>{script.gate.place}</span><span>📶 電波が乱れています</span></div>
                <div className="bd-corridor">
                    <div className="bd-wall left" />
                    <div className="bd-wall right" />
                    <div className="bd-torch left" />
                    <div className="bd-torch right" />
                    <div className="bd-floor" />
                </div>
                {atChoice && (
                    <div className="bd-rpg-menu" onClick={event => event.stopPropagation()}>
                        {script.gate.choices.map((choice, index) => (
                            <button key={choice.label} type="button" onClick={() => { setPicked(index); chooseBirthdayGate(character.id, index); refresh(); }}>
                                {choice.label}
                            </button>
                        ))}
                    </div>
                )}
                <div className="bd-rpg-dialog">
                    <div>
                        <b>{chosen ? name : script.gate.speaker}</b>
                        <p>{chosen ? chosen.result : lines[Math.min(lineIndex, lines.length - 1)]}</p>
                        {chosen ? (
                            <button type="button" className="bd-rpg-next" onClick={event => { event.stopPropagation(); setView("detail"); }}>▶ もどる</button>
                        ) : !atChoice && <i className="bd-rpg-arrow">▼</i>}
                    </div>
                </div>
            </section>
        );
    }

    // ── 进行中 ───────────────────────────────────────
    const homepage = loadHomepage(character.id);
    const investigation = isInvestigationDone(active);
    const steps: { id: BirthdayStepId; title: string; tag: string; done?: string; hint: string; action?: { label: string; run: () => void }; locked?: boolean }[] = [
        {
            id: "pc", title: `查${name}的电脑`, tag: "PC拝見", done: active.steps.pc && script.pc.found,
            hint: "去查手机 → 电脑，看看桌面上可疑的文件",
            action: { label: "去看", run: () => openAppWith("checkphone", { characterId: character.id, pc: "1" }) },
        },
        {
            id: "bbs", title: `查「${homepage?.title ?? `${name}的主页`}」`, tag: "主页", done: active.steps.bbs && script.bbs.found,
            hint: homepage ? "掲示板上好像有陌生人的留言" : `${name}还没有主页：先去开一个，可疑的留言会出现在掲示板上`,
            action: { label: homepage ? "去看" : "去开主页", run: () => openAppWith("homepage", homepage ? { characterId: character.id, page: "bbs" } : { characterId: character.id }) },
        },
        {
            id: "standby", title: "去配信待機所问话", tag: "小游戏", done: active.steps.standby && script.standby.found,
            hint: "在抢频道权里赢一局，赢了就有人告诉你线索",
            action: { label: "挑战", run: () => openAppWith("standby", { characterId: character.id }) },
        },
        {
            id: "gate", title: "穿过那扇门", tag: "RPG", done: active.steps.gate && script.gate.choices[active.choice ?? 0]?.result,
            hint: investigation ? `门开了，通往「${script.gate.place}」` : "？？？", locked: !investigation,
            action: investigation ? { label: "进入", run: () => { setLineIndex(0); setPicked(null); setView("gate"); } } : undefined,
        },
        {
            id: "finale", title: `取回「${script.item.name}」`, tag: "通关", hint: active.steps.gate ? "就差最后一步" : "？？？", locked: !active.steps.gate,
            action: active.steps.gate ? { label: busy === "finish" ? "……" : "取回", run: () => void run("finish", async () => { await finishBirthdayEvent(character.id); setView("clear"); }) } : undefined,
        },
    ];
    const current = steps.find(step => !step.done && !step.locked)?.id;
    const clues = [
        { done: Boolean(active.steps.pc), emoji: "📄", label: script.pc.fileName },
        { done: Boolean(active.steps.bbs), emoji: "✉️", label: "谜之留言" },
        { done: Boolean(active.steps.standby), emoji: "🗝️", label: "门的线索" },
    ];
    return (
        <section className="bd-app bd-light">
            <header className="bd-head">
                <button type="button" className="bd-icon-btn" onClick={() => setView("list")} aria-label="返回"><ChevronLeft size={22} /></button>
                <span className="bd-head-title"><b>誕生日イベント</b></span>
                <em className="bd-countdown">{countdown(active.deadline, now)}</em>
            </header>
            <main className="bd-scroll">
                <div className="bd-banner">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={pixelEmoji(script.item.emoji, 16)} alt="" />
                    <div>
                        <small>{active.day.slice(5).replace("-", "/")} BIRTHDAY EVENT{active.rehearsal ? "（演练）" : ""}</small>
                        <b>{script.title}</b>
                        <span>{new Date(active.deadline).getTime() > now ? "配信開始までに見つけ出せ" : "配信は始まっちゃった……でも、まだ間に合う"}</span>
                    </div>
                </div>
                <ol className="bd-steps">
                    {steps.map((step, index) => (
                        <li key={step.id} className={`${step.done ? "done" : ""}${step.id === current ? " current" : ""}${step.locked ? " locked" : ""}`}>
                            <span className="bd-step-mark">{step.done ? <Check size={14} /> : step.locked ? <Lock size={12} /> : index + 1}</span>
                            <span className="bd-step-text">
                                <b>{step.title}<em>{step.tag}</em></b>
                                <small>{step.done || step.hint}</small>
                            </span>
                            {!step.done && step.action && (
                                <button type="button" disabled={Boolean(busy)} onClick={step.action.run}>{step.action.label}</button>
                            )}
                        </li>
                    ))}
                </ol>
                {error && <p className="bd-error">{error}</p>}
                <div className="bd-card">
                    <h4>手がかり</h4>
                    <div className="bd-clues">
                        {clues.map(clue => (
                            <span key={clue.label} className={clue.done ? "" : "locked"}><i>{clue.emoji}</i>{clue.done ? clue.label : "？？？"}</span>
                        ))}
                    </div>
                </div>
                {script.friends.length > 0 && (
                    <div className="bd-helpers">
                        一起帮忙：
                        {script.friends.map(friend => <Avatar key={friend.characterId} character={characters.find(item => item.id === friend.characterId)} size={26} />)}
                        <small>（没参与的角色会在 LINE 里添乱）</small>
                    </div>
                )}
            </main>
        </section>
    );
}

