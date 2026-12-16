
// CapeMC player share-card generator.
// Cloudflare Workers compatible; no npm dependencies.
// Exports renderCard({ name, skinHash, equipped, capes }) -> PNG bytes.

const W = 1200;

const COLORS = {
    background: [248, 248, 250],
    card: [255, 255, 255],
    panel: [246, 246, 248],
    border: [229, 229, 234],
    text: [35, 35, 42],
    muted: [119, 119, 130],
    accent: [105, 75, 190],
    placeholder: [185, 185, 194]
};

// Compact 5x7 bitmap font.
const FONT = {
    A:"01110,10001,10001,11111,10001,10001,10001",B:"11110,10001,10001,11110,10001,10001,11110",
    C:"01110,10001,10000,10000,10000,10001,01110",D:"11110,10001,10001,10001,10001,10001,11110",
    E:"11111,10000,10000,11110,10000,10000,11111",F:"11111,10000,10000,11110,10000,10000,10000",
    G:"01110,10001,10000,10111,10001,10001,01111",H:"10001,10001,10001,11111,10001,10001,10001",
    I:"01110,00100,00100,00100,00100,00100,01110",J:"00111,00010,00010,00010,00010,10010,01100",
    K:"10001,10010,10100,11000,10100,10010,10001",L:"10000,10000,10000,10000,10000,10000,11111",
    M:"10001,11011,10101,10101,10001,10001,10001",N:"10001,11001,10101,10011,10001,10001,10001",
    O:"01110,10001,10001,10001,10001,10001,01110",P:"11110,10001,10001,11110,10000,10000,10000",
    Q:"01110,10001,10001,10001,10101,10010,01101",R:"11110,10001,10001,11110,10100,10010,10001",
    S:"01111,10000,10000,01110,00001,00001,11110",T:"11111,00100,00100,00100,00100,00100,00100",
    U:"10001,10001,10001,10001,10001,10001,01110",V:"10001,10001,10001,10001,10001,01010,00100",
    W:"10001,10001,10001,10101,10101,10101,01010",X:"10001,10001,01010,00100,01010,10001,10001",
    Y:"10001,10001,01010,00100,00100,00100,00100",Z:"11111,00001,00010,00100,01000,10000,11111",
    0:"01110,10001,10011,10101,11001,10001,01110",1:"00100,01100,00100,00100,00100,00100,01110",
    2:"01110,10001,00001,00010,00100,01000,11111",3:"11110,00001,00001,01110,00001,00001,11110",
    4:"00010,00110,01010,10010,11111,00010,00010",5:"11111,10000,11110,00001,00001,10001,01110",
    6:"00110,01000,10000,11110,10001,10001,01110",7:"11111,00001,00010,00100,01000,01000,01000",
    8:"01110,10001,10001,01110,10001,10001,01110",9:"01110,10001,10001,01111,00001,00010,01100",
    "_":"00000,00000,00000,00000,00000,00000,11111",
    "-":"00000,00000,00000,01110,00000,00000,00000",
    ".":"00000,00000,00000,00000,00000,01100,01100",
    ":":"00000,00100,00100,00000,00100,00100,00000"
};

async function inflate(bytes) {
    const stream = new Blob([bytes]).stream()
        .pipeThrough(new DecompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function deflate(bytes) {
    const stream = new Blob([bytes]).stream()
        .pipeThrough(new CompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Decode ordinary 8-bit, non-interlaced PNG textures.
async function decodePng(bytes) {
    const signature = [137,80,78,71,13,10,26,10];

    if (!bytes || bytes.length < 33 ||
        signature.some((value, i) => bytes[i] !== value)) return null;

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let pos = 8, width = 0, height = 0, depth = 0, type = 0, interlace = 0;
    let palette = null, transparency = null;
    const idat = [];

    while (pos + 12 <= bytes.length) {
        const length = view.getUint32(pos);
        if (length > bytes.length - pos - 12) return null;

        const kind = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
        const data = bytes.subarray(pos + 8, pos + 8 + length);
        pos += 12 + length;

        if (kind === "IHDR") {
            if (data.length !== 13) return null;
            const header = new DataView(data.buffer, data.byteOffset, data.byteLength);
            width = header.getUint32(0);
            height = header.getUint32(4);
            depth = data[8];
            type = data[9];
            interlace = data[12];
        } else if (kind === "PLTE") palette = data;
        else if (kind === "tRNS") transparency = data;
        else if (kind === "IDAT") idat.push(data);
        else if (kind === "IEND") break;
    }

    const channelsFor = { 0:1, 2:3, 3:1, 4:2, 6:4 };
    const channels = channelsFor[type];

    if (depth !== 8 || interlace !== 0 || !channels ||
        !width || !height || width > 2048 || height > 2048 ||
        (type === 3 && !palette)) return null;

    const compressed = new Uint8Array(
        idat.reduce((n, part) => n + part.length, 0)
    );

    let offset = 0;
    for (const part of idat) {
        compressed.set(part, offset);
        offset += part.length;
    }

    const raw = await inflate(compressed);
    const stride = width * channels;

    if (raw.length < (stride + 1) * height) return null;

    const rgba = new Uint8Array(width * height * 4);
    let previous = new Uint8Array(stride), cursor = 0;

    for (let y = 0; y < height; y++) {
        const filter = raw[cursor++];
        const row = raw.slice(cursor, cursor + stride);
        cursor += stride;

        for (let i = 0; i < stride; i++) {
            const left = i >= channels ? row[i - channels] : 0;
            const up = previous[i];
            const upLeft = i >= channels ? previous[i - channels] : 0;
            let add = 0;

            if (filter === 1) add = left;
            else if (filter === 2) add = up;
            else if (filter === 3) add = (left + up) >> 1;
            else if (filter === 4) {
                const p = left + up - upLeft;
                const pa = Math.abs(p - left);
                const pb = Math.abs(p - up);
                const pc = Math.abs(p - upLeft);
                add = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
            } else if (filter !== 0) return null;

            row[i] = (row[i] + add) & 255;
        }

        for (let x = 0; x < width; x++) {
            const src = x * channels;
            const dst = (y * width + x) * 4;

            if (type === 6) {
                rgba.set(row.subarray(src, src + 4), dst);
            } else if (type === 2) {
                rgba[dst] = row[src];
                rgba[dst+1] = row[src+1];
                rgba[dst+2] = row[src+2];
                rgba[dst+3] = 255;
            } else if (type === 0) {
                rgba[dst] = rgba[dst+1] = rgba[dst+2] = row[src];
                rgba[dst+3] = 255;
            } else if (type === 4) {
                rgba[dst] = rgba[dst+1] = rgba[dst+2] = row[src];
                rgba[dst+3] = row[src+1];
            } else {
                const index = row[src], p = index * 3;
                if (p + 2 >= palette.length) return null;
                rgba[dst] = palette[p];
                rgba[dst+1] = palette[p+1];
                rgba[dst+2] = palette[p+2];
                rgba[dst+3] = transparency && index < transparency.length
                    ? transparency[index] : 255;
            }
        }

        previous = row;
    }

    return { width, height, data: rgba };
}

async function fetchTexture(hash) {
    if (typeof hash !== "string" ||
        !/^[a-f0-9]{16,64}$/i.test(hash)) return null;

    try {
        const response = await fetch(
            `https://textures.minecraft.net/texture/${hash}`,
            { cf: { cacheEverything: true, cacheTtl: 86400 } }
        );

        if (!response.ok) return null;

        return await decodePng(
            new Uint8Array(await response.arrayBuffer())
        );
    } catch {
        return null;
    }
}

let H = 700;

function fillRect(buffer, x, y, w, h, color) {
    const x1 = Math.max(0, Math.floor(x));
    const y1 = Math.max(0, Math.floor(y));
    const x2 = Math.min(W, Math.ceil(x + w));
    const y2 = Math.min(H, Math.ceil(y + h));

    for (let py = y1; py < y2; py++) {
        for (let px = x1; px < x2; px++) {
            const at = (py * W + px) * 3;
            buffer[at] = color[0];
            buffer[at+1] = color[1];
            buffer[at+2] = color[2];
        }
    }
}

function drawSprite(buffer, sprite, dx, dy, scale) {
    if (!sprite) return;

    for (let y = 0; y < sprite.height * scale; y++) {
        for (let x = 0; x < sprite.width * scale; x++) {
            const sx = Math.floor(x / scale);
            const sy = Math.floor(y / scale);
            const from = (sy * sprite.width + sx) * 4;
            const alpha = sprite.data[from + 3] / 255;
            const px = dx + x, py = dy + y;

            if (!alpha || px < 0 || py < 0 || px >= W || py >= H) continue;

            const at = (py * W + px) * 3;

            for (let c = 0; c < 3; c++) {
                buffer[at+c] = Math.round(
                    sprite.data[from+c] * alpha +
                    buffer[at+c] * (1-alpha)
                );
            }
        }
    }
}

function drawText(buffer, value, x, y, scale, color) {
    const text = String(value ?? "").toUpperCase();

    for (let index = 0; index < text.length; index++) {
        const glyph = FONT[text[index]];
        if (!glyph) continue;

        const rows = glyph.split(",");

        for (let ry = 0; ry < rows.length; ry++) {
            for (let cx = 0; cx < 5; cx++) {
                if (rows[ry][cx] === "1") {
                    fillRect(
                        buffer,
                        x + (index * 6 + cx) * scale,
                        y + ry * scale,
                        scale,
                        scale,
                        color
                    );
                }
            }
        }
    }
}

function copyRegion(target, source, sx, sy, w, h, dx, dy, mirror = false) {
    if (!source) return;

    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const sourceX = sx + (mirror ? w - 1 - x : x);
            const sourceY = sy + y;
            const targetX = dx + x, targetY = dy + y;

            if (sourceX < 0 || sourceY < 0 ||
                sourceX >= source.width || sourceY >= source.height ||
                targetX < 0 || targetY < 0 ||
                targetX >= target.width || targetY >= target.height) continue;

            const from = (sourceY * source.width + sourceX) * 4;
            const to = (targetY * target.width + targetX) * 4;
            const alpha = source.data[from+3] / 255;

            if (!alpha) continue;

            for (let c = 0; c < 3; c++) {
                target.data[to+c] = Math.round(
                    source.data[from+c] * alpha +
                    target.data[to+c] * (1-alpha)
                );
            }

            target.data[to+3] = Math.max(
                target.data[to+3],
                source.data[from+3]
            );
        }
    }
}

function skinSprite(skin) {
    const sprite = {
        width: 16,
        height: 32,
        data: new Uint8Array(16 * 32 * 4)
    };

    if (!skin || skin.width !== 64 ||
        (skin.height !== 64 && skin.height !== 32)) {
        const grey = {
            width: 1,
            height: 1,
            data: new Uint8Array([155,155,165,255])
        };

        for (const [x,y,w,h] of [
            [4,0,8,8], [4,8,8,12], [0,8,4,12],
            [12,8,4,12], [4,20,4,12], [8,20,4,12]
        ]) {
            for (let j=0; j<h; j++)
                for (let i=0; i<w; i++)
                    copyRegion(sprite,grey,0,0,1,1,x+i,y+j);
        }

        return sprite;
    }

    const legacy = skin.height === 32;

    copyRegion(sprite,skin,4,20,4,12,4,20);
    if (!legacy) copyRegion(sprite,skin,4,36,4,12,4,20);

    if (legacy) {
        copyRegion(sprite,skin,4,20,4,12,8,20,true);
    } else {
        copyRegion(sprite,skin,20,52,4,12,8,20);
        copyRegion(sprite,skin,4,52,4,12,8,20);
    }

    copyRegion(sprite,skin,20,20,8,12,4,8);
    if (!legacy) copyRegion(sprite,skin,20,36,8,12,4,8);

    copyRegion(sprite,skin,44,20,4,12,0,8);
    if (!legacy) copyRegion(sprite,skin,44,36,4,12,0,8);

    if (legacy) {
        copyRegion(sprite,skin,44,20,4,12,12,8,true);
    } else {
        copyRegion(sprite,skin,36,52,4,12,12,8);
        copyRegion(sprite,skin,52,52,4,12,12,8);
    }

    copyRegion(sprite,skin,8,8,8,8,4,0);
    copyRegion(sprite,skin,40,8,8,8,4,0);

    return sprite;
}

function capeSprite(cape) {
    const sprite = {
        width: 10,
        height: 16,
        data: new Uint8Array(10 * 16 * 4)
    };

    if (!cape) return sprite;

    const scale = Math.max(1, Math.round(cape.width / 64));

    for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 10; x++) {
            const sx = Math.min(cape.width - 1, scale + x * scale);
            const sy = Math.min(cape.height - 1, scale + y * scale);
            const from = (sy * cape.width + sx) * 4;

            sprite.data.set(
                cape.data.subarray(from, from + 4),
                (y * 10 + x) * 4
            );
        }
    }

    return sprite;
}

// PNG encoding
const CRC_TABLE = (() => {
    const table = new Uint32Array(256);

    for (let n = 0; n < 256; n++) {
        let c = n;

        for (let k = 0; k < 8; k++) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }

        table[n] = c >>> 0;
    }

    return table;
})();

function crc32(bytes) {
    let crc = 0xffffffff;

    for (let i = 0; i < bytes.length; i++) {
        crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
    }

    return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(kind, data) {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);

    view.setUint32(0, data.length);

    for (let i = 0; i < 4; i++) {
        out[4 + i] = kind.charCodeAt(i);
    }

    out.set(data, 8);
    view.setUint32(
        8 + data.length,
        crc32(out.subarray(4, 8 + data.length))
    );

    return out;
}

async function encodePng(rgb) {
    const raw = new Uint8Array((W * 3 + 1) * H);

    for (let y = 0; y < H; y++) {
        const row = y * (W * 3 + 1);
        raw[row] = 0;

        raw.set(
            rgb.subarray(y * W * 3, (y + 1) * W * 3),
            row + 1
        );
    }

    const header = new Uint8Array(13);
    const view = new DataView(header.buffer);

    view.setUint32(0, W);
    view.setUint32(4, H);

    header[8] = 8;
    header[9] = 2;

    const chunks = [
        new Uint8Array([137,80,78,71,13,10,26,10]),
        pngChunk("IHDR", header),
        pngChunk("IDAT", await deflate(raw)),
        pngChunk("IEND", new Uint8Array(0))
    ];

    const result = new Uint8Array(
        chunks.reduce((n, c) => n + c.length, 0)
    );

    let offset = 0;

    for (const part of chunks) {
        result.set(part, offset);
        offset += part.length;
    }

    return result;
}

// Main card generator
export async function renderCard({
    name,
    skinHash,
    equipped,
    capes = []
} = {}) {
    const playerName = String(name || "UNKNOWN").slice(0, 16);

    const capeHashes = (Array.isArray(capes) ? capes : [])
        .map(item =>
            typeof item === "string"
                ? item
                : item?.cape_hash || item?.hash
        )
        .filter(hash =>
            typeof hash === "string" &&
            /^[a-f0-9]{16,64}$/i.test(hash)
        );

    // Fetch every supplied cape.
    const [skin, ...capeTextures] = await Promise.all([
        skinHash ? fetchTexture(skinHash) : Promise.resolve(null),
        ...capeHashes.map(hash => fetchTexture(hash))
    ]);

    const columns = 8;

    const tileW = 104;
    const tileH = 112;
    const gapX = 24;
    const gapY = 20;

    const rows = Math.max(
        1,
        Math.ceil(capeHashes.length / columns)
    );

    const gridTop = 390;

    // Dynamic image height based on cape count.
    H = Math.max(
        700,
        gridTop + rows * (tileH + gapY) + 130
    );

    const buffer = new Uint8Array(W * H * 3);

    fillRect(buffer, 0, 0, W, H, COLORS.background);

    // Main card
    fillRect(buffer, 28, 28, W - 56, H - 56, COLORS.border);
    fillRect(buffer, 30, 30, W - 60, H - 60, COLORS.card);

    // Purple top accent
    fillRect(buffer, 30, 30, W - 60, 7, COLORS.accent);

    // Skin panel
    fillRect(buffer, 68, 90, 270, 500, COLORS.border);
    fillRect(buffer, 70, 92, 266, 496, COLORS.panel);

    // Minecraft character
    drawSprite(buffer, skinSprite(skin), 109, 145, 12);

    // Username
    const textX = 390;

    const nameScale = Math.max(
        3,
        Math.min(
            9,
            Math.floor(
                (W - textX - 90) /
                (Math.max(1, playerName.length) * 6)
            )
        )
    );

    drawText(buffer, playerName, textX, 112, nameScale, COLORS.text);

    fillRect(buffer, textX, 220, 90, 5, COLORS.accent);

    // Collection information
    drawText(buffer, "CAPE COLLECTION", textX, 260, 4, COLORS.muted);

    drawText(
        buffer,
        `TOTAL: ${capeHashes.length}`,
        textX,
        300,
        3,
        COLORS.muted
    );

    if (capeHashes.length === 0) {
        drawText(
            buffer,
            "NO CAPES TRACKED YET",
            textX,
            gridTop + 20,
            3,
            COLORS.muted
        );
    }

    // Display every cape.
    capeHashes.forEach((hash, index) => {
        const col = index % columns;
        const row = Math.floor(index / columns);

        const x = 390 + col * (tileW + gapX);
        const y = gridTop + row * (tileH + gapY);

        const texture = capeTextures[index];

        fillRect(buffer, x, y, tileW, tileH, COLORS.border);

        fillRect(
            buffer,
            x + 2,
            y + 2,
            tileW - 4,
            tileH - 4,
            COLORS.panel
        );

        if (texture) {
            drawSprite(
                buffer,
                capeSprite(texture),
                x + 26,
                y + 8,
                5
            );
        } else {
            drawText(
                buffer,
                "IMAGE",
                x + 24,
                y + 38,
                2,
                COLORS.muted
            );

            drawText(
                buffer,
                "UNAVAILABLE",
                x + 8,
                y + 70,
                1,
                COLORS.muted
            );
        }

        // Highlight equipped cape.
        if (
            hash.toLowerCase() ===
            String(equipped || "").toLowerCase()
        ) {
            fillRect(
                buffer,
                x + 5,
                y + tileH - 7,
                tileW - 10,
                4,
                COLORS.accent
            );
        }
    });

    // CapeMC footer
    const footerY = H - 92;

    drawText(
        buffer,
        "CAPEMC",
        70,
        footerY,
        4,
        COLORS.muted
    );

    drawText(
        buffer,
        "PLAYER PROFILE",
        W - 330,
        footerY,
        2,
        COLORS.muted
    );

    return encodePng(buffer);
}
