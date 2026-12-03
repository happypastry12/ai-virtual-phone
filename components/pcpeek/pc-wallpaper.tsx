"use client";

import { useId } from "react";
import type { PcWallpaperStyle } from "@/lib/pcpeek/pcpeek-storage";

/** 电脑壁纸：几种原创矢量风景，按模型选的 style 和主色画。 */
export function PcWallpaper({ style, accent }: { style: PcWallpaperStyle; accent: string }) {
    const uid = useId().replace(/:/g, "");
    const common = { className: "pc-wallpaper", viewBox: "0 0 1600 900", preserveAspectRatio: "xMidYMid slice", "aria-hidden": true } as const;
    if (style === "sunset") {
        return (
            <svg {...common}>
                <defs>
                    <linearGradient id={`s-${uid}`} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0" stopColor="#3a1c3a" />
                        <stop offset="0.55" stopColor="#a8483e" />
                        <stop offset="1" stopColor="#f0a24a" />
                    </linearGradient>
                </defs>
                <rect width="1600" height="900" fill={`url(#s-${uid})`} />
                <circle cx="1080" cy="560" r="190" fill={accent} opacity="0.95" />
                <path d="M0 640 L240 640 L300 520 L520 520 L590 640 L1600 640 L1600 900 L0 900 Z" fill="#4a2232" />
                <path d="M820 660 L900 560 L1120 560 L1190 660 Z" fill="#3c1b29" />
                <rect y="680" width="1600" height="220" fill="#2b1420" />
                <path d="M1260 690 v-110 a16 16 0 0 1 32 0 v40 h26 v-30 a14 14 0 0 1 28 0 v52 a14 14 0 0 1 -14 14 h-40 v34 Z" fill="#1d0d16" />
                <path d="M420 760 v-90 a14 14 0 0 1 28 0 v34 h22 v-24 a12 12 0 0 1 24 0 v44 a12 12 0 0 1 -12 12 h-34 v24 Z" fill="#1d0d16" />
            </svg>
        );
    }
    if (style === "night") {
        return (
            <svg {...common}>
                <defs>
                    <linearGradient id={`n-${uid}`} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0" stopColor="#0b1030" />
                        <stop offset="1" stopColor="#273266" />
                    </linearGradient>
                </defs>
                <rect width="1600" height="900" fill={`url(#n-${uid})`} />
                {Array.from({ length: 60 }, (_, i) => (
                    <circle key={i} cx={(i * 263) % 1600} cy={(i * 137) % 560} r={i % 5 === 0 ? 2.6 : 1.4} fill="#fff" opacity={0.4 + (i % 4) * 0.15} />
                ))}
                <circle cx="1240" cy="200" r="70" fill="#fff6d8" />
                <circle cx="1270" cy="185" r="70" fill="#0f1538" opacity="0.92" />
                <path d="M0 700 Q300 590 620 680 T1200 650 T1600 690 V900 H0 Z" fill={accent} opacity="0.35" />
                <path d="M0 760 Q360 680 760 750 T1600 740 V900 H0 Z" fill="#0a0d22" />
            </svg>
        );
    }
    if (style === "ocean") {
        return (
            <svg {...common}>
                <defs>
                    <linearGradient id={`o1-${uid}`} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0" stopColor="#8fd3ff" />
                        <stop offset="1" stopColor="#e9f7ff" />
                    </linearGradient>
                    <linearGradient id={`o2-${uid}`} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0" stopColor={accent} />
                        <stop offset="1" stopColor="#0d3a66" />
                    </linearGradient>
                </defs>
                <rect width="1600" height="900" fill={`url(#o1-${uid})`} />
                <circle cx="420" cy="300" r="90" fill="#fffbe6" />
                <rect y="470" width="1600" height="430" fill={`url(#o2-${uid})`} />
                {Array.from({ length: 14 }, (_, i) => (
                    <rect key={i} x={(i * 197) % 1500} y={520 + (i % 6) * 55} width={120 + (i % 3) * 60} height="5" rx="2.5" fill="#fff" opacity="0.35" />
                ))}
            </svg>
        );
    }
    if (style === "forest") {
        return (
            <svg {...common}>
                <rect width="1600" height="900" fill="#cfe8c8" />
                <rect y="0" width="1600" height="900" fill={accent} opacity="0.18" />
                {[0, 1, 2].map(layer => (
                    <g key={layer} fill={["#7fae7a", "#4f8a5a", "#2f5e3c"][layer]}>
                        {Array.from({ length: 12 }, (_, i) => {
                            const x = i * 150 + layer * 55 - 40;
                            const base = 640 + layer * 90;
                            const h = 260 + ((i * 53 + layer * 31) % 160);
                            return <path key={i} d={`M${x} ${base} L${x + 80} ${base - h} L${x + 160} ${base} Z`} />;
                        })}
                        <rect y={640 + layer * 90} width="1600" height="300" />
                    </g>
                ))}
            </svg>
        );
    }
    if (style === "city") {
        return (
            <svg {...common}>
                <defs>
                    <linearGradient id={`c-${uid}`} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0" stopColor="#1e1638" />
                        <stop offset="1" stopColor={accent} />
                    </linearGradient>
                </defs>
                <rect width="1600" height="900" fill={`url(#c-${uid})`} />
                {Array.from({ length: 18 }, (_, i) => {
                    const w = 70 + ((i * 37) % 60);
                    const x = i * 92 - 20;
                    const h = 220 + ((i * 89) % 330);
                    return (
                        <g key={i}>
                            <rect x={x} y={900 - h} width={w} height={h} fill="#120d24" />
                            {Array.from({ length: Math.floor(h / 46) }, (_, j) => (
                                <rect key={j} x={x + 12 + ((j * 17) % (w - 30))} y={900 - h + 20 + j * 46} width="10" height="14" fill="#ffd98a" opacity={(i + j) % 3 === 0 ? 0.85 : 0.25} />
                            ))}
                        </g>
                    );
                })}
            </svg>
        );
    }
    if (style === "pastel") {
        return (
            <svg {...common}>
                <rect width="1600" height="900" fill="#fbe7f0" />
                <circle cx="300" cy="260" r="320" fill="#c9e4ff" opacity="0.8" />
                <circle cx="1300" cy="700" r="380" fill={accent} opacity="0.35" />
                <circle cx="980" cy="180" r="200" fill="#fff4c4" opacity="0.8" />
                <circle cx="620" cy="760" r="240" fill="#d9f2e1" opacity="0.8" />
            </svg>
        );
    }
    if (style === "space") {
        return (
            <svg {...common}>
                <defs>
                    <radialGradient id={`sp-${uid}`} cx="70%" cy="30%" r="70%">
                        <stop offset="0" stopColor="#5b2a86" />
                        <stop offset="1" stopColor="#0a0618" />
                    </radialGradient>
                </defs>
                <rect width="1600" height="900" fill={`url(#sp-${uid})`} />
                {Array.from({ length: 80 }, (_, i) => (
                    <circle key={i} cx={(i * 211) % 1600} cy={(i * 127) % 900} r={i % 7 === 0 ? 2.4 : 1.2} fill="#fff" opacity={0.3 + (i % 5) * 0.14} />
                ))}
                <circle cx="420" cy="620" r="170" fill={accent} />
                <ellipse cx="420" cy="620" rx="290" ry="46" fill="none" stroke="#f3e6ff" strokeOpacity="0.7" strokeWidth="10" transform="rotate(-18 420 620)" />
            </svg>
        );
    }
    return (
        <svg {...common}>
            <defs>
                <linearGradient id={`p-${uid}`} x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0" stopColor={accent} />
                    <stop offset="1" stopColor="#1c1c28" />
                </linearGradient>
            </defs>
            <rect width="1600" height="900" fill={`url(#p-${uid})`} />
            <circle cx="1350" cy="160" r="420" fill="#fff" opacity="0.06" />
            <circle cx="200" cy="860" r="360" fill="#fff" opacity="0.05" />
        </svg>
    );
}
