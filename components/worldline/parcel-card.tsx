"use client";

import { Check, ChevronRight } from "lucide-react";
import { useEffect, useState, type MouseEvent } from "react";
import { openAppWith } from "@/lib/app-launch";
import { loadCharacters } from "@/lib/character-storage";
import { getZonedWallClockDate } from "@/lib/character-time";
import { loadChatSessions, type ChatMessage } from "@/lib/chat-storage";
import { receiveWorldlineParcel } from "@/lib/worldline/worldline-engine";
import { WORLDLINE_UPDATED_EVENT, getWorldlineOf, loadParcelReceipt } from "@/lib/worldline/worldline-storage";
import { pixelEmoji } from "@/lib/yume/pixel-emoji";

function hm(date: Date): string {
    return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** 越境便的包裹卡片：TA 寄来的可以「受け取る」（放进 TA 的夢の跡），自己寄出的显示已送达 */
export function WorldlineParcelCard({ msg }: { msg: ChatMessage }) {
    const d = msg.mediaData;
    const incoming = msg.role === "assistant";
    const session = loadChatSessions().find(item => item.id === msg.sessionId);
    const record = session ? getWorldlineOf(session.contactId) : null;
    const character = record ? loadCharacters().find(item => item.id === record.characterId) : null;
    const label = record?.label ?? "β";
    const emoji = d?.fanLaunch?.emoji || "📦";
    const [receipt, setReceipt] = useState(() => loadParcelReceipt(msg.id));

    useEffect(() => {
        const sync = () => setReceipt(loadParcelReceipt(msg.id));
        window.addEventListener(WORLDLINE_UPDATED_EVENT, sync);
        return () => window.removeEventListener(WORLDLINE_UPDATED_EVENT, sync);
    }, [msg.id]);

    // 同一个瞬间，两边的当地时间（越境便是一瞬间送到的）
    const at = new Date(msg.createdAt);
    const theirs = hm(getZonedWallClockDate(at, character?.timeZone));
    const mine = hm(at);
    const from = incoming ? `世界線 ${label}` : "本线";
    const to = incoming ? "本线" : `世界線 ${label}`;

    const receive = (event: MouseEvent) => {
        event.stopPropagation();
        const next = receiveWorldlineParcel(msg);
        if (next) setReceipt({ receivedAt: new Date().toISOString(), ...next });
    };
    const openYume = (event: MouseEvent) => {
        event.stopPropagation();
        if (!record) return;
        openAppWith("yume", { characterId: record.characterId, ...(receipt?.yumeItemId ? { itemId: receipt.yumeItemId } : {}) });
    };

    return (
        <div className="chat-contact-card wl-parcel" data-direction={incoming ? "in" : "out"} onClick={event => event.stopPropagation()}>
            <div className="wl-parcel-head">
                <span className="wl-parcel-kicker">越境便</span>
                <span className="wl-parcel-route">{from} → {to}</span>
            </div>
            <div className="wl-parcel-main">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img className="wl-parcel-icon" src={pixelEmoji(emoji, 16)} alt={emoji} draggable={false} />
                <div className="wl-parcel-text">
                    <b>{d?.fanTitle || "包裹"}</b>
                    {d?.fanBody && <span>「{d.fanBody}」</span>}
                </div>
            </div>
            <div className="wl-parcel-times">
                {incoming ? `${label} ${theirs} 発 · 本线 ${mine} 着` : `本线 ${mine} 発 · ${label} ${theirs} 着`}
            </div>
            {incoming ? (
                receipt ? (
                    <button type="button" className="wl-parcel-done" onClick={openYume}>
                        <Check size={14} />受け取り済み · 夢の跡へ<ChevronRight size={14} />
                    </button>
                ) : (
                    <button type="button" className="wl-parcel-receive" onClick={receive}>受け取る</button>
                )
            ) : (
                <div className="wl-parcel-status"><Check size={14} />世界線 {label} に届いた</div>
            )}
        </div>
    );
}
