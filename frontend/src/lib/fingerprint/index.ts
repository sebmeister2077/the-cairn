/**
 * First-party browser fingerprint (no third-party service, nothing persisted).
 *
 * Produces two SHA-256 digests, computed once per page load and kept only in
 * memory:
 *
 *  - ``fp``    — every collected signal (rendering + hardware + environment).
 *                Most distinctive, but privacy browsers (Brave, Safari,
 *                Firefox resistFingerprinting) randomise canvas/audio, so it
 *                can change between sessions there.
 *  - ``fpHw``  — only the coarse, stable signals (GPU, screen, CPU/memory,
 *                timezone). Survives canvas/audio randomisation but collides
 *                more often, so the backend only uses it together with the
 *                IP hash when linking API keys.
 *
 * The browser *version* is deliberately excluded so routine browser updates
 * don't change the fingerprint. The backend HMACs both values again before
 * storing them.
 */

export const FINGERPRINT_VERSION = "v1";

export interface ClientFingerprint {
    fp: string;
    fpHw: string;
}

type Signals = Record<string, unknown>;

async function sha256Hex(input: string): Promise<string> {
    const bytes = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function safe<T>(fn: () => T): T | null {
    try {
        return fn();
    } catch {
        return null;
    }
}

function canvasSignal(): string | null {
    return safe(() => {
        const canvas = document.createElement("canvas");
        canvas.width = 240;
        canvas.height = 60;
        const ctx = canvas.getContext("2d");
        if (!ctx) return null;
        ctx.textBaseline = "top";
        ctx.font = "14px 'Arial'";
        ctx.fillStyle = "#f60";
        ctx.fillRect(100, 1, 62, 20);
        ctx.fillStyle = "#069";
        ctx.fillText("Cairn fp \u{1F5FA} 0.1", 2, 15);
        ctx.fillStyle = "rgba(102, 204, 0, 0.7)";
        ctx.fillText("Cairn fp \u{1F5FA} 0.1", 4, 17);
        ctx.globalCompositeOperation = "multiply";
        ctx.fillStyle = "rgb(255,0,255)";
        ctx.beginPath();
        ctx.arc(50, 50, 50, 0, Math.PI * 2, true);
        ctx.closePath();
        ctx.fill();
        return canvas.toDataURL();
    });
}

function webglSignal(): Signals | null {
    return safe(() => {
        const canvas = document.createElement("canvas");
        const gl = (canvas.getContext("webgl") || canvas.getContext("experimental-webgl")) as WebGLRenderingContext | null;
        if (!gl) return null;
        const dbg = gl.getExtension("WEBGL_debug_renderer_info");
        const out: Signals = {
            vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
            renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
            maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE),
            maxRenderbuffer: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
            maxVertexAttribs: gl.getParameter(gl.MAX_VERTEX_ATTRIBS),
            maxVaryings: gl.getParameter(gl.MAX_VARYING_VECTORS),
            shadingLang: gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
            extensions: (gl.getSupportedExtensions() ?? []).slice().sort().join(","),
        };
        gl.getExtension("WEBGL_lose_context")?.loseContext();
        return out;
    });
}

async function audioSignal(): Promise<string | null> {
    try {
        const Ctx =
            window.OfflineAudioContext ||
            (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
        if (!Ctx) return null;
        const ctx = new Ctx(1, 5000, 44100);
        const osc = ctx.createOscillator();
        osc.type = "triangle";
        osc.frequency.value = 10000;
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -50;
        comp.knee.value = 40;
        comp.ratio.value = 12;
        comp.attack.value = 0;
        comp.release.value = 0.25;
        osc.connect(comp);
        comp.connect(ctx.destination);
        osc.start(0);
        const buffer = await Promise.race([
            ctx.startRendering(),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
        ]);
        if (!buffer) return null;
        const data = buffer.getChannelData(0);
        let sum = 0;
        for (let i = 4500; i < 5000; i++) sum += Math.abs(data[i]);
        return sum.toString();
    } catch {
        return null;
    }
}

const FONT_PROBES = [
    "Arial Black", "Bahnschrift", "Calibri", "Cambria", "Candara", "Comic Sans MS", "Consolas",
    "Courier New", "Franklin Gothic Medium", "Garamond", "Georgia", "Helvetica Neue", "Impact",
    "Lucida Console", "Menlo", "Monaco", "Noto Sans", "Palatino Linotype", "Segoe UI", "SF Pro Text",
    "Tahoma", "Trebuchet MS", "Ubuntu", "Verdana", "DejaVu Sans", "Liberation Sans", "Roboto",
];

function fontSignal(): string | null {
    return safe(() => {
        const ctx = document.createElement("canvas").getContext("2d");
        if (!ctx) return null;
        const sample = "mmmmmmmmmmlli1WwQ@#";
        const bases = ["monospace", "sans-serif", "serif"];
        const baseWidths = bases.map((b) => {
            ctx.font = `72px ${b}`;
            return ctx.measureText(sample).width;
        });
        return FONT_PROBES.filter((font) =>
            bases.some((b, i) => {
                ctx.font = `72px '${font}', ${b}`;
                return ctx.measureText(sample).width !== baseWidths[i];
            }),
        ).join(",");
    });
}

function stableSignals(webgl: Signals | null): Signals {
    const nav = navigator as Navigator & { deviceMemory?: number };
    return {
        gpuVendor: webgl?.vendor ?? null,
        gpuRenderer: webgl?.renderer ?? null,
        // Sorted so rotating a phone/tablet doesn't change the value.
        screen: safe(() => [screen.width, screen.height].sort((a, b) => b - a).join("x")),
        colorDepth: safe(() => screen.colorDepth),
        dpr: safe(() => window.devicePixelRatio),
        cores: nav.hardwareConcurrency ?? null,
        memory: nav.deviceMemory ?? null,
        touch: nav.maxTouchPoints ?? null,
        platform: nav.platform ?? null,
        timezone: safe(() => Intl.DateTimeFormat().resolvedOptions().timeZone),
    };
}

async function collect(): Promise<ClientFingerprint | null> {
    if (typeof window === "undefined" || !globalThis.crypto?.subtle) return null;
    const webgl = webglSignal();
    const stable = stableSignals(webgl);
    const full: Signals = {
        ...stable,
        webgl,
        canvas: canvasSignal(),
        audio: await audioSignal(),
        fonts: fontSignal(),
        languages: safe(() => navigator.languages?.join(",") ?? navigator.language),
        pdfViewer: safe(() => navigator.pdfViewerEnabled),
        cookieEnabled: safe(() => navigator.cookieEnabled),
    };
    const [fp, fpHw] = await Promise.all([
        sha256Hex(JSON.stringify(full)),
        sha256Hex(JSON.stringify(stable)),
    ]);
    return { fp, fpHw };
}

let pending: Promise<ClientFingerprint | null> | null = null;
let resolved: ClientFingerprint | null = null;

/** Start (or reuse) the once-per-page-load fingerprint computation. */
export function getFingerprint(): Promise<ClientFingerprint | null> {
    if (!pending) {
        pending = collect()
            .then((value) => {
                resolved = value;
                return value;
            })
            .catch(() => null);
    }
    return pending;
}

/** Kick off collection early (at app start) so requests don't wait. */
export function prewarmFingerprint(): void {
    void getFingerprint();
}

/**
 * Resolve the fingerprint, but never hold a request up for longer than
 * ``maxWaitMs``. Returns ``null`` if it isn't ready in time.
 */
export async function getFingerprintWithin(maxWaitMs: number): Promise<ClientFingerprint | null> {
    if (resolved) return resolved;
    return Promise.race([
        getFingerprint(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), maxWaitMs)),
    ]);
}

/** Wire format shared by the ``X-Client-FP`` header and beacon bodies. */
export function encodeFingerprint(value: ClientFingerprint): string {
    return `${FINGERPRINT_VERSION}.${value.fp}.${value.fpHw}`;
}

/** The fingerprint if it has already been computed, without waiting. */
export function peekFingerprint(): ClientFingerprint | null {
    return resolved;
}
