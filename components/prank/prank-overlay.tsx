"use client";

import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { findCharacter } from "@/lib/character-task";
import { finishHomepagePrank, finishPrank } from "@/lib/prank/prank-engine";
import { PRANK_OPEN_EVENT, findPrank, type PrankScript } from "@/lib/prank/prank-storage";
import { pixelEmoji } from "@/lib/yume/pixel-emoji";

type OpenState = {
    key: number;
    characterId: string;
    prankId?: string;
    script: PrankScript;
};

type ErrorWindow = { id: number; x: number; y: number };

const CASCADE = 6;
const MAX_WINDOWS = 16;

/** 整人弹窗的宿主：任何地方派发 PRANK_OPEN_EVENT 都会弹出来（只有文字和动画，没有声音和吓人的图）。 */
export function PrankOverlay() {
    const [state, setState] = useState<OpenState | null>(null);

    useEffect(() => {
        const open = (event: Event) => {
            const detail = (event as CustomEvent<{ prankId?: string; characterId?: string; script?: PrankScript }>).detail || {};
            if (detail.prankId) {
                const record = findPrank(detail.prankId);
                if (record) setState({ key: Date.now(), characterId: record.characterId, prankId: record.id, script: record.script });
                return;
            }
            if (detail.characterId && detail.script) setState({ key: Date.now(), characterId: detail.characterId, script: detail.script });
        };
        window.addEventListener(PRANK_OPEN_EVENT, open);
        return () => window.removeEventListener(PRANK_OPEN_EVENT, open);
    }, []);

    if (!state) return null;
    const close = () => {
        if (state.prankId) finishPrank(state.prankId);
        else finishHomepagePrank(state.characterId, state.script);
        setState(null);
    };
    return <PrankScreen key={state.key} state={state} onClose={close} />;
}

function PrankScreen({ state, onClose }: { state: OpenState; onClose: () => void }) {
    const [windows, setWindows] = useState<ErrorWindow[]>([]);
    const [revealed, setRevealed] = useState(false);
    const [clicks, setClicks] = useState(0);
    const nextId = useRef(0);
    const character = findCharacter(state.characterId);

    useEffect(() => {
        const timers: number[] = [];
        for (let i = 0; i < CASCADE; i += 1) {
            timers.push(window.setTimeout(() => {
                setWindows(list => [...list, { id: nextId.current++, x: 4 + i * 4, y: 8 + i * 6 }]);
            }, 120 + i * 150));
        }
        timers.push(window.setTimeout(() => setRevealed(true), 120 + CASCADE * 150 + 350));
        return () => timers.forEach(timer => window.clearTimeout(timer));
    }, []);

    // 按 OK 关不掉：关一个冒两个（平成ブラクラ的老规矩）
    const dismiss = (id: number) => {
        setClicks(count => count + 1);
        setWindows(list => {
            const rest = list.filter(item => item.id !== id);
            const spawn = Array.from({ length: 2 }, () => ({ id: nextId.current++, x: 2 + Math.random() * 26, y: 6 + Math.random() * 40 }));
            return [...rest, ...spawn].slice(-MAX_WINDOWS);
        });
    };

    return (
        <div className="prank-overlay" role="dialog" aria-modal="true" aria-label="整人弹窗" onPointerDown={event => event.stopPropagation()}>
            <div className="prank-windows">
                {windows.map((item, index) => (
                    <div key={item.id} className="prank-win" style={{ left: `${item.x}%`, top: `${item.y}%`, zIndex: index + 1 }}>
                        <div className="prank-win-title">
                            <span>エラー</span>
                            <button type="button" aria-label="关闭" onClick={() => dismiss(item.id)}>×</button>
                        </div>
                        <div className="prank-win-body">
                            <span className="prank-win-icon" aria-hidden>✕</span>
                            <p>{state.script.trap}</p>
                        </div>
                        <div className="prank-win-actions">
                            <button type="button" onClick={() => dismiss(item.id)}>OK</button>
                        </div>
                    </div>
                ))}
            </div>
            {revealed && (
                <div className="prank-reveal">
                    <h2 className="prank-shout">{state.script.shout}</h2>
                    <div className="prank-faces" aria-hidden>
                        {["😆", "😜", "😆"].map((emoji, index) => (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img key={index} src={pixelEmoji(emoji, 16)} alt="" style={{ animationDelay: `${index * 0.18}s` }} />
                        ))}
                    </div>
                </div>
            )}
            <div className={`prank-bottom${revealed ? " is-shown" : ""}`}>
                <div className="prank-laugh">
                    {character?.avatar
                        // eslint-disable-next-line @next/next/no-img-element
                        ? <img className="prank-avatar" src={character.avatar} alt="" />
                        : <span className="prank-avatar">{(character?.name || "?").slice(0, 1)}</span>}
                    <span>{state.script.laugh}</span>
                </div>
                {clicks >= 3 && <p className="prank-tip">OK 是关不掉的。点下面的「关掉」。</p>}
                <button type="button" className="prank-close" onClick={onClose}><X size={16} />关掉</button>
            </div>
        </div>
    );
}
