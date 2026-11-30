"use client";

// 「我 → 角色主动性」：角色主动拉群、新群自动开聊、私聊转发后群里接话、
// 主动性提示、稍后主动联系（内置能力）的总开关。群聊冷场续聊在各群的聊天信息里单独设置。

import { useState, type CSSProperties } from "react";
import { AlarmClock, MessagesSquare, Reply, Sparkles, Users, type LucideIcon } from "lucide-react";
import { PageShell } from "@/components/ui/page-shell";
import { Toggle } from "@/components/ui/form";
import { BINDING_ACCENTS, CONTENT_APP_ACCENTS } from "@/lib/ui-accent-colors";
import {
    loadProactivitySettings,
    saveProactivitySettings,
    type ProactivitySettings,
} from "@/lib/character-proactivity-settings";
import {
    getInternalCapability,
    loadInternalCapabilities,
    saveInternalCapabilities,
    TIMED_WAKE_CAPABILITY_ID,
} from "@/lib/internal-capability-storage";

function SettingsIcon({ icon: Icon, color }: { icon: LucideIcon; color: string }) {
    return (
        <span className="chat-info-icon" style={{ "--icon-color": color } as CSSProperties}>
            <Icon size={22} strokeWidth={1.75} />
        </span>
    );
}

function ToggleItem({
    icon,
    color,
    label,
    desc,
    checked,
    disabled,
    onChange,
}: {
    icon: LucideIcon;
    color: string;
    label: string;
    desc: string;
    checked: boolean;
    disabled?: boolean;
    onChange: (next: boolean) => void;
}) {
    return (
        <div className="menu-item" style={disabled ? { opacity: 0.55 } : undefined}>
            <SettingsIcon icon={icon} color={color} />
            <div className="menu-label-group">
                <span className="menu-label">{label}</span>
                <span className="menu-desc">{desc}</span>
            </div>
            <div className="menu-right">
                <Toggle checked={checked} disabled={disabled} onChange={onChange} />
            </div>
        </div>
    );
}

function isTimedWakeEnabled(): boolean {
    const capability = getInternalCapability(TIMED_WAKE_CAPABILITY_ID);
    return Boolean(capability?.enabled && capability.mode !== "off");
}

export function ProactivitySettingsPage({ onBack }: { onBack: () => void }) {
    const [settings, setSettings] = useState<ProactivitySettings>(() => loadProactivitySettings());
    const [timedWake, setTimedWake] = useState(() => isTimedWakeEnabled());

    const update = (patch: Partial<ProactivitySettings>) => setSettings(saveProactivitySettings(patch));

    const toggleTimedWake = (enabled: boolean) => {
        const now = Date.now();
        saveInternalCapabilities(loadInternalCapabilities().map(item => (
            item.id === TIMED_WAKE_CAPABILITY_ID
                ? { ...item, enabled, mode: enabled && item.mode === "off" ? "auto" : item.mode, updatedAt: now }
                : item
        )));
        setTimedWake(isTimedWakeEnabled());
    };

    return (
        <PageShell title="角色主动性" onBack={onBack} className="absolute inset-0 z-[100]">
            <div className="page-menu profile-settings-menu">
                <p className="menu-group-desc mx-2">拉群</p>
                <div className="menu-group">
                    <ToggleItem
                        icon={Users}
                        color={CONTENT_APP_ACCENTS.chat}
                        label="角色可以主动拉群"
                        desc="私聊里聊到需要几个人一起时，角色可以自己建群，把你和同世界的其他角色拉进来（TA 当群主）"
                        checked={settings.groupCreate}
                        onChange={groupCreate => update({ groupCreate })}
                    />
                    <ToggleItem
                        icon={MessagesSquare}
                        color={BINDING_ACCENTS.preset}
                        label="新群建好后自动开聊"
                        desc="群里其他角色马上接话（额外调用一次群聊 API）"
                        checked={settings.groupCreateAutoReply}
                        disabled={!settings.groupCreate}
                        onChange={groupCreateAutoReply => update({ groupCreateAutoReply })}
                    />
                </div>
                <p className="menu-group-desc mx-2">
                    被拉的人要先在小手机里建好角色。同一个角色 10 分钟内最多建一个群；已经有同名或同一批人的群时，会直接在那个群里说话。
                </p>

                <p className="menu-group-desc mx-2">群聊</p>
                <div className="menu-group">
                    <ToggleItem
                        icon={Reply}
                        color={BINDING_ACCENTS.voice}
                        label="私聊发到群里后其他人接话"
                        desc="角色在私聊里顺手往群里发消息后，群里其他成员接着聊（额外调用一次群聊 API）"
                        checked={settings.groupCrossPostReply}
                        onChange={groupCrossPostReply => update({ groupCrossPostReply })}
                    />
                </div>
                <p className="menu-group-desc mx-2">
                    冷场续聊在每个群的「聊天信息」里单独开启：群里安静一段时间后，群成员会自己接着聊。
                </p>

                <p className="menu-group-desc mx-2">私聊</p>
                <div className="menu-group">
                    <ToggleItem
                        icon={Sparkles}
                        color={CONTENT_APP_ACCENTS.moments}
                        label="提醒角色更主动"
                        desc="私聊提示词里加一段说明：主动开新话题、分享近况、约你一起做事、需要时拉群（不改人设）"
                        checked={settings.proactiveBoost}
                        onChange={proactiveBoost => update({ proactiveBoost })}
                    />
                    <ToggleItem
                        icon={AlarmClock}
                        color={CONTENT_APP_ACCENTS.calendar}
                        label="稍后主动联系"
                        desc="角色可以约定过一会儿再来找你（与「工具箱 → 内置能力」里的同名开关是同一个）"
                        checked={timedWake}
                        onChange={toggleTimedWake}
                    />
                </div>
                <p className="menu-group-desc mx-2">
                    追发、冷场重连和定时主动消息在「追发规则与延迟控制」「离线推送与定时消息」里设置。
                </p>
            </div>
        </PageShell>
    );
}
