import express from "express";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import QRCode from "qrcode";
import { Server } from "socket.io";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

try {
  // Optional local settings such as YOUTUBE_API_KEY. The file is gitignored.
  process.loadEnvFile(path.join(__dirname, ".env"));
} catch {
  // No .env file (or a Node.js without loadEnvFile): use the real environment as is.
}

const port = Number(process.env.PORT || 4242);
const youtubeApiKey = process.env.YOUTUBE_API_KEY || "";
const youtubeApiBase = "https://www.googleapis.com/youtube/v3";
const maxDownloadBytes = 60 * 1024 * 1024;
const tooLargeMessage = "This audio file is larger than the 60 MB party download limit.";

// Passes bytes through and fails with code TOO_LARGE once more than maxBytes have gone by.
function byteLimit(maxBytes) {
  let seen = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      seen += chunk.length;
      if (seen > maxBytes) {
        callback(Object.assign(new Error("Download is over the size limit."), { code: "TOO_LARGE" }));
        return;
      }
      callback(null, chunk);
    },
  });
}
const openAudioFilter = [
  "mediatype:audio",
  "(collection:opensource_audio OR collection:netlabels OR collection:etree)",
  "NOT collection:stream_only",
].join(" AND ");
const loopbackAddresses = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const publicDir = path.join(__dirname, "public");
const downloadsDir = path.join(__dirname, "music-downloads");
const libraryFile = path.join(__dirname, ".music-library.json");
const sessionFile = path.join(__dirname, ".party-session.json");
// Three secrets, one in each QR link:
// - DJ remote (full control) and Friends (add songs in turns) are your crew's codes. They're kept in
//   a gitignored file, so a remote saved to a phone's home screen stays paired across restarts, and
//   New DJ code / New friends code on the booth replaces them.
// - Guests (vote and ask for songs) get a new code on every start.
const savedCodes = await loadCodes();
let sessionCode = savedCodes.djCode;
let friendCode = savedCodes.friendCode;
const guestCode = crypto.randomBytes(6).toString("base64url");
// What one phone may send a minute, by kind: votes (taking one back counts too), guests' song
// requests, friends' picks, and friends' YouTube searches (each costs 100 of the key's 10,000
// daily quota units).
const phoneLimits = { vote: 30, request: 3, pick: 12, search: 6 };
const phoneActivity = new Map();
// The booth's latest list of guests' song requests, for DJ phones that connect later.
let latestRequests = [];
// Only one booth plays. A second booth window (another browser, or the same one twice) would play
// every song again and split the phones' commands, so the others wait on standby until someone
// moves the booth to them. This is the socket id of the one that plays.
let activeBoothId = null;

await fs.promises.mkdir(downloadsDir, { recursive: true });

let partyState = {
  connectedDisplays: 0,
  connectedRemotes: 0,
  connectedGuests: 0,
  connectedFriends: 0,
  playlist: [],
  currentTrackId: null,
  currentTime: 0,
  duration: 0,
  playing: false,
  energy: 52,
  crossfade: 5,
  autoDj: true,
  visualStyle: "spectrum",
  hypeUntil: 0,
  message: "Waiting for music on the Mac",
};

function newCode() {
  return crypto.randomBytes(6).toString("base64url");
}

// The saved crew codes, making any that are missing or unreadable.
async function loadCodes() {
  let saved = {};
  try {
    saved = JSON.parse(await fs.promises.readFile(sessionFile, "utf8"));
  } catch {
    // No saved codes yet, or an unreadable file: make new ones.
  }
  const valid = (code) => /^[A-Za-z0-9_-]{8}$/.test(code || "");
  const codes = {
    djCode: valid(saved.djCode) ? saved.djCode : newCode(),
    friendCode: valid(saved.friendCode) ? saved.friendCode : newCode(),
  };
  if (codes.djCode !== saved.djCode || codes.friendCode !== saved.friendCode) await saveCodes(codes);
  return codes;
}

async function saveCodes(codes) {
  await fs.promises.writeFile(sessionFile, `${JSON.stringify(codes, null, 2)}\n`, { mode: 0o600 });
}

function getLanAddress() {
  const interfaces = os.networkInterfaces();

  for (const items of Object.values(interfaces)) {
    for (const item of items || []) {
      if (item.family === "IPv4" && !item.internal) {
        return item.address;
      }
    }
  }

  return "localhost";
}

function baseUrl(req) {
  const forwardedHost = req.headers["x-forwarded-host"];
  const host = Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost || req.headers.host;
  const proto = req.headers["x-forwarded-proto"] || req.protocol || "http";
  return `${proto}://${host}`;
}

function remoteBaseUrl(req) {
  const origin = baseUrl(req);
  const host = req.headers.host || "";
  const isLocalhost = host.startsWith("localhost") || host.startsWith("127.0.0.1");

  if (!isLocalhost) return origin;

  const lanAddress = getLanAddress();
  const portPart = host.includes(":") ? `:${host.split(":").at(-1)}` : "";
  return `http://${lanAddress}${portPart}`;
}

function hostName(hostHeader) {
  try {
    return new URL(`http://${hostHeader}`).hostname.toLowerCase();
  } catch {
    return "";
  }
}

// Browsers send Origin on cross-site requests and on every WebSocket handshake.
function isSameOrigin(headers) {
  if (!headers.origin) return true;
  try {
    return new URL(headers.origin).host === headers.host;
  } catch {
    return false;
  }
}

// The booth is a browser on this Mac at localhost. Checking the Host header as well as the
// address stops a DNS-rebinding web page from posing as the booth.
function isBooth(address, headers) {
  return loopbackAddresses.has(address) && loopbackHosts.has(hostName(headers.host)) && isSameOrigin(headers);
}

function codeMatches(code, expectedCode) {
  const given = Buffer.from(String(code || ""));
  const expected = Buffer.from(expectedCode);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

function isPairedRemote(code, headers) {
  return codeMatches(code, sessionCode) && isSameOrigin(headers);
}

function isGuest(code, headers) {
  return codeMatches(code, guestCode) && isSameOrigin(headers);
}

function isFriend(code, headers) {
  return codeMatches(code, friendCode) && isSameOrigin(headers);
}

// A friend's id for turns: stable per phone, but not its network address, which other phones see.
function friendIdFor(address) {
  return crypto.createHash("sha256").update(`${friendCode} ${address}`).digest("base64url").slice(0, 10);
}

function requireBooth(req, res, next) {
  if (isBooth(req.socket.remoteAddress, req.headers)) {
    next();
    return;
  }
  res.status(403).json({ error: "This only works on the Mac running the booth." });
}

// YouTube search: the booth, DJ phones, and friends, who get a few searches a minute each so four
// phones can't use up the API key's daily quota.
function requireSearcher(req, res, next) {
  const code = req.get("x-party-session");
  if (isBooth(req.socket.remoteAddress, req.headers) || isPairedRemote(code, req.headers)) {
    next();
    return;
  }
  if (isFriend(code, req.headers)) {
    if (allowPhoneAction(req.socket.remoteAddress, "search")) next();
    else res.status(429).json({ error: "That's a lot of searches. Wait a minute, then search again." });
    return;
  }
  res.status(403).json({ error: "This link can't search. Scan the QR code on the Mac again." });
}

function requirePairing(req, res, next) {
  if (isBooth(req.socket.remoteAddress, req.headers) || isPairedRemote(req.get("x-party-session"), req.headers)) {
    next();
    return;
  }
  res.status(403).json({ error: "This remote link is out of date. Scan the QR code on the Mac again." });
}

function openAudioSearchUrl(clause, rows) {
  const url = new URL("https://archive.org/advancedsearch.php");
  // Parentheses keep words like OR in the clause from escaping the collection filter.
  url.searchParams.set("q", `(${clause}) AND ${openAudioFilter}`);
  ["identifier", "title", "creator", "date", "licenseurl", "downloads"].forEach((field) => {
    url.searchParams.append("fl[]", field);
  });
  url.searchParams.append("sort[]", "downloads desc");
  url.searchParams.set("rows", String(rows));
  url.searchParams.set("page", "1");
  url.searchParams.set("output", "json");
  return url;
}

async function isOpenAudioItem(identifier) {
  const response = await fetch(openAudioSearchUrl(`identifier:"${identifier}"`, 1), {
    headers: { "User-Agent": "PartyDJBooth/1.0 local music download" },
    signal: AbortSignal.timeout(12000),
  });

  if (!response.ok) throw new Error(`Collection check failed: ${response.status}`);

  const data = await response.json();
  return Number(data.response?.numFound || 0) > 0;
}

function isoDurationSeconds(value) {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(value || ""));
  if (!match) return 0;
  const [, days, hours, minutes, seconds] = match.map((part) => Number(part || 0));
  return days * 86400 + hours * 3600 + minutes * 60 + seconds;
}

function youtubeError(status, message) {
  return Object.assign(new Error(message), { status });
}

async function youtubeGet(endpoint, params) {
  const url = new URL(`${youtubeApiBase}/${endpoint}`);
  Object.entries({ ...params, key: youtubeApiKey }).forEach(([name, value]) => {
    url.searchParams.set(name, value);
  });

  const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
  const data = await response.json().catch(() => ({}));
  if (response.ok) return data;

  const reason = data.error?.errors?.[0]?.reason || "";
  const message = data.error?.message || "";
  if (/quotaExceeded|dailyLimitExceeded/.test(reason)) {
    throw youtubeError(429, "YouTube's daily search limit for this API key is used up. It resets at midnight Pacific time.");
  }
  if (reason === "keyInvalid" || /API key not valid/i.test(message)) {
    throw youtubeError(503, "The YouTube API key isn't valid. Check YOUTUBE_API_KEY in the .env file.");
  }
  if (reason === "accessNotConfigured" || /has not been used|is disabled/i.test(message)) {
    throw youtubeError(503, "YouTube Data API v3 isn't enabled for this API key's Google Cloud project.");
  }
  if (reason === "playlistNotFound" || response.status === 404) {
    throw youtubeError(404, "Couldn't find that playlist. It may be private, or a YouTube Mix, which can't be imported.");
  }
  throw youtubeError(502, `YouTube search failed (${response.status}).`);
}

// Lengths, titles, and thumbnails for up to 50 video IDs at a time (videos.list, 1 quota unit per
// call), in the order given. Drops live streams (no length, so Auto DJ can't plan around them) and
// videos whose owners block playing them outside YouTube.
async function videoDetails(ids) {
  const byId = new Map();
  for (let start = 0; start < ids.length; start += 50) {
    const batch = ids.slice(start, start + 50);
    const videos = await youtubeGet("videos", { part: "snippet,contentDetails,status", id: batch.join(",") });
    (videos.items || []).forEach((item) => byId.set(item.id, item));
  }

  return ids
    .map((id) => byId.get(id))
    .filter((item) => item && item.status?.embeddable !== false)
    .map((item) => ({
      videoId: item.id,
      title: item.snippet?.title || "YouTube video",
      channel: item.snippet?.channelTitle || "YouTube",
      duration: isoDurationSeconds(item.contentDetails?.duration),
      thumbnail: item.snippet?.thumbnails?.medium?.url || item.snippet?.thumbnails?.default?.url || "",
      url: `https://www.youtube.com/watch?v=${item.id}`,
    }))
    .filter((video) => video.duration > 0);
}

function sendYoutubeError(res, error) {
  res.status(error.status || 502).json({
    error: error.status ? error.message : "YouTube is unavailable right now. Check the internet connection and try again.",
    detail: error.message,
  });
}

function cleanSearchTerm(value) {
  return String(value || "")
    .replace(/[^\p{L}\p{N}\s.'&-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 90);
}

function cleanIdentifier(value) {
  return String(value || "")
    .replace(/[^a-z0-9_.-]/gi, "")
    .slice(0, 120);
}

function firstValue(value, fallback = "") {
  if (Array.isArray(value)) return value[0] || fallback;
  return value || fallback;
}

function sanitizeFileName(value) {
  return String(value || "track")
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-z0-9._ -]/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 90) || "track";
}

function encodeArchivePath(name) {
  return String(name)
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function isPlayableAudioFile(file = {}) {
  const text = `${file.name || ""} ${file.format || ""}`.toLowerCase();
  return /\.(mp3|m4a|aac|wav|ogg|flac)$/i.test(file.name || "") ||
    /vbr mp3|mp3|ogg vorbis|flac|wave|aac|m4a/.test(text);
}

function chooseAudioFile(files = []) {
  const playable = files
    .filter(isPlayableAudioFile)
    .filter((file) => Number(file.size || 0) > 0 && Number(file.size || 0) <= maxDownloadBytes)
    .filter((file) => !/(sample|preview|spectrogram|metadata)/i.test(file.name || ""));

  const preferred = playable.sort((a, b) => {
    const aName = `${a.format || ""} ${a.name || ""}`.toLowerCase();
    const bName = `${b.format || ""} ${b.name || ""}`.toLowerCase();
    const aScore = aName.includes("mp3") ? 0 : aName.includes("m4a") ? 1 : 2;
    const bScore = bName.includes("mp3") ? 0 : bName.includes("m4a") ? 1 : 2;
    return aScore - bScore || Number(a.size || 0) - Number(b.size || 0);
  });

  return preferred[0] || null;
}

async function readLibrary() {
  try {
    const raw = await fs.promises.readFile(libraryFile, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed.tracks) ? parsed.tracks : [];
  } catch {
    return [];
  }
}

async function writeLibrary(tracks) {
  await fs.promises.writeFile(libraryFile, JSON.stringify({ tracks }, null, 2));
}

async function upsertLibraryTrack(track) {
  const tracks = await readLibrary();
  const nextTracks = tracks.filter((item) => item.key !== track.key);
  nextTracks.unshift(track);
  await writeLibrary(nextTracks);
}

async function downloadableLibraryTracks() {
  const tracks = await readLibrary();
  const existing = [];

  for (const track of tracks) {
    const filePath = path.join(downloadsDir, track.fileName || "");
    try {
      await fs.promises.access(filePath, fs.constants.R_OK);
      existing.push(track);
    } catch {
      // Ignore stale manifest entries.
    }
  }

  return existing;
}

app.use(express.static(publicDir, {
  extensions: ["html"],
  maxAge: 0,
  setHeaders(res) {
    res.setHeader("Cache-Control", "no-cache");
  },
}));
app.use(express.json({ limit: "1mb" }));
app.use("/music", requireBooth, express.static(downloadsDir, {
  maxAge: "1d",
  setHeaders(res) {
    res.setHeader("Accept-Ranges", "bytes");
  },
}));

function qrCode(url) {
  return QRCode.toDataURL(url, {
    margin: 1,
    width: 360,
    color: {
      dark: "#111111",
      light: "#f7fff7",
    },
  });
}

app.get("/api/session", requireBooth, async (req, res) => {
  const origin = baseUrl(req);
  const remoteUrl = `${remoteBaseUrl(req)}/?remote=1&session=${sessionCode}`;
  const friendUrl = `${remoteBaseUrl(req)}/?friend=1&session=${friendCode}`;
  const guestUrl = `${remoteBaseUrl(req)}/?guest=1&session=${guestCode}`;

  res.json({
    sessionCode,
    localDisplayUrl: origin,
    localRemoteUrl: remoteUrl,
    qrDataUrl: await qrCode(remoteUrl),
    friendUrl,
    friendQrDataUrl: await qrCode(friendUrl),
    guestUrl,
    guestQrDataUrl: await qrCode(guestUrl),
    youtubeSearch: Boolean(youtubeApiKey),
    state: partyState,
  });
});

// A new DJ (or friends) code signs out every phone using the old one, including home-screen
// remotes. They're disconnected now rather than at their next reconnect, and the QR code on the
// booth shows the new code.
app.post("/api/session/new-code", requireBooth, async (req, res) => {
  const which = req.body?.which === "friend" ? "friend" : "dj";
  if (which === "friend") friendCode = newCode();
  else sessionCode = newCode();
  await saveCodes({ djCode: sessionCode, friendCode });
  io.in(which === "friend" ? "friends" : "remotes").disconnectSockets(true);
  res.json({ ok: true, which });
});

// The phone app's manifest. A phone links it with its own role and code, and the start_url carries
// them, so the home-screen icon opens the remote already paired. The code is only echoed back.
app.get("/manifest.webmanifest", (req, res) => {
  const session = String(req.query.session || "");
  const role = /^[A-Za-z0-9_-]{1,64}$/.test(session) ? ["remote", "friend", "guest"].find((name) => name in req.query) : null;
  const names = {
    remote: ["Party DJ Remote", "DJ Remote"],
    friend: ["Party DJ Friend", "DJ Friend"],
    guest: ["Party DJ Guest", "Party Guest"],
  }[role] || ["Party DJ Booth", "DJ Booth"];

  res.type("application/manifest+json").json({
    id: role ? `/?${role}=1` : "/",
    name: names[0],
    short_name: names[1],
    start_url: role ? `/?${role}=1&session=${session}` : "/",
    scope: "/",
    display: "standalone",
    background_color: "#050505",
    theme_color: "#050505",
    icons: [192, 512].map((size) => ({
      src: `/icon-${size}.png`,
      sizes: `${size}x${size}`,
      type: "image/png",
      purpose: "any maskable",
    })),
  });
});

app.get("/api/downloads", requireBooth, async (req, res) => {
  res.json({ tracks: await downloadableLibraryTracks() });
});

app.get("/api/search", requirePairing, async (req, res) => {
  const query = cleanSearchTerm(req.query.q);

  if (query.length < 2) {
    res.status(400).json({ error: "Search needs at least two characters." });
    return;
  }

  try {
    const response = await fetch(openAudioSearchUrl(query, 10), {
      headers: { "User-Agent": "PartyDJBooth/1.0 local music search" },
      signal: AbortSignal.timeout(12000),
    });

    if (!response.ok) throw new Error(`Internet Archive search failed: ${response.status}`);

    const data = await response.json();
    const results = (data.response?.docs || []).map((item) => ({
      identifier: item.identifier,
      title: item.title || item.identifier,
      artist: item.creator || "Internet Archive",
      date: item.date || "",
      licenseUrl: item.licenseurl || "",
      downloads: Number(item.downloads || 0),
      sourceUrl: `https://archive.org/details/${item.identifier}`,
    }));

    res.json({ query, results });
  } catch (error) {
    res.status(502).json({
      error: "Search is unavailable right now. Check the internet connection and try again.",
      detail: error.message,
    });
  }
});

// YouTube is search and play only: videos stream through YouTube's own player on the booth,
// and nothing from YouTube is ever downloaded.
app.get("/api/youtube/search", requireSearcher, async (req, res) => {
  if (!youtubeApiKey) {
    res.status(503).json({ error: "YouTube search isn't set up yet. Add YOUTUBE_API_KEY to the .env file and restart the server." });
    return;
  }

  const query = cleanSearchTerm(req.query.q);

  if (query.length < 2) {
    res.status(400).json({ error: "Search needs at least two characters." });
    return;
  }

  try {
    const search = await youtubeGet("search", {
      part: "snippet",
      type: "video",
      videoEmbeddable: "true",
      maxResults: "10",
      q: query,
    });
    const ids = (search.items || []).map((item) => item.id?.videoId).filter(Boolean);

    if (!ids.length) {
      res.json({ query, results: [] });
      return;
    }

    // search.list has no durations, which Auto DJ needs; videos.list adds them.
    res.json({ query, results: await videoDetails(ids) });
  } catch (error) {
    sendYoutubeError(res, error);
  }
});

// Import a YouTube playlist (up to 100 videos): 2 quota units per 50 videos, versus 100 per search.
app.get("/api/youtube/playlist", requirePairing, async (req, res) => {
  if (!youtubeApiKey) {
    res.status(503).json({ error: "YouTube isn't set up yet. Add YOUTUBE_API_KEY to the .env file and restart the server." });
    return;
  }

  const playlistId = String(req.query.list || "");
  if (!/^[A-Za-z0-9_-]{10,64}$/.test(playlistId)) {
    res.status(400).json({ error: "That doesn't look like a YouTube playlist link." });
    return;
  }

  try {
    const ids = [];
    let pageToken = "";
    do {
      const page = await youtubeGet("playlistItems", {
        part: "contentDetails",
        playlistId,
        maxResults: "50",
        ...(pageToken ? { pageToken } : {}),
      });
      ids.push(...(page.items || []).map((item) => item.contentDetails?.videoId).filter(Boolean));
      pageToken = page.nextPageToken || "";
    } while (pageToken && ids.length < 100);

    res.json({ query: playlistId, results: await videoDetails(ids.slice(0, 100)) });
  } catch (error) {
    sendYoutubeError(res, error);
  }
});

app.post("/api/download", requirePairing, async (req, res) => {
  const identifier = cleanIdentifier(req.body?.identifier);

  if (!identifier) {
    res.status(400).json({ error: "Missing download identifier." });
    return;
  }

  try {
    // Only download what search can return: open audio collections, nothing stream-only.
    if (!(await isOpenAudioItem(identifier))) {
      res.status(403).json({ error: "This item is not in the open audio collections, so it can't be downloaded." });
      return;
    }

    const metadataResponse = await fetch(`https://archive.org/metadata/${encodeURIComponent(identifier)}`, {
      headers: { "User-Agent": "PartyDJBooth/1.0 local music download" },
      signal: AbortSignal.timeout(12000),
    });

    if (!metadataResponse.ok) throw new Error(`Metadata lookup failed: ${metadataResponse.status}`);

    const metadata = await metadataResponse.json();
    const audioFile = chooseAudioFile(metadata.files || []);

    if (!audioFile) {
      res.status(404).json({ error: "No downloadable audio file under 60 MB was found for this result." });
      return;
    }

    const title = firstValue(metadata.metadata?.title, req.body?.title || identifier);
    const artist = firstValue(metadata.metadata?.creator, req.body?.artist || "Internet Archive");
    const extension = path.extname(audioFile.name || ".mp3") || ".mp3";
    const localName = `${sanitizeFileName(`${artist} - ${title}`)} - ${sanitizeFileName(path.basename(audioFile.name, extension))}${extension}`;
    const localPath = path.join(downloadsDir, localName);
    const key = `archive:${identifier}:${audioFile.name}`;

    try {
      await fs.promises.access(localPath, fs.constants.R_OK);
    } catch {
      const downloadUrl = `https://archive.org/download/${encodeURIComponent(identifier)}/${encodeArchivePath(audioFile.name)}`;
      const audioResponse = await fetch(downloadUrl, {
        headers: { "User-Agent": "PartyDJBooth/1.0 local music download" },
        signal: AbortSignal.timeout(90000),
      });

      if (!audioResponse.ok || !audioResponse.body) {
        throw new Error(`Audio download failed: ${audioResponse.status}`);
      }

      const contentLength = Number(audioResponse.headers.get("content-length") || audioFile.size || 0);
      if (contentLength > maxDownloadBytes) {
        await audioResponse.body.cancel().catch(() => {});
        res.status(413).json({ error: tooLargeMessage });
        return;
      }

      // The announced size can be missing or wrong, so count the bytes as they arrive too.
      const tempPath = `${localPath}.download`;
      try {
        await pipeline(audioResponse.body, byteLimit(maxDownloadBytes), fs.createWriteStream(tempPath));
        await fs.promises.rename(tempPath, localPath);
      } catch (error) {
        // Never leave a half-written file behind in the music folder.
        await fs.promises.rm(tempPath, { force: true }).catch(() => {});
        if (error.code === "TOO_LARGE") {
          res.status(413).json({ error: tooLargeMessage });
          return;
        }
        throw error;
      }
    }

    const track = {
      key,
      title,
      artist,
      fileName: localName,
      url: `/music/${encodeURIComponent(localName)}`,
      source: "Internet Archive",
      sourceUrl: `https://archive.org/details/${identifier}`,
      licenseUrl: firstValue(metadata.metadata?.licenseurl, req.body?.licenseUrl || ""),
      downloadedAt: new Date().toISOString(),
    };

    await upsertLibraryTrack(track);
    if (activeBoothId) io.to(activeBoothId).emit("download:ready", track);
    res.json({ track });
  } catch (error) {
    res.status(502).json({
      error: "Download failed. Try another result or check your internet connection.",
      detail: error.message,
    });
  }
});

// The booth is trusted, but the list still goes to phones, so keep it to the expected shape and size.
function publicRequests(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 30).map((item) => ({
    id: String(item?.id || "").slice(0, 64),
    text: String(item?.text || "").slice(0, 120),
    count: Math.max(1, Math.min(999, Number(item?.count) || 1)),
    match: item?.match ? String(item.match).slice(0, 200) : "",
  }));
}

function activeBooth() {
  return activeBoothId ? io.of("/").sockets.get(activeBoothId) || null : null;
}

// Make this booth the one that plays, and put the one before it on standby (it stops its music).
function setActiveBooth(socket) {
  const previous = activeBooth();
  activeBoothId = socket.id;
  if (previous && previous !== socket) previous.emit("booth:standby");
  socket.emit("booth:active");
  updatePresence();
}

function updatePresence() {
  // Phones count the booth that plays; standby windows don't control anything.
  const displays = activeBooth() ? 1 : 0;
  let remotes = 0;
  let guests = 0;
  let friends = 0;

  // Count live sockets instead of keeping running totals, so reconnects can't push the
  // numbers out of sync.
  for (const client of io.of("/").sockets.values()) {
    if (client.data.role === "remote") remotes += 1;
    if (client.data.role === "guest") guests += 1;
    if (client.data.role === "friend") friends += 1;
  }

  partyState.connectedDisplays = displays;
  partyState.connectedRemotes = remotes;
  partyState.connectedGuests = guests;
  partyState.connectedFriends = friends;
  io.emit("presence", { displays, remotes, guests, friends });
}

// Sliding one-minute window per phone address and kind of action (see phoneLimits).
function allowPhoneAction(address, kind) {
  const key = `${address} ${kind}`;
  const now = Date.now();
  const recent = (phoneActivity.get(key) || []).filter((at) => now - at < 60000);
  const allowed = recent.length < phoneLimits[kind];
  if (allowed) recent.push(now);
  phoneActivity.set(key, recent);
  return allowed;
}

const slowDown = {
  vote: "That's a lot of votes. Wait a minute, then try again.",
  request: "That's a lot of requests. Wait a minute before sending another.",
  pick: "That's a lot of picks. Wait a minute, then try again.",
};

function validTrackId(value) {
  const trackId = String(value || "");
  return /^[A-Za-z0-9-]{1,64}$/.test(trackId) ? trackId : null;
}

function cleanText(value, length) {
  // Control characters and right-to-left overrides could garble what the booth shows.
  const cleaned = String(value || "").replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, " ").replace(/\s+/g, " ").trim();
  return Array.from(cleaned).slice(0, length).join("");
}

// Checks one command against a phone's allowance and tells the phone when it's over.
function withinLimit(socket, kind) {
  if (allowPhoneAction(socket.handshake.address, kind)) return true;
  socket.emit("phone:notice", { about: kind, text: slowDown[kind] });
  return false;
}

// Guests can vote, take a vote back, and ask for a song. Anything else is dropped, and what is
// forwarded is rebuilt from checked fields. The voter is the phone's network address, so one phone
// gets one vote per song however many tabs it opens.
function guestCommand(socket, command) {
  const type = String(command.type || "");
  const voter = socket.handshake.address;
  let forwarded = null;

  if (type === "request") {
    const text = cleanText(command.text, 100);
    if (text.length >= 2) forwarded = { type, text, voter };
  } else if (type === "vote" || type === "unvote") {
    const trackId = validTrackId(command.trackId);
    if (trackId) forwarded = { type, trackId, voter };
  }

  if (!forwarded || !withinLimit(socket, type === "request" ? "request" : "vote")) return null;
  return forwarded;
}

// Friends add songs in turns: a YouTube video from their search, or a song already in the queue.
// They can take back their own picks and vote, nothing else. Like guests' commands, these are
// rebuilt from checked fields, and the server adds who sent them.
function friendCommand(socket, command) {
  const type = String(command.type || "");
  const who = {
    voter: socket.handshake.address,
    friendId: socket.data.friendId,
    // Letters, numbers, emoji, and a little punctuation: enough for "Sami 🎧", nothing that looks like markup.
    name: cleanText(command.name, 20).replace(/[^\p{L}\p{N}\p{Extended_Pictographic}\u200d\ufe0f '._-]/gu, "").trim() || "Friend",
  };
  let forwarded = null;

  if (["vote", "unvote", "pickTrack", "unpick"].includes(type)) {
    const trackId = validTrackId(command.trackId);
    if (trackId) forwarded = { type, trackId, ...who };
  } else if (type === "pickYouTube") {
    const video = command.video || {};
    const videoId = String(video.videoId || "");
    if (/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
      forwarded = {
        type,
        video: {
          videoId,
          title: cleanText(video.title, 200) || "YouTube video",
          channel: cleanText(video.channel, 120) || "YouTube",
          duration: Math.max(0, Math.min(86400, Number(video.duration) || 0)),
        },
        ...who,
      };
    }
  }

  if (!forwarded || !withinLimit(socket, type === "vote" || type === "unvote" ? "vote" : "pick")) return null;
  return forwarded;
}

// Every connection declares its role in the handshake, and every reconnect repeats it.
// The booth must be this Mac at localhost; a DJ remote, a friend, and a guest must each carry the
// code from their own QR link. The booth may open any phone view to test it.
io.use((socket, next) => {
  const { role, session } = socket.handshake.auth || {};
  const { address, headers } = socket.handshake;
  const booth = isBooth(address, headers);

  if (role === "display" && booth) {
    socket.data.role = "display";
    next();
    return;
  }

  if (role === "remote" && (booth || isPairedRemote(session, headers))) {
    socket.data.role = "remote";
    next();
    return;
  }

  if (role === "friend" && (booth || isFriend(session, headers))) {
    socket.data.role = "friend";
    socket.data.friendId = friendIdFor(address);
    next();
    return;
  }

  if (role === "guest" && (booth || isGuest(session, headers))) {
    socket.data.role = "guest";
    next();
    return;
  }

  next(new Error("not-authorized"));
});

io.on("connection", (socket) => {
  // Commands and downloads go only to the booth, so phones never see each other's commands.
  // Guests' song requests go only to DJ phones.
  if (socket.data.role === "display") {
    // A booth that was playing before a reconnect (a server restart, say) takes its place back.
    // A newly opened one plays only if no other booth does.
    if (!activeBooth() || socket.handshake.auth?.wasActive === true) setActiveBooth(socket);
    else socket.emit("booth:standby");
  }
  if (socket.data.role === "remote") {
    socket.join("remotes");
    socket.emit("requests", latestRequests);
  }
  // A friend learns its own id, to spot its picks in the turns everyone sees.
  if (socket.data.role === "friend") {
    socket.join("friends");
    socket.emit("friend:me", { id: socket.data.friendId });
  }
  updatePresence();
  socket.emit("state", partyState);

  // "Use this window as the booth" on a standby booth.
  socket.on("booth:takeover", () => {
    if (socket.data.role === "display") setActiveBooth(socket);
  });

  socket.on("display:state", (incoming = {}) => {
    // Only the booth that plays owns playback state; phones change it by sending commands.
    if (socket.data.role !== "display" || socket.id !== activeBoothId) return;

    partyState = {
      ...partyState,
      ...incoming,
      connectedDisplays: partyState.connectedDisplays,
      connectedRemotes: partyState.connectedRemotes,
      connectedGuests: partyState.connectedGuests,
      connectedFriends: partyState.connectedFriends,
    };
    socket.broadcast.emit("state", partyState);
  });

  socket.on("display:requests", (list) => {
    if (socket.data.role !== "display" || socket.id !== activeBoothId) return;
    latestRequests = publicRequests(list);
    io.to("remotes").emit("requests", latestRequests);
  });

  socket.on("remote:command", (command) => {
    if (!command || typeof command !== "object") return;
    const { role } = socket.data;
    let forwarded = null;
    if (role === "remote") forwarded = { ...command };
    if (role === "guest") forwarded = guestCommand(socket, command);
    if (role === "friend") forwarded = friendCommand(socket, command);
    if (!forwarded) return;

    // The role comes last, so a command can't claim to be from someone else. Only the booth that
    // plays gets commands.
    if (!activeBoothId) return;
    io.to(activeBoothId).emit("player:command", {
      ...forwarded,
      role,
      at: Date.now(),
      from: socket.id,
    });
  });

  socket.on("disconnect", () => {
    // Standby windows don't take over by themselves: someone chooses which window plays next.
    if (socket.id === activeBoothId) activeBoothId = null;
    updatePresence();
  });
});

server.listen(port, "0.0.0.0", () => {
  const lanAddress = getLanAddress();
  console.log("");
  console.log("Party DJ Booth is running.");
  console.log(`Mac player:  http://localhost:${port}`);
  console.log(`Phone remote: http://${lanAddress}:${port}/?remote=1&session=${sessionCode}`);
  console.log(`Friends link: http://${lanAddress}:${port}/?friend=1&session=${friendCode}`);
  console.log("              (both kept across restarts; New code on the booth replaces them)");
  console.log(`Guest link:   http://${lanAddress}:${port}/?guest=1&session=${guestCode}`);
  console.log(`YouTube search: ${youtubeApiKey ? "on" : "off (add YOUTUBE_API_KEY to .env)"}`);
  console.log("");
  console.log("Keep this server running while the party is active.");
});
