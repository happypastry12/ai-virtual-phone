"use client";

import { Loader2, X } from "lucide-react";
import { useState } from "react";
import { enableWorldlineDelivery, listWorldlineParcels, sendWorldlineParcel } from "@/lib/worldline/worldline-engine";
import { loadParcelReceipt, type WorldlineRecord } from "@/lib/worldline/worldline-storage";
import { pixelEmoji } from "@/lib/yume/pixel-emoji";

const QUICK_EMOJIS = ["🍙", "🍗", "🍰", "☕", "🍫", "💌", "📷", "🎁", "🌸", "🧣"];

function shortTime(iso: string): string {
    const date = new Date(iso);
    return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** 世界线私聊里的「越境便」面板：还没开通时开通，开通后寄东西 */
export function WorldlineParcelSheet({ record, characterName, onClose }: { record: WorldlineRecord; characterName: string; onClose: () => void }) {
    const [emoji, setEmoji] = useState(QUICK_EMOJIS[0]);
    const [item, setItem] = useState("");
    const [note, setNote] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const enabled = Boolean(record.deliveryAt);
    const recent = enabled ? listWorldlineParcels(record.id).slice(0, 3) : [];

    const enable = () => {
        if (busy) return;
        setBusy(true);
        try {
            enableWorldlineDelivery(record.id);
            onClose(); // 回到聊天里看开通提示和 TA 的反应
        } finally {
            setBusy(false);
        }
    };
    const send = () => {
        if (busy) return;
        setError("");
        if (!item.trim()) {
            setError("写一下要寄什么。");
            return;
        }
        setBusy(true);
        try {
            sendWorldlineParcel(record.id, { emoji, item, note });
            onClose();
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="wl-sheet-mask" onClick={onClose} role="presentation">
            <div className="wl-sheet" role="dialog" aria-label="越境便" onClick={event => event.stopPropagation()}>
                <div className="wl-sheet-head">
                    <div>
                        <b>{enabled ? "越境便" : "越境便を作る"}</b>
                        <small>本线 ⇄ 世界線 {record.label}</small>
                    </div>
                    <button type="button" className="wl-icon-btn" onClick={onClose} aria-label="关闭"><X size={20} /></button>
                </div>
                {!enabled ? (
                    <div className="wl-sheet-build">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img className="wl-sheet-box" src={pixelEmoji("📦", 16)} alt="" />
                        <p>
                            做好以后，你和世界線 {record.label} 的{characterName}就能互相寄小东西了：TA 做的饭、写的信、拍的照片……
                            人和活物寄不了。收到的东西会放进 TA 的「夢の跡」。
                        </p>
                        <p className="wl-sheet-note">开通后 TA 会马上知道（会调用一次模型）。</p>
                        <button type="button" className="wl-primary" onClick={enable} disabled={busy}>
                            {busy ? <Loader2 size={18} className="wl-spin" /> : null}開通する
                        </button>
                    </div>
                ) : (
                    <div className="wl-sheet-send">
                        <div className="wl-sheet-emojis" role="radiogroup" aria-label="图标">
                            {QUICK_EMOJIS.map(value => (
                                <button
                                    key={value}
                                    type="button"
                                    role="radio"
                                    aria-checked={emoji === value}
                                    className={emoji === value ? "is-on" : ""}
                                    onClick={() => setEmoji(value)}
                                >
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img src={pixelEmoji(value, 16)} alt={value} />
                                </button>
                            ))}
                        </div>
                        <input className="wl-sheet-input" value={item} maxLength={24} onChange={event => setItem(event.target.value)} placeholder="要寄的东西：夜宵的饭团" aria-label="要寄的东西" />
                        <input className="wl-sheet-input" value={note} maxLength={40} onChange={event => setNote(event.target.value)} placeholder="一句留言（可以不写）" aria-label="留言" />
                        {error && <p className="wl-error">{error}</p>}
                        <button type="button" className="wl-primary" onClick={send} disabled={busy || !item.trim()}>送る</button>
                        <p className="wl-sheet-note">寄到以后 TA 会接着说点什么（会调用一次模型）。</p>
                        {recent.length > 0 && (
                            <ul className="wl-sheet-log">
                                {recent.map(message => {
                                    const incoming = message.role === "assistant";
                                    const received = incoming ? Boolean(loadParcelReceipt(message.id)) : true;
                                    return (
                                        <li key={message.id}>
                                            <span className="wl-sheet-dir">{incoming ? "↙" : "↗"}</span>
                                            <span className="wl-sheet-item">{message.mediaData?.fanLaunch?.emoji} {message.mediaData?.fanTitle}</span>
                                            <span className="wl-sheet-when">{incoming ? (received ? "已收下" : "未收下") : "已寄出"} · {shortTime(message.createdAt)}</span>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
