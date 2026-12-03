/**
 * 给另一条世界线的 TA 做一张「信号不好」的头像：RGB 错位 + 几条横向撕裂 + 扫描线。
 * 只在浏览器里跑；外链图片不让读像素（跨域）时直接用原图。
 */

function loadImage(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const image = new Image();
        if (!src.startsWith("data:")) image.crossOrigin = "anonymous";
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("image load failed"));
        image.src = src;
    });
}

function seeded(seed: number): () => number {
    let value = seed % 2147483647 || 1;
    return () => {
        value = (value * 16807) % 2147483647;
        return (value - 1) / 2147483646;
    };
}

export async function makeGlitchAvatar(src: string | null, seed = 7): Promise<string | null> {
    if (!src || typeof document === "undefined") return src;
    try {
        const image = await loadImage(src);
        const size = 256;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) return src;
        const scale = Math.max(size / image.naturalWidth, size / image.naturalHeight);
        const width = image.naturalWidth * scale;
        const height = image.naturalHeight * scale;
        ctx.drawImage(image, (size - width) / 2, (size - height) / 2, width, height);

        const source = ctx.getImageData(0, 0, size, size); // 跨域图片会在这里抛错
        const output = ctx.createImageData(size, size);
        const random = seeded(seed);
        // 几条横向撕裂带：整条往左或往右挪
        const tears: { from: number; to: number; dx: number }[] = [];
        for (let i = 0; i < 4; i += 1) {
            const from = Math.floor(random() * size);
            tears.push({ from, to: from + 4 + Math.floor(random() * 14), dx: Math.round((random() - 0.5) * 28) });
        }
        const clamp = (x: number) => Math.min(size - 1, Math.max(0, x));
        const at = (x: number, y: number) => (y * size + clamp(x)) * 4;
        const split = 5;
        for (let y = 0; y < size; y += 1) {
            const dx = tears.find(tear => y >= tear.from && y < tear.to)?.dx ?? 0;
            for (let x = 0; x < size; x += 1) {
                const index = (y * size + x) * 4;
                output.data[index] = source.data[at(x - split + dx, y)];
                output.data[index + 1] = source.data[at(x + dx, y) + 1];
                output.data[index + 2] = source.data[at(x + split + dx, y) + 2];
                output.data[index + 3] = 255;
            }
        }
        ctx.putImageData(output, 0, 0);
        ctx.fillStyle = "rgba(10, 6, 20, 0.16)";
        for (let y = 0; y < size; y += 4) ctx.fillRect(0, y, size, 1);
        ctx.fillStyle = "rgba(122, 52, 92, 0.12)";
        ctx.fillRect(0, 0, size, size);
        return canvas.toDataURL("image/jpeg", 0.88);
    } catch {
        return src;
    }
}
