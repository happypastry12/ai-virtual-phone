/**
 * 衣装柜的图片：用户上传的立绘存进媒体库（media-store://），显示时取成 object URL；
 * 衣装卡用 canvas 画成 PNG。只在浏览器里用。
 */
import { isMediaStoreRef, loadMediaObjectUrl, storeMediaBlob } from "../media-cache-storage";

const MAX_SIDE = 1400;
const urlCache = new Map<string, Promise<string | null>>();

function loadImage(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const image = new Image();
        if (!src.startsWith("data:") && !src.startsWith("blob:")) image.crossOrigin = "anonymous";
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("图片读不出来"));
        image.src = src;
    });
}

/** 上传的立绘：太大就缩到长边 1400（透明 PNG 保持透明），存进媒体库，返回引用。 */
export async function storeOutfitImage(file: File): Promise<string> {
    if (!file.type.startsWith("image/")) throw new Error("请选一张图片。");
    const objectUrl = URL.createObjectURL(file);
    try {
        const image = await loadImage(objectUrl);
        const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
        const width = Math.max(1, Math.round(image.naturalWidth * scale));
        const height = Math.max(1, Math.round(image.naturalHeight * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("canvas unavailable");
        ctx.drawImage(image, 0, 0, width, height);
        const jpeg = file.type === "image/jpeg";
        const mime = jpeg ? "image/jpeg" : "image/png";
        const encoded = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mime, jpeg ? 0.9 : undefined));
        const blob = encoded && (scale < 1 || encoded.size < file.size) ? encoded : file;
        return await storeMediaBlob(blob, blob.type || mime, "image");
    } finally {
        URL.revokeObjectURL(objectUrl);
    }
}

/** 引用 → 能直接放进 <img> 的地址（媒体库里的会缓存成 object URL） */
export function resolveOutfitImage(ref?: string | null): Promise<string | null> {
    if (!ref) return Promise.resolve(null);
    if (!isMediaStoreRef(ref)) return Promise.resolve(ref);
    let pending = urlCache.get(ref);
    if (!pending) {
        pending = loadMediaObjectUrl(ref).catch(() => null);
        urlCache.set(ref, pending);
    }
    return pending;
}

// ── 衣装卡 ─────────────────────────────────────────

export type OutfitCardInput = {
    imageUrl: string | null;
    framing: string;
    pose: string;
    outfitName: string;
    partsText: string;
    line: string;
    characterName: string;
    dateLabel: string;
};

/** 构图：从立绘里取哪一块（按站立全身像估的比例） */
export function framingSourceRect(width: number, height: number, framing: string, frameAspect: number): { sx: number; sy: number; sw: number; sh: number } {
    const portion = framing === "face" ? 0.24 : framing === "bust" ? 0.48 : 1;
    if (portion >= 1) return { sx: 0, sy: 0, sw: width, sh: height };
    let sh = height * portion;
    let sw = sh * frameAspect;
    if (sw > width) {
        sw = width;
        sh = sw / frameAspect;
    }
    return { sx: (width - sw) / 2, sy: Math.max(0, height * 0.01), sw, sh };
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
    const lines: string[] = [];
    for (const paragraph of text.split(/\n/)) {
        let current = "";
        for (const char of Array.from(paragraph)) {
            if (ctx.measureText(current + char).width > maxWidth && current) {
                lines.push(current);
                current = char;
            } else {
                current += char;
            }
        }
        lines.push(current);
    }
    if (lines.length > maxLines) {
        const kept = lines.slice(0, maxLines);
        kept[maxLines - 1] = `${kept[maxLines - 1].slice(0, -1)}…`;
        return kept;
    }
    return lines;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}

const FONT = `"Hiragino Sans", "Noto Sans CJK JP", "Noto Sans CJK SC", "PingFang SC", "Yu Gothic", sans-serif`;

/** 画一张衣装卡（PNG data URL） */
export async function renderOutfitCard(input: OutfitCardInput): Promise<string> {
    const W = 720;
    const H = 1080;
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas unavailable");

    ctx.fillStyle = "#f7eef3";
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "#8c4664";
    ctx.font = `700 22px ${FONT}`;
    ctx.textBaseline = "middle";
    ctx.fillText("COSTUME CARD", 48, 56);
    ctx.textAlign = "right";
    ctx.fillStyle = "#a88a99";
    ctx.font = `500 20px ${FONT}`;
    ctx.fillText(input.dateLabel, W - 48, 56);
    ctx.textAlign = "left";

    // 照片：绿幕撮影会拍的那一张
    const frame = { x: 48, y: 92, w: W - 96, h: 640 };
    ctx.save();
    roundRect(ctx, frame.x, frame.y, frame.w, frame.h, 28);
    ctx.clip();
    const bg = ctx.createLinearGradient(0, frame.y, 0, frame.y + frame.h);
    bg.addColorStop(0, "#c9eccf");
    bg.addColorStop(1, "#2fbf57");
    ctx.fillStyle = bg;
    ctx.fillRect(frame.x, frame.y, frame.w, frame.h);
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    ctx.lineWidth = 1;
    for (let x = frame.x; x < frame.x + frame.w; x += 40) {
        ctx.beginPath(); ctx.moveTo(x, frame.y); ctx.lineTo(x, frame.y + frame.h); ctx.stroke();
    }
    for (let y = frame.y; y < frame.y + frame.h; y += 40) {
        ctx.beginPath(); ctx.moveTo(frame.x, y); ctx.lineTo(frame.x + frame.w, y); ctx.stroke();
    }
    if (input.imageUrl) {
        try {
            const image = await loadImage(input.imageUrl);
            const aspect = frame.w / frame.h;
            const rect = framingSourceRect(image.naturalWidth, image.naturalHeight, input.framing, aspect);
            if (input.framing === "full") {
                const scale = Math.min(frame.w / image.naturalWidth, frame.h / image.naturalHeight) * 0.96;
                const dw = image.naturalWidth * scale;
                const dh = image.naturalHeight * scale;
                if (input.pose === "back") ctx.filter = "brightness(0.35) saturate(0.5)";
                ctx.drawImage(image, frame.x + (frame.w - dw) / 2, frame.y + frame.h - dh, dw, dh);
            } else {
                if (input.pose === "back") ctx.filter = "brightness(0.35) saturate(0.5)";
                ctx.drawImage(image, rect.sx, rect.sy, rect.sw, rect.sh, frame.x, frame.y, frame.w, frame.h);
            }
            ctx.filter = "none";
        } catch {
            // 图读不出来就只留绿幕
        }
    }
    ctx.restore();

    // 名字和部件
    ctx.fillStyle = "#2b1d24";
    ctx.font = `800 52px ${FONT}`;
    ctx.fillText(input.outfitName, 48, 790);
    if (input.partsText) {
        ctx.fillStyle = "#8a7681";
        ctx.font = `500 21px ${FONT}`;
        ctx.fillText(wrap(ctx, input.partsText, W - 96, 1)[0], 48, 834);
    }

    // 台词
    const bubble = { x: 48, y: 862, w: W - 96, h: 132 };
    ctx.fillStyle = "#ffffff";
    roundRect(ctx, bubble.x, bubble.y, bubble.w, bubble.h, 24);
    ctx.fill();
    ctx.fillStyle = "#3a2a33";
    ctx.font = `600 27px ${FONT}`;
    const lines = wrap(ctx, `「${input.line || "……撮れた？"}」`, bubble.w - 48, 3);
    const lineHeight = 38;
    const top = bubble.y + bubble.h / 2 - ((lines.length - 1) * lineHeight) / 2;
    lines.forEach((line, index) => ctx.fillText(line, bubble.x + 24, top + index * lineHeight));

    ctx.textAlign = "right";
    ctx.fillStyle = "#8c4664";
    ctx.font = `700 26px ${FONT}`;
    ctx.fillText(`— ${input.characterName}`, W - 48, 1036);
    return canvas.toDataURL("image/png");
}

export function downloadDataUrl(dataUrl: string, fileName: string): void {
    const link = document.createElement("a");
    link.href = dataUrl;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
}
