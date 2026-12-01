"use client";

// 私聊「+」→「手机给TA看」：当场勾选给 TA 看哪些内容，确认后发一条手机卡片并让 TA 反应。

import { useMemo, useState } from "react";
import type { ChatMessage } from "@/lib/chat-storage";
import {
    getDefaultHandScopes,
    listPhonePeekSessions,
    PHONE_PEEK_SCOPE_LABELS,
    PHONE_PEEK_SCOPE_ORDER,
    preparePhoneHandover,
    type PhonePeekScopes,
} from "@/lib/phone-peek";

type PhonePeekModalProps = {
    characterId: string;
    characterName: string;
    currentSessionId: string;
    onSend: (content: string, mediaData: ChatMessage["mediaData"]) => void;
    onClose: () => void;
};

export function PhonePeekModal({ characterId, characterName, currentSessionId, onSend, onClose }: PhonePeekModalProps) {
    const [scopes, setScopes] = useState<PhonePeekScopes>(() => getDefaultHandScopes(characterId));
    const sessions = useMemo(
        () => listPhonePeekSessions({ excludeSessionId: currentSessionId, characterId }),
        [characterId, currentSessionId],
    );
    const [picked, setPicked] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);

    const hasContent = scopes.chatList || scopes.moments || scopes.music || scopes.calendar || (scopes.chatLogs && picked.length > 0);

    const toggleSession = (id: string, checked: boolean) => {
        setPicked(prev => (checked ? [...prev, id] : prev.filter(item => item !== id)));
    };

    const submit = async () => {
        if (!hasContent || busy) return;
        setBusy(true);
        try {
            const result = await preparePhoneHandover({
                characterId,
                scopes,
                chatSessionIds: scopes.chatLogs ? picked : [],
            });
            if (result) onSend(result.content, result.mediaData);
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="modal-overlay" onClick={onClose}>
            <div onClick={e => e.stopPropagation()} className="modal-dialog phone-peek-modal">
                <div className="ts-16 font-semibold text-center text-[var(--c-text)]">手机给{characterName}看</div>
                <div className="ts-12 text-center text-[var(--c-text)] opacity-60 leading-relaxed">
                    勾选要给TA看的内容，TA 看完会在聊天里反应。
                </div>
                <div className="phone-peek-scope-list">
                    {PHONE_PEEK_SCOPE_ORDER.map(key => (
                        <label key={key} className="phone-peek-scope-row">
                            <input
                                type="checkbox"
                                checked={scopes[key]}
                                onChange={e => setScopes(prev => ({ ...prev, [key]: e.target.checked }))}
                            />
                            <span>{key === "chatLogs" ? "聊天记录（在下面选聊天）" : PHONE_PEEK_SCOPE_LABELS[key]}</span>
                        </label>
                    ))}
                </div>
                {scopes.chatLogs && (
                    <div className="phone-peek-session-list">
                        {sessions.length === 0 ? (
                            <div className="ts-12 text-[var(--c-text)] opacity-60 px-1 py-2">没有别的聊天可以给TA看</div>
                        ) : sessions.map(session => (
                            <label key={session.id} className="phone-peek-session-row">
                                <input
                                    type="checkbox"
                                    checked={picked.includes(session.id)}
                                    onChange={e => toggleSession(session.id, e.target.checked)}
                                />
                                <span className="phone-peek-session-text">
                                    <span className="phone-peek-session-name">{session.label}</span>
                                    {session.preview && <span className="phone-peek-session-preview">{session.preview}</span>}
                                </span>
                            </label>
                        ))}
                    </div>
                )}
                <div className="ts-11 text-[var(--c-text)] opacity-50 leading-relaxed">
                    每段聊天给TA看最近 20 条。在聊天信息里设成「不给TA看」的聊天不会出现在这里，也不会出现在聊天列表里。
                </div>
                <div className="flex gap-3 w-full">
                    <button onClick={onClose} className="ui-btn ui-btn-ghost ui-btn-bordered-ghost flex-1">取消</button>
                    <button onClick={() => { void submit(); }} disabled={!hasContent || busy} className="ui-btn ui-btn-success flex-1">
                        {busy ? "准备中…" : "递给TA"}
                    </button>
                </div>
            </div>
        </div>
    );
}
