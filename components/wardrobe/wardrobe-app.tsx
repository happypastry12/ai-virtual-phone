"use client";

import { Camera, Check, ChevronLeft, ChevronRight, ImagePlus, Loader2, MoreHorizontal, Plus, Repeat2, Sparkles, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { consumeAppLaunchParams } from "@/lib/app-launch";
import { loadCharacters } from "@/lib/character-storage";
import type { Character } from "@/lib/character-types";
import { loadChatContacts } from "@/lib/chat-storage";
import {
    SHOOT_FRAMINGS,
    SHOOT_MAX,
    SHOOT_POSES,
    generateShootScript,
    keepOutfitCard,
    sendShotToCharacter,
    suggestOutfitParts,
    wearOutfit,
    type ShootShot,
} from "@/lib/wardrobe/wardrobe-engine";
import { downloadDataUrl, renderOutfitCard, resolveOutfitImage, storeOutfitImage } from "@/lib/wardrobe/wardrobe-images";
import {
    WARDROBE_UPDATED_EVENT,
    comboKey,
    deleteOutfit,
    describeParts,
    ensureDefaultOutfit,
    findOutfit,
    isWardrobeAnnounceOn,
    loadOutfits,
    loadShootScript,
    makeWardrobeId,
    outfitImage,
    partStateLabel,
    saveOutfit,
    setWardrobeAnnounce,
    updateOutfit,
    type ShootScript,
    type WardrobeOutfit,
    type WardrobePart,
} from "@/lib/wardrobe/wardrobe-storage";
import { worldlineSuffix } from "@/lib/worldline/worldline-storage";

type Props = {
    onClose: () => void;
    onNotice?: (message: string) => void;
};

type View =
    | { type: "list" }
    | { type: "closet"; characterId: string }
    | { type: "edit"; characterId: string; outfitId: string | null }
    | { type: "shoot"; characterId: string; outfitId: string }
    | { type: "card"; characterId: string; outfitId: string };

type Busy = "wear" | "upload" | "parts" | "script" | "send" | null;

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error || "出错了");
}

function useImageUrl(ref?: string | null): string | null {
    const [state, setState] = useState<{ ref?: string | null; url: string | null }>({ url: null });
    useEffect(() => {
        let alive = true;
        void resolveOutfitImage(ref).then(url => { if (alive) setState({ ref, url }); });
        return () => { alive = false; };
    }, [ref]);
    if (state.ref === ref) return state.url;
    return ref && !ref.startsWith("media-store://") ? ref : null;
}

function Silhouette({ className }: { className?: string }) {
    return (
        <svg className={className} viewBox="0 0 120 240" aria-hidden>
            <circle cx="60" cy="38" r="21" />
            <path d="M60 64 C 35 64 26 78 23 104 L 16 156 C 15 164 26 166 28 158 L 36 112 L 38 226 C 38 234 54 234 54 226 L 58 156 L 62 156 L 66 226 C 66 234 82 234 82 226 L 84 112 L 92 158 C 94 166 105 164 104 156 L 97 104 C 94 78 85 64 60 64 Z" />
        </svg>
    );
}

function Avatar({ character }: { character: Character }) {
    if (character.avatar) {
        // eslint-disable-next-line @next/next/no-img-element
        return <img className="wd-avatar" src={character.avatar} alt="" />;
    }
    return <span className="wd-avatar">{(character.name || "?").slice(0, 1)}</span>;
}

function OutfitThumb({ outfit, active, onClick }: { outfit: WardrobeOutfit; active: boolean; onClick: () => void }) {
    const url = useImageUrl(outfit.images?.[comboKey(outfit.parts)] ?? outfit.image);
    return (
        <button type="button" className={`wd-thumb${active ? " is-active" : ""}`} onClick={onClick} aria-pressed={active}>
            <span className="wd-thumb-pic">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {url ? <img src={url} alt="" /> : <Silhouette className="wd-sil" />}
            </span>
            <b>{outfit.name}</b>
            {!outfit.seen && <em className="wd-new">NEW</em>}
            {outfit.wearing && <i className="wd-wearing-dot" aria-label="正在穿" />}
        </button>
    );
}

function PartSeg({ part, onChange, compact }: { part: WardrobePart; onChange: (on: boolean) => void; compact?: boolean }) {
    return (
        <div className={`wd-seg${compact ? " is-compact" : ""}`} role="group" aria-label={part.label}>
            <button type="button" className={part.on ? "is-on" : ""} aria-pressed={part.on} onClick={() => onChange(true)}>{partStateLabel(part, true)}</button>
            <button type="button" className={!part.on ? "is-on" : ""} aria-pressed={!part.on} onClick={() => onChange(false)}>{partStateLabel(part, false)}</button>
        </div>
    );
}

function pickFile(input: HTMLInputElement | null): void {
    if (!input) return;
    input.value = "";
    input.click();
}

export function WardrobeApp({ onClose, onNotice }: Props) {
    const [view, setView] = useState<View>({ type: "list" });
    const [launched, setLaunched] = useState(false);
    const [version, setVersion] = useState(0);
    const [selectedFor, setSelectedFor] = useState<{ characterId: string; outfitId: string } | null>(null);
    const [busy, setBusy] = useState<Busy>(null);
    const [error, setError] = useState("");
    const [menuOpen, setMenuOpen] = useState(false);
    const [announce, setAnnounce] = useState(() => isWardrobeAnnounceOn());
    const [shots, setShots] = useState<{ outfitId: string; list: ShootShot[]; selected: string | null }>({ outfitId: "", list: [], selected: null });
    const uploadRef = useRef<HTMLInputElement>(null);
    const uploadTarget = useRef<{ kind: "combo" } | { kind: "pose"; pose: string }>({ kind: "combo" });

    useEffect(() => {
        const bump = () => setVersion(value => value + 1);
        window.addEventListener(WARDROBE_UPDATED_EVENT, bump);
        return () => window.removeEventListener(WARDROBE_UPDATED_EVENT, bump);
    }, []);

    useEffect(() => {
        const apply = () => {
            const launch = consumeAppLaunchParams("wardrobe");
            if (!launch?.characterId) return;
            ensureDefaultOutfit(launch.characterId);
            if (launch.outfitId && findOutfit(launch.characterId, launch.outfitId)) {
                setSelectedFor({ characterId: launch.characterId, outfitId: launch.outfitId });
            }
            setLaunched(true);
            setView({ type: "closet", characterId: launch.characterId });
        };
        apply();
        window.addEventListener("app-launch-params", apply);
        return () => window.removeEventListener("app-launch-params", apply);
    }, []);

    void version; // 重新渲染时直接从存储里读最新的
    const characters = loadCharacters();

    const openCloset = (characterId: string) => {
        ensureDefaultOutfit(characterId);
        setError("");
        setMenuOpen(false);
        setView({ type: "closet", characterId });
    };

    // ── 角色列表 ───────────────────────────────────────
    if (view.type === "list") {
        return (
            <section className="wd-app">
                <header className="wd-head">
                    <button type="button" className="wd-icon-btn" onClick={onClose} aria-label="返回"><ChevronLeft size={24} /></button>
                    <div className="wd-head-title"><b>衣装</b><small>换装、绿幕撮影会</small></div>
                </header>
                <div className="wd-body">
                    {characters.length === 0 && <p className="wd-empty">还没有角色。</p>}
                    {characters.map(character => {
                        const outfits = loadOutfits(character.id);
                        const wearing = outfits.find(item => item.wearing);
                        const fresh = outfits.filter(item => !item.seen).length;
                        return (
                            <button key={character.id} type="button" className="wd-row" onClick={() => openCloset(character.id)}>
                                <Avatar character={character} />
                                <span className="wd-row-text">
                                    <b>{character.name}{worldlineSuffix(character.id)}</b>
                                    <small>{outfits.length ? `${outfits.length} 套${wearing ? ` · 着用中：${wearing.name}` : ""}` : "还没打开过衣装柜"}</small>
                                </span>
                                {fresh > 0 && <em className="wd-new">NEW</em>}
                                <ChevronRight size={18} />
                            </button>
                        );
                    })}
                </div>
            </section>
        );
    }

    const character = characters.find(item => item.id === view.characterId);
    if (!character) {
        return (
            <section className="wd-app">
                <header className="wd-head">
                    <button type="button" className="wd-icon-btn" onClick={() => setView({ type: "list" })} aria-label="返回"><ChevronLeft size={24} /></button>
                    <div className="wd-head-title"><b>衣装</b><small>找不到这个角色</small></div>
                </header>
            </section>
        );
    }
    const outfits = loadOutfits(character.id);
    const selectedId = selectedFor?.characterId === character.id && outfits.some(item => item.id === selectedFor.outfitId)
        ? selectedFor.outfitId
        : (outfits.find(item => item.wearing) ?? outfits[0])?.id;
    const outfit = outfits.find(item => item.id === selectedId) ?? null;

    const onUpload = async (event: ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file || !outfit) return;
        setBusy("upload");
        setError("");
        try {
            const ref = await storeOutfitImage(file);
            const target = uploadTarget.current;
            updateOutfit(character.id, outfit.id, current => {
                if (target.kind === "pose") return { ...current, poseImages: { ...(current.poseImages || {}), [target.pose]: ref } };
                if (!current.parts?.length) return { ...current, image: ref };
                return { ...current, image: current.image || ref, images: { ...(current.images || {}), [comboKey(current.parts)]: ref } };
            });
            onNotice?.(target.kind === "pose" ? "这个姿势的立绘传好了" : "立绘传好了");
        } catch (err) {
            setError(errorText(err));
        } finally {
            setBusy(null);
        }
    };
    const fileInput = <input ref={uploadRef} type="file" accept="image/*" hidden onChange={event => void onUpload(event)} />;

    // ── 编辑 / 新增衣装 ─────────────────────────────────
    if (view.type === "edit") {
        return (
            <OutfitEditor
                key={view.outfitId ?? "new"}
                character={character}
                outfit={view.outfitId ? findOutfit(character.id, view.outfitId) : null}
                onBack={() => setView({ type: "closet", characterId: character.id })}
                onSaved={saved => {
                    setSelectedFor({ characterId: character.id, outfitId: saved.id });
                    setView({ type: "closet", characterId: character.id });
                    onNotice?.(view.outfitId ? "改好了" : `衣装柜里多了「${saved.name}」`);
                }}
                onDeleted={() => {
                    setSelectedFor(null);
                    setView({ type: "closet", characterId: character.id });
                    onNotice?.("删掉了");
                }}
            />
        );
    }

    if (!outfit) {
        return (
            <section className="wd-app">
                <header className="wd-head">
                    <button type="button" className="wd-icon-btn" onClick={() => setView({ type: "list" })} aria-label="返回"><ChevronLeft size={24} /></button>
                    <div className="wd-head-title"><b>衣装</b><small>{character.name}</small></div>
                </header>
            </section>
        );
    }

    const shotState = shots.outfitId === outfit.id ? shots : { outfitId: outfit.id, list: [] as ShootShot[], selected: null };

    // ── 撮影会 ─────────────────────────────────────────
    if (view.type === "shoot") {
        return (
            <>
                {fileInput}
                <ShootView
                    key={outfit.id}
                    character={character}
                    outfit={outfit}
                    shots={shotState.list}
                    selectedShot={shotState.selected}
                    onBack={() => setView({ type: "closet", characterId: character.id })}
                    onShot={shot => setShots({ outfitId: outfit.id, list: [...shotState.list, shot].slice(-SHOOT_MAX), selected: shot.id })}
                    onSelectShot={id => setShots({ ...shotState, selected: id })}
                    onUploadPose={pose => { uploadTarget.current = { kind: "pose", pose }; pickFile(uploadRef.current); }}
                    uploading={busy === "upload"}
                    onCard={() => setView({ type: "card", characterId: character.id, outfitId: outfit.id })}
                />
            </>
        );
    }

    // ── 衣装卡 ─────────────────────────────────────────
    if (view.type === "card") {
        const shot = shotState.list.find(item => item.id === shotState.selected) ?? shotState.list[shotState.list.length - 1];
        return (
            <CardView
                character={character}
                outfit={outfit}
                shot={shot}
                onBack={() => setView({ type: "shoot", characterId: character.id, outfitId: outfit.id })}
                onNotice={onNotice}
            />
        );
    }

    // ── 衣装柜 ─────────────────────────────────────────
    const isContact = loadChatContacts().some(contact => contact.characterId === character.id);
    const image = outfitImage(outfit);
    const select = (target: WardrobeOutfit) => {
        setSelectedFor({ characterId: character.id, outfitId: target.id });
        setMenuOpen(false);
        setError("");
        if (!target.seen) updateOutfit(character.id, target.id, current => ({ ...current, seen: true }));
    };
    const setPart = (partId: string, on: boolean) => {
        updateOutfit(character.id, outfit.id, current => ({
            ...current,
            parts: (current.parts ?? []).map(part => (part.id === partId ? { ...part, on } : part)),
        }));
    };
    const wear = async () => {
        if (busy) return;
        setBusy("wear");
        setError("");
        try {
            await wearOutfit(character.id, outfit.id, { announce: announce && isContact });
            onNotice?.(outfit.isDefault ? "换回平时的衣服了" : announce && isContact ? `换上了「${outfit.name}」，${character.name}会来 LINE 给你看` : `换上了「${outfit.name}」`);
        } catch (err) {
            setError(errorText(err));
        } finally {
            setBusy(null);
        }
    };
    const askParts = async () => {
        if (busy) return;
        setBusy("parts");
        setError("");
        try {
            const parts = await suggestOutfitParts(character.id, outfit.name, outfit.description);
            updateOutfit(character.id, outfit.id, current => ({ ...current, parts }));
        } catch (err) {
            setError(errorText(err));
        } finally {
            setBusy(null);
        }
    };

    return (
        <section className="wd-app">
            {fileInput}
            <header className="wd-head">
                <button type="button" className="wd-icon-btn" onClick={() => (launched ? onClose() : setView({ type: "list" }))} aria-label="返回"><ChevronLeft size={24} /></button>
                <div className="wd-head-title"><b>衣装</b><small>{character.name}{worldlineSuffix(character.id)}</small></div>
                <div className="wd-menu-wrap">
                    <button type="button" className="wd-icon-btn" onClick={() => setMenuOpen(open => !open)} aria-label="更多"><MoreHorizontal size={22} /></button>
                    {menuOpen && (
                        <div className="wd-menu" role="menu">
                            <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setView({ type: "edit", characterId: character.id, outfitId: outfit.id }); }}>编辑「{outfit.name}」</button>
                            <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setView({ type: "edit", characterId: character.id, outfitId: null }); }}>新增衣装</button>
                            <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); uploadTarget.current = { kind: "combo" }; pickFile(uploadRef.current); }}>上传这个组合的立绘</button>
                        </div>
                    )}
                </div>
            </header>
            <div className="wd-body">
                <OutfitStage outfit={outfit} imageRef={image.ref}>
                    <span className={`wd-badge${outfit.wearing ? "" : " is-preview"}`}>{outfit.wearing ? "着用中" : "试穿"}：{outfit.name}</span>
                    {!image.ref && <p className="wd-stage-desc">{outfit.description || "还没有立绘"}</p>}
                    {image.ref && !image.exact && <p className="wd-stage-hint">这个组合还没有图，先用默认立绘</p>}
                    <button
                        type="button"
                        className="wd-upload"
                        onClick={() => { uploadTarget.current = { kind: "combo" }; pickFile(uploadRef.current); }}
                        disabled={busy === "upload"}
                    >
                        {busy === "upload" ? <Loader2 size={15} className="wd-spin" /> : <ImagePlus size={15} />}
                        {image.ref && image.exact ? "换一张立绘" : "上传立绘"}
                    </button>
                </OutfitStage>

                <div className="wd-thumbs">
                    {outfits.map(item => <OutfitThumb key={item.id} outfit={item} active={item.id === outfit.id} onClick={() => select(item)} />)}
                    <button type="button" className="wd-thumb wd-thumb-add" onClick={() => setView({ type: "edit", characterId: character.id, outfitId: null })}>
                        <span className="wd-thumb-pic"><Plus size={30} strokeWidth={1.5} /></span>
                        <b>添加</b>
                    </button>
                </div>

                <section className="wd-card wd-parts">
                    {(outfit.parts ?? []).length > 0 ? (
                        (outfit.parts ?? []).map(part => (
                            <div key={part.id} className="wd-part-row">
                                <span>{part.label}</span>
                                <PartSeg part={part} onChange={on => setPart(part.id, on)} />
                            </div>
                        ))
                    ) : (
                        <div className="wd-parts-empty">
                            <p>这套还没有能切换的部件（比如帽子 戴/摘、袖子 放下/卷起）。</p>
                            <div>
                                <button type="button" className="wd-soft" onClick={() => void askParts()} disabled={Boolean(busy)}>
                                    {busy === "parts" ? <Loader2 size={14} className="wd-spin" /> : <Sparkles size={14} />}让{character.name}拆部件
                                </button>
                                <button type="button" className="wd-soft" onClick={() => setView({ type: "edit", characterId: character.id, outfitId: outfit.id })}>手动添加</button>
                            </div>
                        </div>
                    )}
                </section>

                {!outfit.isDefault && (
                    <AutoWearCard
                        key={outfit.id}
                        outfit={outfit}
                        onChange={auto => updateOutfit(character.id, outfit.id, current => ({ ...current, auto }))}
                    />
                )}

                {error && <p className="wd-error">{error}</p>}
                <button type="button" className="wd-primary" onClick={() => void wear()} disabled={outfit.wearing || Boolean(busy)}>
                    {busy === "wear" ? <Loader2 size={18} className="wd-spin" /> : outfit.wearing ? <Check size={18} /> : null}
                    {outfit.wearing ? `正在穿「${outfit.name}」` : `换上「${outfit.name}」`}
                </button>
                {!outfit.isDefault && (
                    <label className="wd-check">
                        <input
                            type="checkbox"
                            checked={announce}
                            onChange={event => { setAnnounce(event.target.checked); setWardrobeAnnounce(event.target.checked); }}
                        />
                        <span>换上后让{character.name}发张照片来 LINE{isContact ? "" : "（还不是好友，不会发）"}</span>
                    </label>
                )}
                <button type="button" className="wd-green" onClick={() => { setMenuOpen(false); setView({ type: "shoot", characterId: character.id, outfitId: outfit.id }); }}>
                    <Camera size={18} />グリーンバック撮影会
                </button>
                <p className="wd-note">立绘由你上传：每套衣装可以拆成部件，每种组合传一张图，没图的就用文字描述。App 不生成图片。</p>
            </div>
        </section>
    );
}

function OutfitStage({ outfit, imageRef, children }: { outfit: WardrobeOutfit; imageRef?: string; children?: ReactNode }) {
    const url = useImageUrl(imageRef);
    return (
        <div className="wd-stage" data-has-image={url ? "" : undefined}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {url ? <img className="wd-stage-img" src={url} alt={outfit.name} /> : <Silhouette className="wd-sil wd-stage-sil" />}
            {children}
        </div>
    );
}

function AutoWearCard({ outfit, onChange }: { outfit: WardrobeOutfit; onChange: (auto: { enabled: boolean; keywords: string[] }) => void }) {
    const [draft, setDraft] = useState(() => (outfit.auto?.keywords ?? []).join("、"));
    const enabled = Boolean(outfit.auto?.enabled);
    const keywords = (text: string) => text.split(/[,，、\s]+/).map(item => item.trim()).filter(Boolean).slice(0, 12);
    return (
        <section className="wd-card wd-auto">
            <div className="wd-auto-head">
                <span>
                    <b>聊到这些话题时自动换上</b>
                    <small>{enabled && outfit.auto?.keywords.length ? outfit.auto.keywords.join("、") : "比如：冒险、出门、游戏"}</small>
                </span>
                <button
                    type="button"
                    className={`wd-switch${enabled ? " is-on" : ""}`}
                    role="switch"
                    aria-checked={enabled}
                    aria-label="自动换上"
                    onClick={() => onChange({ enabled: !enabled, keywords: keywords(draft) })}
                ><i /></button>
            </div>
            {enabled && (
                <input
                    className="wd-input"
                    value={draft}
                    placeholder="用顿号或逗号隔开：冒险、出门、游戏"
                    onChange={event => setDraft(event.target.value)}
                    onBlur={() => onChange({ enabled, keywords: keywords(draft) })}
                />
            )}
        </section>
    );
}

// ── 编辑 ─────────────────────────────────────────────

function OutfitEditor({ character, outfit, onBack, onSaved, onDeleted }: {
    character: Character;
    outfit: WardrobeOutfit | null;
    onBack: () => void;
    onSaved: (outfit: WardrobeOutfit) => void;
    onDeleted: () => void;
}) {
    const [name, setName] = useState(outfit?.name ?? "");
    const [description, setDescription] = useState(outfit?.description ?? "");
    const [parts, setParts] = useState<WardrobePart[]>(() => outfit?.parts ?? []);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [confirmDelete, setConfirmDelete] = useState(false);

    const updatePart = (id: string, patch: Partial<WardrobePart>) => setParts(list => list.map(part => (part.id === id ? { ...part, ...patch } : part)));
    const askParts = async () => {
        if (busy) return;
        setBusy(true);
        setError("");
        try {
            setParts(await suggestOutfitParts(character.id, name, description));
        } catch (err) {
            setError(errorText(err));
        } finally {
            setBusy(false);
        }
    };
    const save = () => {
        if (!name.trim()) {
            setError("给这套衣装起个名字吧。");
            return;
        }
        const cleanParts = parts.filter(part => part.label.trim()).map(part => ({ ...part, label: part.label.trim(), onLabel: part.onLabel?.trim(), offLabel: part.offLabel?.trim() }));
        const saved = saveOutfit(outfit
            ? { ...outfit, name: name.trim(), description: description.trim(), parts: cleanParts }
            : {
                id: makeWardrobeId("outfit"),
                characterId: character.id,
                name: name.trim(),
                description: description.trim(),
                parts: cleanParts,
                source: "手动添加",
                unlockedAt: new Date().toISOString(),
                seen: true,
            });
        onSaved(saved);
    };

    return (
        <section className="wd-app">
            <header className="wd-head">
                <button type="button" className="wd-icon-btn" onClick={onBack} aria-label="返回"><ChevronLeft size={24} /></button>
                <div className="wd-head-title"><b>{outfit ? "编辑衣装" : "新增衣装"}</b><small>{character.name}</small></div>
            </header>
            <div className="wd-body">
                <section className="wd-card wd-form">
                    <label><span>名字</span><input className="wd-input" value={name} maxLength={20} onChange={event => setName(event.target.value)} placeholder="比如：冒険家、部屋着" /></label>
                    <label><span>描述</span><textarea className="wd-input" rows={3} value={description} maxLength={200} onChange={event => setDescription(event.target.value)} placeholder="没有立绘时就靠这段文字：帽子和长外套……" /></label>
                </section>
                <section className="wd-card wd-form">
                    <div className="wd-form-head">
                        <span>部件</span>
                        <button type="button" className="wd-soft" onClick={() => void askParts()} disabled={busy}>
                            {busy ? <Loader2 size={14} className="wd-spin" /> : <Sparkles size={14} />}让{character.name}拆部件
                        </button>
                    </div>
                    {parts.length === 0 && <p className="wd-muted">比如「帽子：かぶる / とる」。每种组合可以传一张立绘。</p>}
                    {parts.map(part => (
                        <div key={part.id} className="wd-part-edit">
                            <input className="wd-input" value={part.label} maxLength={8} onChange={event => updatePart(part.id, { label: event.target.value })} placeholder="部件" aria-label="部件名" />
                            <input className="wd-input" value={part.onLabel ?? ""} maxLength={10} onChange={event => updatePart(part.id, { onLabel: event.target.value })} placeholder="かぶる" aria-label="第一种" />
                            <input className="wd-input" value={part.offLabel ?? ""} maxLength={10} onChange={event => updatePart(part.id, { offLabel: event.target.value })} placeholder="とる" aria-label="第二种" />
                            <button type="button" className="wd-icon-btn" onClick={() => setParts(list => list.filter(item => item.id !== part.id))} aria-label="删掉这个部件"><X size={16} /></button>
                        </div>
                    ))}
                    {parts.length < 4 && (
                        <button type="button" className="wd-soft wd-add-part" onClick={() => setParts(list => [...list, { id: makeWardrobeId("part"), label: "", on: true }])}>
                            <Plus size={14} />添加部件
                        </button>
                    )}
                </section>
                {error && <p className="wd-error">{error}</p>}
                <button type="button" className="wd-primary" onClick={save}>保存</button>
                {outfit && !outfit.isDefault && (confirmDelete ? (
                    <div className="wd-confirm">
                        <p>删掉「{outfit.name}」？传过的立绘也会从衣装柜里消失。</p>
                        <div>
                            <button type="button" className="wd-soft" onClick={() => setConfirmDelete(false)}>再想想</button>
                            <button type="button" className="wd-danger" onClick={() => { deleteOutfit(character.id, outfit.id); onDeleted(); }}><Trash2 size={14} />删掉</button>
                        </div>
                    </div>
                ) : (
                    <button type="button" className="wd-text-btn" onClick={() => setConfirmDelete(true)}>删掉这套衣装</button>
                ))}
            </div>
        </section>
    );
}

// ── 撮影会 ───────────────────────────────────────────

/** 同一套衣装的台词只请求一次（开发模式下 effect 会跑两遍） */
const scriptRequests = new Map<string, Promise<ShootScript>>();
function requestShootScript(characterId: string, outfitId: string): Promise<ShootScript> {
    let pending = scriptRequests.get(outfitId);
    if (!pending) {
        pending = generateShootScript(characterId, outfitId).finally(() => scriptRequests.delete(outfitId));
        scriptRequests.set(outfitId, pending);
    }
    return pending;
}

function ShootView({ character, outfit, shots, selectedShot, onBack, onShot, onSelectShot, onUploadPose, uploading, onCard }: {
    character: Character;
    outfit: WardrobeOutfit;
    shots: ShootShot[];
    selectedShot: string | null;
    onBack: () => void;
    onShot: (shot: ShootShot) => void;
    onSelectShot: (id: string) => void;
    onUploadPose: (pose: string) => void;
    uploading: boolean;
    onCard: () => void;
}) {
    const [script, setScript] = useState<ShootScript | null>(() => loadShootScript(outfit.id));
    const [loading, setLoading] = useState(false);
    const [scriptError, setScriptError] = useState("");
    const [pose, setPose] = useState<string>("cool");
    const [framing, setFraming] = useState<string>("full");
    const [line, setLine] = useState<string>(() => loadShootScript(outfit.id)?.opening ?? "");
    const [shout, setShout] = useState<{ text: string; at: number } | null>(null);
    const [flash, setFlash] = useState(0);
    const shutterIndex = useRef(0);

    useEffect(() => {
        if (script) return;
        let alive = true;
        setLoading(true);
        requestShootScript(character.id, outfit.id)
            .then(next => { if (alive) { setScript(next); setLine(next.opening); } })
            .catch(err => { if (alive) setScriptError(errorText(err)); })
            .finally(() => { if (alive) setLoading(false); });
        return () => { alive = false; };
    }, [character.id, outfit.id, script]);

    useEffect(() => {
        if (!shout) return;
        const timer = window.setTimeout(() => setShout(null), 2200);
        return () => window.clearTimeout(timer);
    }, [shout]);

    const imageRef = outfit.poseImages?.[pose] ?? outfitImage(outfit).ref;
    const hasPoseImage = Boolean(outfit.poseImages?.[pose]);
    const url = useImageUrl(imageRef);
    const parts = outfit.parts ?? [];

    const say = (next: string | undefined, userShout: string) => {
        setShout({ text: userShout, at: Date.now() });
        if (next) setLine(next);
    };
    const choosePose = (id: string, label: string) => {
        setPose(id);
        say(script?.poses[id], `${label}で！`);
    };
    const chooseFraming = (id: string, label: string) => {
        setFraming(id);
        say(script?.framing[id], `${label}いくよ`);
    };
    const choosePart = (part: WardrobePart, on: boolean) => {
        if (part.on === on) return;
        updateOutfit(character.id, outfit.id, current => ({
            ...current,
            parts: (current.parts ?? []).map(item => (item.id === part.id ? { ...item, on } : item)),
        }));
        const label = partStateLabel(part, on);
        say(script?.parts[part.id]?.[on ? 0 : 1], `${label}！${label}！`);
    };
    const shutter = () => {
        if (shots.length >= SHOOT_MAX) return;
        setFlash(value => value + 1);
        const lines = script?.shutter ?? [];
        const reaction = lines.length ? lines[shutterIndex.current % lines.length] : "";
        shutterIndex.current += 1;
        onShot({ id: makeWardrobeId("shot"), imageRef, pose, framing, partsText: describeParts(outfit), line: script?.card || reaction || line });
        if (reaction) setLine(reaction);
    };
    const retryScript = () => {
        setScriptError("");
        setScript(null);
    };

    return (
        <section className="wd-shoot">
            <header className="wd-shoot-top">
                <button type="button" className="wd-icon-btn" onClick={onBack} aria-label="返回"><ChevronLeft size={24} /></button>
                <span className="wd-shoot-badge">グリーンバック撮影会</span>
                <span className="wd-shoot-count">📸 {shots.length} / {SHOOT_MAX}</span>
            </header>
            <div className="wd-shoot-stage">
                <div className="wd-say" aria-live="polite">
                    {loading ? <><Loader2 size={14} className="wd-spin" />……</> : scriptError ? (
                        <button type="button" className="wd-say-retry" onClick={retryScript}>{scriptError} 点这里重试</button>
                    ) : (line || "……")}
                </div>
                {shout && <div key={shout.at} className="wd-shout">{shout.text}</div>}
                <div className="wd-model" data-framing={framing} data-pose={hasPoseImage ? "custom" : pose}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {url ? <img src={url} alt={outfit.name} /> : <Silhouette className="wd-sil wd-shoot-sil" />}
                </div>
                {framing === "full" && <div className="wd-platform" />}
                {!url && <p className="wd-shoot-hint">还没有立绘：回衣装柜上传，或者给这个姿势单独传一张</p>}
                <button type="button" className="wd-pose-upload" onClick={() => onUploadPose(pose)} disabled={uploading}>
                    {uploading ? <Loader2 size={13} className="wd-spin" /> : <ImagePlus size={13} />}{hasPoseImage ? "换这个姿势的图" : "传这个姿势的图"}
                </button>
                {flash > 0 && <div key={flash} className="wd-flash" />}
            </div>
            <div className="wd-shoot-panel">
                <div className="wd-shoot-row">
                    <span>姿势</span>
                    <div>{SHOOT_POSES.map(item => <button key={item.id} type="button" className={`wd-chip${pose === item.id ? " is-on" : ""}`} onClick={() => choosePose(item.id, item.label)}>{item.label}</button>)}</div>
                </div>
                {parts.length === 1 ? parts.map(part => (
                    <div key={part.id} className="wd-shoot-row">
                        <span>{part.label}</span>
                        <div>
                            <button type="button" className={`wd-chip${part.on ? " is-on" : ""}`} onClick={() => choosePart(part, true)}>{partStateLabel(part, true)}</button>
                            <button type="button" className={`wd-chip${!part.on ? " is-on" : ""}`} onClick={() => choosePart(part, false)}>{partStateLabel(part, false)}</button>
                        </div>
                    </div>
                )) : parts.length > 1 && (
                    // 部件多的时候挤成一行：点一下就换到另一边
                    <div className="wd-shoot-row">
                        <span>部件</span>
                        <div>
                            {parts.map(part => (
                                <button
                                    key={part.id}
                                    type="button"
                                    className={`wd-chip wd-flip${part.on ? "" : " is-flipped"}`}
                                    onClick={() => choosePart(part, !part.on)}
                                    title={`${partStateLabel(part, true)} ⇄ ${partStateLabel(part, false)}`}
                                >
                                    <small>{part.label}</small>{partStateLabel(part)}<Repeat2 size={12} />
                                </button>
                            ))}
                        </div>
                    </div>
                )}
                <div className="wd-shoot-row">
                    <span>构图</span>
                    <div>{SHOOT_FRAMINGS.map(item => <button key={item.id} type="button" className={`wd-chip${framing === item.id ? " is-on" : ""}`} onClick={() => chooseFraming(item.id, item.label)}>{item.label}</button>)}</div>
                </div>
                <div className="wd-shoot-actions">
                    <div className="wd-shots">
                        {shots.map(shot => <ShotThumb key={shot.id} shot={shot} active={shot.id === (selectedShot ?? shots[shots.length - 1]?.id)} onClick={() => onSelectShot(shot.id)} />)}
                    </div>
                    <button type="button" className="wd-shutter" onClick={shutter} disabled={shots.length >= SHOOT_MAX} aria-label="拍照"><i /></button>
                    <button type="button" className="wd-card-btn" onClick={onCard} disabled={shots.length === 0}>生成衣装卡</button>
                </div>
            </div>
        </section>
    );
}

function ShotThumb({ shot, active, onClick }: { shot: ShootShot; active: boolean; onClick: () => void }) {
    const url = useImageUrl(shot.imageRef);
    return (
        <button type="button" className={`wd-shot${active ? " is-active" : ""}`} onClick={onClick} aria-label="选这张做衣装卡">
            <span className="wd-model is-mini" data-framing={shot.framing} data-pose={shot.pose}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {url ? <img src={url} alt="" /> : <Silhouette className="wd-sil" />}
            </span>
        </button>
    );
}

// ── 衣装卡 ───────────────────────────────────────────

function CardView({ character, outfit, shot, onBack, onNotice }: {
    character: Character;
    outfit: WardrobeOutfit;
    shot?: ShootShot;
    onBack: () => void;
    onNotice?: (message: string) => void;
}) {
    const [card, setCard] = useState<string | null>(null);
    const [kept, setKept] = useState(false);
    const [sent, setSent] = useState(false);
    const [sending, setSending] = useState(false);
    const [error, setError] = useState("");
    const line = shot?.line || loadShootScript(outfit.id)?.card || "";
    const today = new Date();
    const dateLabel = `${today.getFullYear()}.${String(today.getMonth() + 1).padStart(2, "0")}.${String(today.getDate()).padStart(2, "0")}`;

    useEffect(() => {
        let alive = true;
        void (async () => {
            const imageUrl = await resolveOutfitImage(shot?.imageRef);
            const dataUrl = await renderOutfitCard({
                imageUrl,
                framing: shot?.framing ?? "full",
                pose: shot?.pose ?? "cool",
                outfitName: outfit.name,
                partsText: shot?.partsText ?? describeParts(outfit),
                line,
                characterName: character.name,
                dateLabel,
            });
            if (alive) setCard(dataUrl);
        })().catch(err => { if (alive) setError(errorText(err)); });
        return () => { alive = false; };
        // 卡片只在进来时画一次
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const send = async () => {
        if (!shot || sending) return;
        setSending(true);
        setError("");
        try {
            const ok = await sendShotToCharacter(character.id, outfit, shot, line);
            if (ok) {
                setSent(true);
                onNotice?.(`发给${character.name}了`);
            } else {
                setError(`还没加${character.name}好友，发不了。`);
            }
        } catch (err) {
            setError(errorText(err));
        } finally {
            setSending(false);
        }
    };

    return (
        <section className="wd-app wd-card-view">
            <header className="wd-head">
                <button type="button" className="wd-icon-btn" onClick={onBack} aria-label="返回"><ChevronLeft size={24} /></button>
                <div className="wd-head-title"><b>衣装卡</b><small>{outfit.name}</small></div>
            </header>
            <div className="wd-body">
                <div className="wd-card-preview">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {card ? <img src={card} alt={`衣装卡「${outfit.name}」`} /> : <Loader2 size={28} className="wd-spin" />}
                </div>
                {error && <p className="wd-error">{error}</p>}
                <button type="button" className="wd-primary" disabled={!card} onClick={() => card && downloadDataUrl(card, `${character.name}-${outfit.name}.png`)}>保存图片</button>
                <div className="wd-card-actions">
                    <button
                        type="button"
                        className="wd-soft"
                        disabled={!shot || kept}
                        onClick={() => { if (shot && keepOutfitCard(character.id, outfit, shot, line)) { setKept(true); onNotice?.("收进夢の跡了"); } else { setKept(true); } }}
                    >
                        {kept ? <Check size={14} /> : null}{kept ? "已收进夢の跡" : "收进夢の跡"}
                    </button>
                    <button type="button" className="wd-soft" disabled={!shot || sent || sending} onClick={() => void send()}>
                        {sending ? <Loader2 size={14} className="wd-spin" /> : sent ? <Check size={14} /> : null}{sent ? "已发给 TA" : `发给${character.name}`}
                    </button>
                </div>
            </div>
        </section>
    );
}
