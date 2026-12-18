// CapeMC API (Cloudflare Worker + D1 database)
//
//   GET /api/player/<name>   fetches the player's CURRENT profile from Mojang,
//                            saves any change (name / skin / cape), and returns
//                            the saved history.
//   GET /api/capes/stats     how many tracked players have worn each cape.
//
// The data always comes from Mojang on the server, never from the visitor,
// so nobody can send fake history.

import { renderCard } from "./cards.js";

const NAME_LOOKUPS = [
    name => `https://api.minecraftservices.com/minecraft/profile/lookup/name/${name}`,
    name => `https://api.mojang.com/users/profiles/minecraft/${name}`
];
const SESSION = "https://sessionserver.mojang.com/session/minecraft/profile";

export default {
    async fetch(request, env) {
        const url = new URL(request.url);

        if (url.pathname.startsWith("/api/")) {
            return handleApi(request, env, url);
        }

        // Shareable player links: the same website, plus tags that make
        // Discord and other apps show a card with the player's skin and capes.
        const shared = url.pathname.match(/^\/player\/([A-Za-z0-9_]{1,16})\/?$/);

        if (shared) {
            return playerPage(env, url, shared[1]);
        }

        // Everything else is the normal website.
        return env.ASSETS.fetch(request);
    }
};

function json(body, status = 200, headers = {}) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers }
    });
}

async function handleApi(request, env, url) {
    if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);

    const parts = url.pathname.split("/").filter(Boolean);

    try {
        if (parts[1] === "player" && parts[2]) {
            return await playerRoute(env, decodeURIComponent(parts[2]), url.origin);
        }

        if (parts[1] === "card" && parts[2]) {
            return await cardRoute(env, decodeURIComponent(parts[2]).replace(/\.png$/i, ""), url.origin);
        }

        if (parts[1] === "leaderboard") {
            return await leaderboardRoute(env, url.origin);
        }

        if (parts[1] === "capes" && parts[2] === "stats") {
            return await statsRoute(env);
        }

        if (parts[1] === "skins") {
            if (parts[2] === "random") return await randomSkinsRoute(env);
            if (parts[2]) return await skinDetailRoute(env, parts[2].toLowerCase());

            return await skinsRoute(env);
        }
    } catch (error) {
        return json({ error: "The lookup service is having problems." }, 502);
    }

    return json({ error: "Not found" }, 404);
}

// ---------- Mojang ----------

async function getJson(url) {
    try {
        const response = await fetch(url, { headers: { "user-agent": "CapeMC/1.0" } });

        if (response.status === 404) return { status: 404 };
        if (!response.ok) return { status: response.status };

        return { status: 200, data: await response.json() };
    } catch (error) {
        return { status: 0 };
    }
}

const hashOf = url => {
    const match = typeof url === "string" ? url.match(/\/texture\/([0-9a-f]+)/i) : null;
    return match ? match[1].toLowerCase() : null;
};

function fromSession(id, name, data) {
    const property = (data.properties || []).find(item => item.name === "textures");
    let textures = {};

    try {
        textures = JSON.parse(atob(property.value)).textures || {};
    } catch (error) {
        textures = {};
    }

    return {
        uuid: id.replace(/-/g, "").toLowerCase(),
        name: data.name || name,
        skinHash: hashOf(textures.SKIN?.url),
        capeHash: hashOf(textures.CAPE?.url)
    };
}

function fromMcApi(doc) {
    let textures = doc.decodedTexture?.textures;

    if (!textures && doc.textures?.value) {
        try {
            textures = JSON.parse(atob(doc.textures.value)).textures;
        } catch (error) {
            textures = null;
        }
    }

    return {
        uuid: String(doc.uuid).replace(/-/g, "").toLowerCase(),
        name: doc.name,
        skinHash: hashOf(textures?.SKIN?.url),
        capeHash: hashOf(textures?.CAPE?.url)
    };
}

// Returns a profile, null if the player doesn't exist, or throws if every
// source is down.
async function fetchProfile(name) {
    let id = null;
    let realName = name;
    let notFound = false;

    for (const build of NAME_LOOKUPS) {
        const result = await getJson(build(encodeURIComponent(name)));

        if (result.status === 200 && result.data && result.data.id) {
            id = result.data.id;
            realName = result.data.name || name;
            break;
        }

        if (result.status === 404) notFound = true;
    }

    if (id) {
        const session = await getJson(`${SESSION}/${id}`);

        if (session.status === 200 && session.data) return fromSession(id, realName, session.data);
    }

    if (!id && notFound) return null;

    // Mojang is busy or rate limiting: use mc-api.io as a backup.
    const backup = await getJson(`https://mc-api.io/profile/${encodeURIComponent(name)}/JAVA`);

    if (backup.status === 200 && backup.data && backup.data.uuid) return fromMcApi(backup.data);
    if (backup.status === 404 || backup.status === 400) return null;

    throw new Error("All sources are unavailable");
}

// A one-minute memory so a busy player isn't re-fetched constantly.
async function cachedProfile(name) {
    const key = new Request(`https://capemc-cache.invalid/profile/${name.toLowerCase()}`);
    const hit = await caches.default.match(key);

    if (hit) return hit.json();

    const profile = await fetchProfile(name);

    await caches.default.put(key, new Response(JSON.stringify(profile), {
        headers: { "cache-control": "max-age=60" }
    }));

    return profile;
}

// ---------- laby.net (older names, best effort) ----------
// Laby keeps name history from years back. If its API doesn't answer (or
// blocks this request) we just return an empty list and carry on.
async function labyNames(uuid) {
    try {
        const dashed = uuid.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
        const response = await fetch(`https://laby.net/api/v3/user/${dashed}/profile`, {
            headers: { "user-agent": "CapeMC/1.0", accept: "application/json" },
            signal: AbortSignal.timeout(4000)
        });

        if (!response.ok) return [];

        const data = await response.json();

        return (Array.isArray(data.name_history) ? data.name_history : [])
            .filter(entry => entry && typeof entry.name === "string")
            .map(entry => ({
                name: entry.name,
                changed_at: entry.changed_at ? (Date.parse(entry.changed_at) || null) : null,
                accurate: entry.accurate !== false
            }));
    } catch (error) {
        return [];
    }
}

// ---------- Database ----------

async function record(env, profile) {
    const now = Date.now();
    const db = env.DB;

    const statements = [
        db.prepare(
            "INSERT INTO players (uuid, name, first_seen, last_seen) VALUES (?, ?, ?, ?) " +
            "ON CONFLICT(uuid) DO UPDATE SET name = excluded.name, last_seen = excluded.last_seen"
        ).bind(profile.uuid, profile.name, now, now),
        db.prepare("INSERT OR IGNORE INTO name_history (uuid, name, seen_at) VALUES (?, ?, ?)")
            .bind(profile.uuid, profile.name, now)
    ];

    if (profile.capeHash) {
        statements.push(db.prepare(
            "INSERT INTO cape_history (uuid, cape_hash, first_seen, last_seen) VALUES (?, ?, ?, ?) " +
            "ON CONFLICT(uuid, cape_hash) DO UPDATE SET last_seen = excluded.last_seen"
        ).bind(profile.uuid, profile.capeHash, now, now));
    }

    if (profile.skinHash) {
        statements.push(db.prepare(
            "INSERT INTO skin_history (uuid, skin_hash, first_seen, last_seen) VALUES (?, ?, ?, ?) " +
            "ON CONFLICT(uuid, skin_hash) DO UPDATE SET last_seen = excluded.last_seen"
        ).bind(profile.uuid, profile.skinHash, now, now));
    }

    await db.batch(statements);
}

async function readHistory(env, profile) {
    const db = env.DB;

    const [player, names, capes, skins] = await Promise.all([
        db.prepare("SELECT first_seen FROM players WHERE uuid = ?").bind(profile.uuid).first(),
        db.prepare("SELECT name, seen_at FROM name_history WHERE uuid = ? ORDER BY seen_at DESC LIMIT 50").bind(profile.uuid).all(),
        db.prepare("SELECT cape_hash, first_seen, last_seen FROM cape_history WHERE uuid = ? ORDER BY last_seen DESC LIMIT 50").bind(profile.uuid).all(),
        db.prepare("SELECT skin_hash, first_seen, last_seen FROM skin_history WHERE uuid = ? ORDER BY last_seen DESC LIMIT 50").bind(profile.uuid).all()
    ]);

    return {
        uuid: profile.uuid,
        name: profile.name,
        skinHash: profile.skinHash,
        capeHash: profile.capeHash,
        trackedSince: player ? player.first_seen : null,
        names: names.results || [],
        capes: capes.results || [],
        skins: skins.results || []
    };
}

async function playerRoute(env, name, origin) {
    if (!/^[A-Za-z0-9_]{1,16}$/.test(name)) return json({ error: "Invalid name" }, 400);

    const profile = await cachedProfile(name);

    if (!profile) return json({ error: "Player not found" }, 404);

    const [history, laby] = await Promise.all([
        record(env, profile).then(() => readHistory(env, profile)),
        labyNames(profile.uuid)
    ]);

    history.labyNames = laby;
    history.rarity = await rarityOf(env, origin, profile.uuid, history.capes.map(entry => entry.cape_hash));

    return json(history);
}

async function statsRoute(env) {
    const [rows, total] = await Promise.all([
        env.DB.prepare("SELECT cape_hash, COUNT(DISTINCT uuid) AS owners FROM cape_history GROUP BY cape_hash ORDER BY owners DESC").all(),
        env.DB.prepare("SELECT COUNT(*) AS players FROM players").first()
    ]);

    const owners = {};
    (rows.results || []).forEach(row => { owners[row.cape_hash] = row.owners; });

    return json({ owners, players: total ? total.players : 0 }, 200, { "cache-control": "public, max-age=300" });
}

// Skins: how many tracked players have worn each one.
async function skinsRoute(env) {
    const [popular, latest] = await Promise.all([
        env.DB.prepare(
            "SELECT skin_hash, COUNT(DISTINCT uuid) AS players FROM skin_history " +
            "GROUP BY skin_hash ORDER BY players DESC, MAX(last_seen) DESC LIMIT 12"
        ).all(),
        env.DB.prepare(
            "SELECT skin_hash, COUNT(DISTINCT uuid) AS players, MIN(first_seen) AS first_seen FROM skin_history " +
            "GROUP BY skin_hash ORDER BY first_seen DESC LIMIT 12"
        ).all()
    ]);

    return json(
        { popular: popular.results || [], latest: latest.results || [] },
        200,
        { "cache-control": "public, max-age=60" }
    );
}

async function randomSkinsRoute(env) {
    const rows = await env.DB.prepare(
        "SELECT skin_hash, COUNT(DISTINCT uuid) AS players FROM skin_history " +
        "GROUP BY skin_hash ORDER BY RANDOM() LIMIT 6"
    ).all();

    return json({ skins: rows.results || [] });
}

// One skin: how many tracked players have worn it, and who.
async function skinDetailRoute(env, hash) {
    if (!/^[0-9a-f]{16,64}$/.test(hash)) return json({ error: "Invalid skin" }, 400);

    const [summary, wearers] = await Promise.all([
        env.DB.prepare(
            "SELECT COUNT(DISTINCT uuid) AS players, MIN(first_seen) AS first_seen, MAX(last_seen) AS last_seen " +
            "FROM skin_history WHERE skin_hash = ?"
        ).bind(hash).first(),
        env.DB.prepare(
            "SELECT p.uuid AS uuid, p.name AS name, s.first_seen AS first_seen, s.last_seen AS last_seen " +
            "FROM skin_history s JOIN players p ON p.uuid = s.uuid WHERE s.skin_hash = ? " +
            "ORDER BY s.last_seen DESC LIMIT 50"
        ).bind(hash).all()
    ]);

    return json({
        hash,
        players: summary ? summary.players : 0,
        first_seen: summary ? summary.first_seen : null,
        last_seen: summary ? summary.last_seen : null,
        wearers: wearers.results || []
    }, 200, { "cache-control": "public, max-age=60" });
}

// ---------- Account rarity ----------
// Every cape has a rarity tier in capes.json. An account's score is the sum of
// the points of the capes CapeMC has seen on it. Capes that aren't matched to
// the archive yet (no "hash") count as common.

// Starting estimates of how hard each cape is to get, matched by name. They are my
// guesses, not official numbers. Set "rarity" on a cape (in the admin page) to override one.
const DEFAULT_RARITY = {
    "15thanniversarycape": "common",
    "auroracape": "rare",
    "baconcape": "uncommon",
    "birthdaycape": "rare",
    "buildercape": "uncommon",
    "cheapsh0tscape": "mythic",
    "cherryblossomcape": "uncommon",
    "chinesetranslatorcape": "epic",
    "christmascape": "uncommon",
    "classicmojangcape": "mythic",
    "cobaltcape": "epic",
    "commoncape": "common",
    "coppercape": "uncommon",
    "craftercape": "epic",
    "dbcape": "mythic",
    "followerscape": "uncommon",
    "founderscape": "rare",
    "herocape": "rare",
    "homecape": "uncommon",
    "mcc15thyearcape": "rare",
    "menacecape": "uncommon",
    "migratorcape": "common",
    "millionthcustomercape": "mythic",
    "minecon2011cape": "legendary",
    "minecon2012cape": "legendary",
    "minecon2013cape": "legendary",
    "minecon2015cape": "legendary",
    "minecon2016cape": "legendary",
    "minecraftexperiencecape": "epic",
    "moderatorcape": "legendary",
    "mojangcape": "mythic",
    "mojangofficecape": "uncommon",
    "mojangstudioscape": "epic",
    "moonlighttrailcape": "epic",
    "pancape": "common",
    "prismarinecape": "epic",
    "progresspridecape": "uncommon",
    "purpleheartcape": "uncommon",
    "realmsmapmakercape": "legendary",
    "scrollscape": "mythic",
    "scrollschampioncape": "mythic",
    "snowmancape": "mythic",
    "spadecape": "epic",
    "translatorcape": "epic",
    "turtlecape": "rare",
    "twistedcape": "rare",
    "twitchcape": "uncommon",
    "vanillacape": "uncommon",
    "yearncape": "uncommon",
    "zombiehorsecape": "uncommon"
};

const normName = name => String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "");

const TIER_POINTS = { common: 1, uncommon: 3, rare: 10, epic: 25, legendary: 60, mythic: 150 };
const ACCOUNT_TIERS = [[300, "Mythic"], [120, "Legendary"], [50, "Epic"], [15, "Rare"], [5, "Uncommon"], [1, "Common"]];

const tierFor = score => (ACCOUNT_TIERS.find(([min]) => score >= min) || [0, "Unranked"])[1];

let rarityCache = { time: 0, byHash: new Map() };
let boardCache = { time: 0, board: [] };

async function rarityTable(env, origin) {
    if (Date.now() - rarityCache.time < 300000) return rarityCache.byHash;

    const byHash = new Map();

    try {
        const response = await env.ASSETS.fetch(new Request(`${origin}/capes.json`));

        if (response.ok) {
            const data = await response.json();
            (data.capes || []).forEach(cape => {
                if (cape.hash) byHash.set(cape.hash, TIER_POINTS[cape.rarity || DEFAULT_RARITY[normName(cape.name)]] ?? 1);
            });
        }
    } catch (error) {
        // No table: every cape counts as common.
    }

    rarityCache = { time: Date.now(), byHash };
    return byHash;
}

const scoreOf = (hashes, table) => [...new Set(hashes)].reduce((total, hash) => total + (table.get(hash) ?? 1), 0);

async function getBoard(env, origin) {
    if (Date.now() - boardCache.time < 120000) return boardCache.board;

    const table = await rarityTable(env, origin);
    const rows = await env.DB.prepare(
        "SELECT p.uuid AS uuid, p.name AS name, c.cape_hash AS hash FROM cape_history c JOIN players p ON p.uuid = c.uuid"
    ).all();

    const players = new Map();

    (rows.results || []).forEach(row => {
        const entry = players.get(row.uuid) || { uuid: row.uuid, name: row.name, hashes: [] };
        entry.hashes.push(row.hash);
        players.set(row.uuid, entry);
    });

    const board = [...players.values()]
        .map(entry => ({ uuid: entry.uuid, name: entry.name, capes: new Set(entry.hashes).size, score: scoreOf(entry.hashes, table) }))
        .sort((a, b) => b.score - a.score || b.capes - a.capes || a.name.localeCompare(b.name));

    board.forEach(entry => { entry.tier = tierFor(entry.score); });

    boardCache = { time: Date.now(), board };
    return board;
}

async function rarityOf(env, origin, uuid, hashes) {
    try {
        const table = await rarityTable(env, origin);
        const score = scoreOf(hashes, table);
        const board = (await getBoard(env, origin)).filter(entry => entry.uuid !== uuid);
        const ahead = board.filter(entry => entry.score > score).length;

        return {
            score,
            capes: new Set(hashes).size,
            tier: tierFor(score),
            rank: score > 0 ? ahead + 1 : null,
            of: board.length + (score > 0 ? 1 : 0)
        };
    } catch (error) {
        return { score: 0, capes: 0, tier: "Unranked", rank: null, of: 0 };
    }
}

async function leaderboardRoute(env, origin) {
    const board = await getBoard(env, origin);

    return json({ players: board.slice(0, 20), total: board.length }, 200, { "cache-control": "public, max-age=120" });
}

// ---------- Share card + player page ----------

async function cardRoute(env, name, origin) {
    if (!/^[A-Za-z0-9_]{1,16}$/.test(name)) return json({ error: "Invalid name" }, 400);

    let profile;

    try {
        profile = await cachedProfile(name);
    } catch (error) {
        return json({ error: "The lookup service is having problems." }, 502);
    }

    if (!profile) return json({ error: "Player not found" }, 404);

    const capes = [];

    if (profile.capeHash) capes.push(profile.capeHash);

    try {
        const rows = await env.DB.prepare(
            "SELECT cape_hash FROM cape_history WHERE uuid = ? ORDER BY last_seen DESC LIMIT 18"
        ).bind(profile.uuid).all();

        (rows.results || []).forEach(row => { if (!capes.includes(row.cape_hash)) capes.push(row.cape_hash); });
    } catch (error) {
        // No database: the card still shows the current cape.
    }

    const rarity = await rarityOf(env, origin, profile.uuid, capes);

    const png = await renderCard({
        name: profile.name,
        skinHash: profile.skinHash,
        equipped: profile.capeHash,
        capes: capes.slice(0, 18),
        rarity
    });

    return new Response(png, { headers: { "content-type": "image/png", "cache-control": "public, max-age=600" } });
}

// The normal website with this player's details in the page's share tags.
async function playerPage(env, url, name) {
    const page = await env.ASSETS.fetch(new Request(`${url.origin}/`));
    const title = `${name} — CapeMC`;
    const description = `Capes, skins and name history for ${name} on CapeMC.`;
    const image = `${url.origin}/api/card/${name}.png`;
    const link = `${url.origin}/player/${name}`;

    const response = new HTMLRewriter()
        .on("title", { element(element) { element.setInnerContent(title); } })
        .on('meta[property="og:title"]', { element(element) { element.setAttribute("content", title); } })
        .on('meta[property="og:description"]', { element(element) { element.setAttribute("content", description); } })
        .on('meta[name="description"]', { element(element) { element.setAttribute("content", description); } })
        .on('meta[name="twitter:card"]', { element(element) { element.setAttribute("content", "summary_large_image"); } })
        .on("head", {
            element(element) {
                // The page is opened from /player/<name>, so files are found from the root.
                element.prepend('<base href="/">', { html: true });
                element.append(
                    `<meta property="og:image" content="${image}">` +
                    '<meta property="og:image:width" content="960">' +
                    '<meta property="og:image:height" content="480">' +
                    `<meta property="og:url" content="${link}">` +
                    `<meta name="twitter:image" content="${image}">`,
                    { html: true }
                );
            }
        })
        .transform(page);

    const headers = new Headers(response.headers);
    headers.set("cache-control", "public, max-age=60");

    return new Response(response.body, { status: 200, headers });
}
