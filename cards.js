// Draws the share card (a PNG) for a player: their skin, name and capes.
// It runs inside the Worker with no libraries: textures are read and the
// picture is written by hand, and the name uses a tiny built-in pixel font.

const W = 960;
const H = 480;
const BG = [16, 16, 16];
const CARD = [24, 24, 24];
const PANEL = [31, 31, 31];
const LINE = [42, 42, 42];
const TEXT = [236, 236, 236];
const MUTED = [138, 138, 138];

// 5x7 pixel font. Letters are drawn in capitals.
const FONT = {
    A: "01110,10001,10001,11111,10001,10001,10001", B: "11110,10001,10001,11110,10001,10001,11110",
    C: "01110,10001,10000,10000,10000,10001,01110", D: "11110,10001,10001,10001,10001,10001,11110",
    E: "11111,10000,10000,11110,10000,10000,11111", F: "11111,10000,10000,11110,10000,10000,10000",
    G: "01110,10001,10000,10111,10001,10001,01111", H: "10001,10001,10001,11111,10001,10001,10001",
    I: "01110,00100,00100,00100,00100,00100,01110", J: "00111,00010,00010,00010,00010,10010,01100",
    K: "10001,10010,10100,11000,10100,10010,10001", L: "10000,10000,10000,10000,10000,10000,11111",
    M: "10001,11011,10101,10101,10001,10001,10001", N: "10001,11001,10101,10011,10001,10001,10001",
    O: "01110,10001,10001,10001,10001,10001,01110", P: "11110,10001,10001,11110,10000,10000,10000",
    Q: "01110,10001,10001,10001,10101,10010,01101", R: "11110,10001,10001,11110,10100,10010,10001",
    S: "01111,10000,10000,01110,00001,00001,11110", T: "11111,00100,00100,00100,00100,00100,00100",
    U: "10001,10001,10001,10001,10001,10001,01110", V: "10001,10001,10001,10001,10001,01010,00100",
    W: "10001,10001,10001,10101,10101,10101,01010", X: "10001,10001,01010,00100,01010,10001,10001",
    Y: "10001,10001,01010,00100,00100,00100,00100", Z: "11111,00001,00010,00100,01000,10000,11111",
    0: "01110,10001,10011,10101,11001,10001,01110", 1: "00100,01100,00100,00100,00100,00100,01110",
    2: "01110,10001,00001,00010,00100,01000,11111", 3: "11110,00001,00001,01110,00001,00001,11110",
    4: "00010,00110,01010,10010,11111,00010,00010", 5: "11111,10000,11110,00001,00001,10001,01110",
    6: "00110,01000,10000,11110,10001,10001,01110", 7: "11111,00001,00010,00100,01000,01000,01000",
    8: "01110,10001,10001,01110,10001,10001,01110", 9: "01110,10001,10001,01111,00001,00010,01100",
    "_": "00000,00000,00000,00000,00000,00000,11111", ".": "00000,00000,00000,00000,00000,01100,01100",
    "-": "00000,00000,00000,01110,00000,00000,00000", "(": "00010,00100,01000,01000,01000,00100,00010",
    ")": "01000,00100,00010,00010,00010,00100,01000", "+": "00000,00100,00100,11111,00100,00100,00000"
};

// ---------- PNG reading ----------

async function inflate(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function deflate(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Reads an 8-bit PNG into RGBA. Returns null for anything unusual.
async function decodePng(bytes) {
    const signature = [137, 80, 78, 71, 13, 10, 26, 10];

    if (bytes.length < 33 || signature.some((value, index) => bytes[index] !== value)) return null;

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let position = 8;
    let width = 0, height = 0, depth = 0, type = 0, interlace = 0;
    let palette = null;
    let transparency = null;
    const parts = [];

    while (position + 12 <= bytes.length) {
        const length = view.getUint32(position);
        const kind = String.fromCharCode(...bytes.subarray(position + 4, position + 8));
        const data = bytes.subarray(position + 8, position + 8 + length);
        position += 12 + length;

        if (kind === "IHDR") {
            const header = new DataView(data.buffer, data.byteOffset, data.byteLength);
            width = header.getUint32(0);
            height = header.getUint32(4);
            depth = data[8];
            type = data[9];
            interlace = data[12];
        } else if (kind === "PLTE") {
            palette = data;
        } else if (kind === "tRNS") {
            transparency = data;
        } else if (kind === "IDAT") {
            parts.push(data);
        } else if (kind === "IEND") {
            break;
        }
    }

    const channelsByType = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

    if (depth !== 8 || interlace !== 0 || !channelsByType[type] || !width || !height || width > 2048 || height > 2048) return null;
    if (type === 3 && !palette) return null;

    const channels = channelsByType[type];
    const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
    let offset = 0;
    parts.forEach(part => { joined.set(part, offset); offset += part.length; });

    const raw = await inflate(joined);
    const stride = width * channels;
    const out = new Uint8Array(width * height * 4);
    let previous = new Uint8Array(stride);
    let cursor = 0;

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
            }

            row[i] = (row[i] + add) & 255;
        }

        for (let x = 0; x < width; x++) {
            const target = (y * width + x) * 4;
            const source = x * channels;

            if (type === 6) {
                out.set(row.subarray(source, source + 4), target);
            } else if (type === 2) {
                out[target] = row[source]; out[target + 1] = row[source + 1]; out[target + 2] = row[source + 2]; out[target + 3] = 255;
            } else if (type === 0) {
                out[target] = out[target + 1] = out[target + 2] = row[source]; out[target + 3] = 255;
            } else if (type === 4) {
                out[target] = out[target + 1] = out[target + 2] = row[source]; out[target + 3] = row[source + 1];
            } else {
                const index = row[source];
                out[target] = palette[index * 3]; out[target + 1] = palette[index * 3 + 1]; out[target + 2] = palette[index * 3 + 2];
                out[target + 3] = transparency && index < transparency.length ? transparency[index] : 255;
            }
        }

        previous = row;
    }

    return { width, height, data: out };
}

async function fetchTexture(hash) {
    try {
        const response = await fetch(`https://textures.minecraft.net/texture/${hash}`, {
            cf: { cacheEverything: true, cacheTtl: 86400 }
        });

        if (!response.ok) return null;

        return await decodePng(new Uint8Array(await response.arrayBuffer()));
    } catch (error) {
        return null;
    }
}

// ---------- drawing ----------

function fillRect(buffer, x, y, w, h, color) {
    for (let j = Math.max(0, y); j < Math.min(H, y + h); j++) {
        for (let i = Math.max(0, x); i < Math.min(W, x + w); i++) {
            const at = (j * W + i) * 3;
            buffer[at] = color[0]; buffer[at + 1] = color[1]; buffer[at + 2] = color[2];
        }
    }
}

// Draws an RGBA sprite scaled up with hard pixel edges.
function drawSprite(buffer, sprite, dx, dy, scale) {
    for (let y = 0; y < sprite.height * scale; y++) {
        for (let x = 0; x < sprite.width * scale; x++) {
            const sx = Math.floor(x / scale);
            const sy = Math.floor(y / scale);
            const from = (sy * sprite.width + sx) * 4;
            const alpha = sprite.data[from + 3] / 255;
            const px = dx + x;
            const py = dy + y;

            if (alpha === 0 || px < 0 || py < 0 || px >= W || py >= H) continue;

            const at = (py * W + px) * 3;
            for (let c = 0; c < 3; c++) buffer[at + c] = Math.round(sprite.data[from + c] * alpha + buffer[at + c] * (1 - alpha));
        }
    }
}

const textWidth = (text, scale) => Math.max(0, text.length * 6 * scale - scale);

function drawText(buffer, text, x, y, scale, color) {
    [...text.toUpperCase()].forEach((char, index) => {
        const glyph = FONT[char];

        if (!glyph) return;

        glyph.split(",").forEach((row, rowIndex) => {
            [...row].forEach((bit, column) => {
                if (bit === "1") fillRect(buffer, x + (index * 6 + column) * scale, y + rowIndex * scale, scale, scale, color);
            });
        });
    });
}

// Copies part of a texture onto a small sprite (alpha over).
function copyRegion(target, source, sx, sy, w, h, dx, dy, mirror) {
    if (!source) return;

    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const from = ((sy + y) * source.width + (sx + (mirror ? w - 1 - x : x))) * 4;
            const to = ((dy + y) * target.width + dx + x) * 4;
            const alpha = source.data[from + 3] / 255;

            if (alpha === 0) continue;

            for (let c = 0; c < 3; c++) target.data[to + c] = Math.round(source.data[from + c] * alpha + target.data[to + c] * (1 - alpha));
            target.data[to + 3] = Math.max(target.data[to + 3], source.data[from + 3]);
        }
    }
}

function skinSprite(skin) {
    const sprite = { width: 16, height: 32, data: new Uint8Array(16 * 32 * 4) };

    if (!skin || skin.width !== 64 || (skin.height !== 64 && skin.height !== 32)) {
        // No usable skin (default skins have none): a plain grey figure.
        const grey = { width: 1, height: 1, data: new Uint8Array([110, 110, 110, 255]) };
        [[4, 0, 8, 8], [4, 8, 8, 12], [0, 8, 4, 12], [12, 8, 4, 12], [4, 20, 4, 12], [8, 20, 4, 12]].forEach(([x, y, w, h]) => {
            for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) copyRegion(sprite, grey, 0, 0, 1, 1, x + i, y + j, false);
        });
        return sprite;
    }

    const legacy = skin.height === 32;

    copyRegion(sprite, skin, 4, 20, 4, 12, 4, 20, false);
    if (!legacy) copyRegion(sprite, skin, 4, 36, 4, 12, 4, 20, false);

    if (legacy) {
        copyRegion(sprite, skin, 4, 20, 4, 12, 8, 20, true);
    } else {
        copyRegion(sprite, skin, 20, 52, 4, 12, 8, 20, false);
        copyRegion(sprite, skin, 4, 52, 4, 12, 8, 20, false);
    }

    copyRegion(sprite, skin, 20, 20, 8, 12, 4, 8, false);
    if (!legacy) copyRegion(sprite, skin, 20, 36, 8, 12, 4, 8, false);

    copyRegion(sprite, skin, 44, 20, 4, 12, 0, 8, false);
    if (!legacy) copyRegion(sprite, skin, 44, 36, 4, 12, 0, 8, false);

    if (legacy) {
        copyRegion(sprite, skin, 44, 20, 4, 12, 12, 8, true);
    } else {
        copyRegion(sprite, skin, 36, 52, 4, 12, 12, 8, false);
        copyRegion(sprite, skin, 52, 52, 4, 12, 12, 8, false);
    }

    copyRegion(sprite, skin, 8, 8, 8, 8, 4, 0, false);
    copyRegion(sprite, skin, 40, 8, 8, 8, 4, 0, false);

    return sprite;
}

// The front of a cape: 10x16 pixels (bigger capes are sampled down).
function capeSprite(cape) {
    const sprite = { width: 10, height: 16, data: new Uint8Array(10 * 16 * 4) };
    const k = Math.max(1, Math.round(cape.width / 64));

    for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 10; x++) {
            const from = ((k + y * k) * cape.width + (k + x * k)) * 4;
            sprite.data.set(cape.data.subarray(from, from + 4), (y * 10 + x) * 4);
        }
    }

    return sprite;
}

// ---------- PNG writing ----------

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);

    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
    }

    return table;
})();

function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

function chunk(kind, data) {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    [...kind].forEach((char, index) => { out[4 + index] = char.charCodeAt(0); });
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
}

async function encodePng(rgb) {
    const raw = new Uint8Array((W * 3 + 1) * H);

    for (let y = 0; y < H; y++) raw.set(rgb.subarray(y * W * 3, (y + 1) * W * 3), y * (W * 3 + 1) + 1);

    const header = new Uint8Array(13);
    const view = new DataView(header.buffer);
    view.setUint32(0, W);
    view.setUint32(4, H);
    header[8] = 8; // bit depth
    header[9] = 2; // RGB

    const parts = [
        new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk("IHDR", header),
        chunk("IDAT", await deflate(raw)),
        chunk("IEND", new Uint8Array(0))
    ];

    const png = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
    let offset = 0;
    parts.forEach(part => { png.set(part, offset); offset += part.length; });
    return png;
}

// ---------- the card ----------

const TIER_COLORS = {
    Common: [150, 150, 150], Uncommon: [84, 190, 120], Rare: [80, 150, 255],
    Epic: [160, 110, 255], Legendary: [235, 180, 40], Mythic: [240, 100, 170]
};

export async function renderCard({ name, skinHash, equipped, capes, rarity }) {
    const buffer = new Uint8Array(W * H * 3);
    fillRect(buffer, 0, 0, W, H, BG);

    // Card with a flat border, like the website.
    fillRect(buffer, 20, 20, 920, 440, LINE);
    fillRect(buffer, 24, 24, 912, 432, CARD);

    const [skin, ...capeTextures] = await Promise.all([
        skinHash ? fetchTexture(skinHash) : Promise.resolve(null),
        ...capes.map(hash => fetchTexture(hash))
    ]);

    // Skin panel
    fillRect(buffer, 48, 48, 212, 384, LINE);
    fillRect(buffer, 50, 50, 208, 380, PANEL);
    drawSprite(buffer, skinSprite(skin), 74, 78, 10);

    // Name
    const left = 296;
    const scale = Math.max(3, Math.min(8, Math.floor((W - left - 48) / (Math.max(name.length, 1) * 6))));
    drawText(buffer, name, left, 64, scale, TEXT);

    // Capes
    const shown = capes.map((hash, index) => ({ hash, texture: capeTextures[index] })).filter(item => item.texture);
    let nextY = 64 + 7 * scale + 18;

    if (rarity && rarity.score > 0) {
        const rank = rarity.rank ? ` - RANK ${rarity.rank} OF ${rarity.of}` : "";
        drawText(buffer, `${rarity.tier} - ${rarity.score} PTS${rank}`, left, nextY, 3, TIER_COLORS[rarity.tier] || TEXT);
        nextY += 21 + 10;
    }

    const labelY = nextY + 14;
    drawText(buffer, shown.length ? `CAPES (${shown.length})` : "CAPES", left, labelY, 3, MUTED);

    const gridY = labelY + 21 + 18;

    if (!shown.length) {
        drawText(buffer, "NO CAPES TRACKED YET", left, gridY + 10, 4, MUTED);
    }

    shown.slice(0, 18).forEach((item, index) => {
        const column = index % 9;
        const row = Math.floor(index / 9);
        const x = left + column * 64;
        const y = gridY + row * 96;

        fillRect(buffer, x - 3, y - 3, 56, 86, LINE);
        fillRect(buffer, x - 1, y - 1, 52, 82, PANEL);
        drawSprite(buffer, capeSprite(item.texture), x, y, 5);

        // A small bar marks the cape the player is wearing now.
        if (item.hash === equipped) fillRect(buffer, x, y + 85, 50, 4, TEXT);
    });

    drawText(buffer, "CAPEMC", left, H - 76, 4, MUTED);

    return encodePng(buffer);
}
