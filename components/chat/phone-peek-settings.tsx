"use client";

// 私聊「聊天信息」里的手机设置：允许 TA 偷看我的手机、能看到哪些、多久能看一次、不给看的聊天。

import { useMemo, useState, type CSSProperties } from "react";
import { ChevronRight, Clock, EyeOff, Eye, LayoutList, type LucideIcon } from "lucide-react";
import { Toggle } from "@/components/ui/form";
import { BINDING_ACCENTS, CONTENT_APP_ACCENTS } from "@/lib/ui-accent-colors";
import {
    listPhonePeekSessions,
    loadPhonePeekSettings,
    PHONE_PEEK_COOLDOWN_OPTIONS,
    PHONE_PEEK_SCOPE_LABELS,
    PHONE_PEEK_SCOPE_ORDER,
    savePhonePeekSettings,
    type PhonePeekSettings,
} from "@/lib/phone-peek";

function MenuIcon({ icon: Icon, color }: { icon: LucideIcon; color: string }) {
    return (
        <span className="chat-info-icon" style={{ "--icon-color": color } as CSSProperties}>
            <Icon size={22} strokeWidth={1.75} />
        </span>
    );
}

export function PhonePeekSettingsSection({ characterId, characterName }: { characterId: string; characterName: string }) {
    const [settings, setSettings] = useState<PhonePeekSettings>(() => loadPhonePeekSettings(characterId));
    const [showHiddenPicker, setShowHiddenPicker] = useState(false);
    const sessions = useMemo(() => listPhonePeekSessions({ includeHidden: true }), []);
    const update = (patch: Partial<PhonePeekSettings>) => setSettings(savePhonePeekSettings(characterId, patch));
    const cooldownOptions = Array.from(new Set<number>([...PHONE_PEEK_COOLDOWN_OPTIONS, settings.peekCooldownHours])).sort((a, b) => a - b);
    const hiddenCount = settings.hiddenSessionIds.filter(id => sessions.some(session => session.id === id)).length;

    const toggleHidden = (id: string, hidden: boolean) => {
        const next = hidden
            ? Array.from(new Set([...settings.hiddenSessionIds, id]))
            : settings.hiddenSessionIds.filter(item => item !== id);
        update({ hiddenSessionIds: next });
    };

    return (
        <div className="menu-group">
            <div className="menu-item">
                <MenuIcon icon={Eye} color={CONTENT_APP_ACCENTS.moments} />
                <div className="menu-label-group">
                    <span className="menu-label">允许{characterName}偷看我的手机</span>
                    <span className="menu-desc">TA 想知道你在干嘛时会自己拿起你的手机看，看完会在聊天里留下痕迹，再来找你</span>
                </div>
                <div className="menu-right">
                    <Toggle checked={settings.allowPeek} onChange={allowPeek => update({ allowPeek })} />
                </div>
            </div>
            {settings.allowPeek && (
                <>
                    <div className="menu-item phone-peek-scope-item">
                        <MenuIcon icon={LayoutList} color={BINDING_ACCENTS.preset} />
                        <div className="menu-label-group">
                            <span className="menu-label">TA能看到</span>
                            <div className="phone-peek-chips">
                                {PHONE_PEEK_SCOPE_ORDER.map(key => (
                                    <button
                                        key={key}
                                        type="button"
                                        className="phone-peek-chip"
                                        data-active={settings.peekScopes[key] ? "" : undefined}
                                        onClick={() => update({ peekScopes: { ...settings.peekScopes, [key]: !settings.peekScopes[key] } })}
                                    >
                                        {settings.peekScopes[key] ? "✓ " : ""}{key === "chatLogs" ? "最近3段聊天记录" : PHONE_PEEK_SCOPE_LABELS[key]}
                                    </button>
                                ))}
                            </div>
                        </div>
                    </div>
                    <div className="menu-item">
                        <MenuIcon icon={Clock} color={CONTENT_APP_ACCENTS.calendar} />
                        <div className="menu-label-group">
                            <span className="menu-label">最多多久看一次</span>
                        </div>
                        <div className="menu-right">
                            <select
                                className="text-right border-none outline-none ts-13 text-[var(--c-text)] bg-transparent"
                                value={settings.peekCooldownHours}
                                onChange={e => update({ peekCooldownHours: Number(e.target.value) })}
                            >
                                {cooldownOptions.map(hours => (
                                    <option key={hours} value={hours}>{hours === 24 ? "一天一次" : `${hours}小时一次`}</option>
                                ))}
                            </select>
                        </div>
                    </div>
                </>
            )}
            <div className="menu-item" onClick={() => setShowHiddenPicker(value => !value)} role="button">
                <MenuIcon icon={EyeOff} color={BINDING_ACCENTS.voice} />
                <div className="menu-label-group">
                    <span className="menu-label">不给TA看的聊天</span>
                    <span className="menu-desc">偷看和「手机给TA看」都看不到，聊天列表里也不出现</span>
                </div>
                <div className="menu-right">
                    <span className="ts-13 text-[var(--c-text)] opacity-60">{hiddenCount > 0 ? `${hiddenCount}个` : "无"}</span>
                    <ChevronRight
                        size={16}
                        className="text-[var(--c-icon)] opacity-50"
                        style={{ transform: showHiddenPicker ? "rotate(90deg)" : undefined, transition: "transform 0.15s" }}
                    />
                </div>
            </div>
            {showHiddenPicker && (
                <div className="phone-peek-hidden-list">
                    {sessions.length === 0 ? (
                        <div className="ts-12 text-[var(--c-text)] opacity-60 px-4 py-3">还没有聊天</div>
                    ) : sessions.map(session => (
                        <label key={session.id} className="phone-peek-session-row">
                            <input
                                type="checkbox"
                                checked={settings.hiddenSessionIds.includes(session.id)}
                                onChange={e => toggleHidden(session.id, e.target.checked)}
                            />
                            <span className="phone-peek-session-text">
                                <span className="phone-peek-session-name">{session.label}</span>
                                {session.preview && <span className="phone-peek-session-preview">{session.preview}</span>}
                            </span>
                        </label>
                    ))}
                </div>
            )}
        </div>
    );
}
