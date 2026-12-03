/**
 * 把 emoji 画成像素风小图：先画大，再缩到 16×16，去掉半透明、色阶取整、描一圈深色边。
 * 不用准备素材，任何 emoji 都能变成像素物品；结果按 emoji 缓存。
 */

const cache = new Map<string, string>();
const OUTLINE: [number, number, number] = [26, 20, 46];

export function pixelEmoji(emoji: string, size = 16): string {
    const key = `${emoji}|${size}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    if (typeof document === "undefined") return "";
    try {
        const big = document.createElement("canvas");
        big.width = 96;
        big.height = 96;
        const bigCtx = big.getContext("2d");
        if (!bigCtx) return "";
        bigCtx.textAlign = "center";
        bigCtx.textBaseline = "middle";
        bigCtx.font = '68px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", "Twemoji Mozilla", sans-serif';
        bigCtx.fillText(emoji, 48, 52);

        // 两步缩小，颜色更均匀
        const mid = document.createElement("canvas");
        mid.width = size * 2;
        mid.height = size * 2;
        const midCtx = mid.getContext("2d");
        const small = document.createElement("canvas");
        small.width = size;
        small.height = size;
        const ctx = small.getContext("2d");
        if (!midCtx || !ctx) return "";
        midCtx.imageSmoothingEnabled = true;
        midCtx.imageSmoothingQuality = "high";
        midCtx.drawImage(big, 0, 0, size * 2, size * 2);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(mid, 0, 0, size, size);

        const image = ctx.getImageData(0, 0, size, size);
        const data = image.data;
        const solid = new Uint8Array(size * size);
        for (let i = 0; i < size * size; i += 1) {
            if (data[i * 4 + 3] >= 110) {
                solid[i] = 1;
                for (let c = 0; c < 3; c += 1) data[i * 4 + c] = Math.min(255, Math.round(data[i * 4 + c] / 24) * 24);
                data[i * 4 + 3] = 255;
            } else {
                data[i * 4 + 3] = 0;
            }
        }
        for (let y = 0; y < size; y += 1) {
            for (let x = 0; x < size; x += 1) {
                const i = y * size + x;
                if (solid[i]) continue;
                const near = (x > 0 && solid[i - 1]) || (x < size - 1 && solid[i + 1])
                    || (y > 0 && solid[i - size]) || (y < size - 1 && solid[i + size]);
                if (!near) continue;
                data[i * 4] = OUTLINE[0];
                data[i * 4 + 1] = OUTLINE[1];
                data[i * 4 + 2] = OUTLINE[2];
                data[i * 4 + 3] = 255;
            }
        }
        ctx.putImageData(image, 0, 0);
        const url = small.toDataURL("image/png");
        cache.set(key, url);
        return url;
    } catch {
        return "";
    }
}
