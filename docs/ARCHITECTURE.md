# Architecture

Party DJ Booth is intentionally local-first. The server coordinates screens, but the Mac browser owns audio playback.

## Runtime Pieces

```text
Mac terminal
  server.js
    Express static server
    Socket.IO realtime sync
    QR code generation
    Internet Archive open-audio search
    local music download library
    YouTube Data API search (key from .env)

Mac browser
  public/app.js
    local audio file import
    Web Audio graph
    two audio decks + a YouTube deck (IFrame player)
    crossfades between any two decks
    mixer: EQ, filter, tempo, BPM analysis, beat matching, Manual mix
    master volume
    voice commands (Web Speech API, push-to-talk)
    visualizer canvas
    queue state
    remote command handler

  public/voice.js
    voice command parser and song matching (pure, unit-tested)

  public/mixing.js
    BPM detection, beat grids, tempo matching, crossfader and filter curves (pure, unit-tested)

Phone browser
  public/app.js
    remote UI
    voice command box (keyboard dictation)
    Socket.IO command sender
    live state renderer
```

## Why Audio Lives On The Mac

Browsers do not let a web app read arbitrary local files without a user choosing them. The Mac chooses the audio files, creates local object URLs, and plays them locally.

The phone receives metadata only:

- title
- artist
- duration
- energy
- votes
- current track
- playback progress

The phone never receives the audio file itself.

Downloaded search results are different: the server downloads them into `music-downloads/` on the Mac, serves them from `/music/...`, and then the Mac booth adds that local URL to the live queue.

YouTube tracks are streamed, never stored. The booth plays them through YouTube's embedded player, and the phone only sends the video's ID, title, channel, and length.

## Realtime Flow

1. Mac opens `http://localhost:4242/`.
2. The DJ's phone opens `/?remote=1&session=<code>` from the DJ remote QR code. Guests open `/?guest=1&session=<guest code>` from the Guests QR code.
3. All of them connect to Socket.IO and declare their role in the handshake: `display` for the Mac, `remote` plus the session code for the DJ's phone, `guest` plus the guest code for guests.
4. The server checks the role before accepting the socket (see [Access Control](#access-control)).
5. Mac broadcasts state with `display:state`.
6. Phone sends commands with `remote:command`.
7. Server forwards commands as `player:command` to the booth that plays only (see [One Booth At A Time](#one-booth-at-a-time)), so phones never see each other's commands. Guest commands are checked and rebuilt first (see [Guests](#guests)).
8. Mac handles commands and rebroadcasts updated state.
9. Mac sends guests' song requests with `display:requests`. The server keeps the latest list and passes it to DJ phones only (the `remotes` room) as `requests`, and sends it to each DJ phone when it connects.

Socket.IO resends the handshake on every reconnect, so after a Wi-Fi drop the server checks the role again and counts the device correctly. The DJ code survives server restarts, so DJ phones reconnect on their own. The guest code is new after a restart, and after **New DJ code** the DJ code is too; phones with an old link are refused and show **This link is out of date**.

The server works out the display, phone, and guest counts by counting live sockets by role each time a socket connects or disconnects. It then sends them out as a `presence` event. Recounting instead of keeping running totals means reconnects cannot push the counts out of sync.

## Access Control

The server trusts four kinds of clients.

**The booth** is a browser on this Mac at `localhost`. A request counts as the booth only when all three hold:

- It comes from a loopback address (`127.0.0.1` or `::1`).
- Its `Host` header is `localhost`, `127.0.0.1`, or `[::1]`. This stops a DNS-rebinding web page, which reaches the server from the Mac but under its own host name, from posing as the booth.
- Its `Origin` header, if any, matches the `Host`. Browsers send `Origin` on cross-site requests and on every WebSocket handshake. CORS does not cover WebSockets, so this check is what keeps other websites out.

**A paired phone** carries the session code from the QR link: in the Socket.IO handshake (`auth.session`) and in the `X-Party-Session` header on API calls. The code is 6 random bytes (`crypto.randomBytes`), compared in constant time. It's saved in `.party-session.json` (gitignored, mode 600) so a home-screen remote stays paired across restarts. `POST /api/session/new-code` (booth only) replaces it and disconnects every socket in the `remotes` room; the phones' retry is refused. The `Origin` check applies here too.

**A friend** carries the friends code, saved next to the DJ code and replaced with **New friends code**. It's only accepted with the `friend` role, and of the API routes it opens only YouTube search, at 6 searches a minute per phone.

**A guest** carries the guest code, a third 6-byte code, new on every start. It is only accepted with the `guest` role, so it can't open a DJ remote, and the API routes don't accept it at all.

| Route or event | Booth | Paired phone | Friend | Guest | Anyone else |
| --- | --- | --- | --- | --- | --- |
| Static page files | yes | yes | yes | yes | yes |
| Socket as `display`, `display:state` | yes | no | no | no | no |
| Socket as `remote`, any `remote:command` | yes | yes | no | no | no |
| Socket as `friend`, `remote:command` vote / unvote / pickYouTube / pickTrack / unpick | yes | no | yes | no | no |
| Socket as `guest`, `remote:command` vote / unvote / request | yes | no | no | yes | no |
| `GET /api/youtube/search` | yes | yes | yes | no | no |
| `GET /api/search`, `POST /api/download`, `GET /api/youtube/playlist` | yes | yes | no | no | no |
| `display:requests` (send the request list) | yes | no | no | no | no |
| `requests` (receive the request list) | no | yes | no | no | no |
| `GET /api/session` (QR codes and session code) | yes | no | no | no | no |
| `POST /api/session/new-code` | yes | no | no | no | no |
| `GET /manifest.webmanifest`, icons | yes | yes | yes | yes | yes |
| `GET /api/downloads`, `/music/*` | yes | no | no | no | no |

Refused sockets get a `not-authorized` connect error, which the page turns into a plain message. Refused API calls get HTTP 403.

## Open-Audio Boundary

Search and download share one Internet Archive filter:

```text
mediatype:audio
AND (collection:opensource_audio OR collection:netlabels OR collection:etree)
AND NOT collection:stream_only
```

The user's search text is wrapped in parentheses before the filter is added. Before downloading, the server runs the same filtered search for `identifier:"<id>"` and refuses the download unless the item is found. So anything search can show can be downloaded, and nothing else.

YouTube is outside this boundary on purpose: it is search and play only. `/api/youtube/search` calls the YouTube Data API v3 with the key from `.env` (`search.list` with `type=video` and `videoEmbeddable=true`, then `videos.list` for lengths). It drops live streams and returns video IDs for the official player. Nothing from YouTube is downloaded.

## Decks

The booth has two decks, A and B, with one interface (`load`, `play`, `pause`, `stop`, `setLevel`, `setFaderLevel`, `fade`, `currentTime`, `duration`). Each deck has two engines and uses whichever its current track needs (`deck.kind`):

- **File engine:** an `<audio>` element feeding the deck's Web Audio mixer channel.
- **YouTube engine:** the deck's own YouTube IFrame player, in its own slot on the stage (`#youtube-slot-a`, `#youtube-slot-b`).

Every song change loads the other deck (`otherDeck(activeDeck)`), so any two songs overlap: file to file, file to YouTube, or YouTube to YouTube. Levels go to both engines, so a deck keeps its level when it switches between them.

### File engine

Each deck's file engine is a mixer channel:

```text
MediaElementSource -> low shelf (200 Hz) -> peaking (1 kHz) -> high shelf (3.5 kHz)
  -> sweep filter -> deck fader GainNode -> AnalyserNode -> master GainNode -> speakers
                  \-> echo send -> DelayNode <-> feedback ---------^ (skips the fader)
```

The echo send skips the fader, so echoes keep ringing after the fader closes; the Echo out transition uses that.

Tempo is the element's `playbackRate` (±8%). Key lock is `preservesPitch`. A new `src` resets the rate, so `load` puts the deck's tempo back on it. Auto mix sets each new song's tempo explicitly (100%, or the beat-match rate). Manual mix keeps the deck's tempo fader, like a hardware deck. Each deck also keeps the track it holds (`deck.track`) and its hot cue.

The `AnalyserNode` drives the canvas visualizer. It sits before the master gain, so the bars keep moving when the volume is low. Master volume changes ramp with `setTargetAtTime` to avoid clicks. Fades are scheduled on the `AudioContext` clock with `setValueCurveAtTime`, using a smoothstep shape over the crossfade length. Before any direct gain change, `setLevel` clears leftover fade automation, because in Web Audio setting a value inside a scheduled curve's time range throws `NotSupportedError`.

### YouTube engine

- YouTube audio plays inside YouTube's cross-origin player, so it never reaches Web Audio: no analyser (the visualizer shows its idle animation), EQ, filter, tempo, or effects. The mixer greys those controls out on a YouTube deck.
- Its level (fades and crossfader) times the master volume goes to `setVolume` (0–100). Fades step it every 50 ms along the same smoothstep curve.
- A new video starts with `loadVideoById`. Never cue a video and then call `playVideo` right away: YouTube either fails with error 2 or stays cued. `cueVideoById` is only used to show a preview while the booth is paused.
- The player has no `timeupdate` event, so the deck polls it every 500 ms while it plays.
- YouTube's rules forbid covering a player, so `layoutVideos` shows each deck's slot only while it holds a video. One video fills the stage width (up to 70% of the window height). Two (during a crossfade or a manual mix) sit side by side. While any video shows, the stage overlay moves below the videos (`.stage.has-video`).

### Transitions

`runTransition(from, to, seconds)` runs the chosen style once the incoming deck is playing silently, and returns the style it used:

| Style | How it's built |
| --- | --- |
| Crossfade | Smoothstep fade curves on both decks |
| Bass swap | The incoming low shelf starts at −26 dB while its fader rises; at the midpoint both low shelves swap; then the outgoing fader falls |
| Filter sweep | The outgoing filter turns high-pass and ramps exponentially from 30 Hz to 5 kHz; its fader holds, then falls in the last 40% |
| Echo out | The echo delay is set to ¾ beat (feedback 0.55); the send and the dry fader cut together after one beat, so only echoes ring on |
| Brake | The outgoing `playbackRate` falls to 0.25 over 1.4 s with key lock off (pitch drops); then the deck pauses and the incoming one drops in at full level |
| Cut on the beat | Waits for the outgoing song's next beat when its BPM is known, then swaps levels |
| Mix it up | A random pick from the styles that work for these two decks |

Styles that need Web Audio on the outgoing deck (filter, echo, brake) or on both decks (bass swap) fall back to a crossfade when YouTube is involved. Everything is scheduled on the audio clock or driven by elapsed time, never `requestAnimationFrame`: browsers stop animation frames when the tab is hidden or the screen sleeps, which once froze fades halfway and locked out every later transition.

### Platters

Each deck strip has a CSS vinyl platter. It spins at 33⅓ RPM (1.8 s per turn) divided by the deck's tempo, only while the deck plays, and shows the YouTube thumbnail as its label. On a file deck, dragging it bends `playbackRate` by up to ±4% for as long as you hold it, then returns to the deck's tempo: a jog-wheel nudge for lining up beats by ear.

### When something fails

- **Player never gets ready** (no internet, blocked): `withTimeout` gives up after 20 seconds with a message, and the next attempt builds a fresh player.
- **Video doesn't start within 10 seconds**: the transition fails. In an overlap, the old deck keeps playing, the failed deck is stopped, and the booth and Prev point back at the playing track. The failed track keeps its play count, so Auto DJ tries other songs before retrying it.
- **YouTube refuses a video** (`onError`: removed, private, or not allowed outside YouTube): the track is marked `unplayable`, the booth shows why, and Auto DJ and Next skip it from then on.
- **Play now during a crossfade**: kept in `pendingCue` and played as soon as the crossfade ends, instead of being dropped.

## Auto DJ

With Auto DJ on and at least three tracks loaded, `chooseNextIndex` picks the next track in two steps:

1. Keep only the tracks with the fewest plays this session, so every track plays once before any track repeats.
2. Rank those by this score and take the lowest:

```text
|track energy - energy target| - votes × 8
```

That keeps the room near the current energy mode and lets crowd votes move songs up within a round, without letting two favorites alternate forever.

With Auto DJ off, or with fewer than three tracks, songs play in list order.

Tracks marked `unplayable` are skipped in both modes.

Auto DJ starts the crossfade when the remaining time drops to the crossfade length. In manual mode, the next song starts when the current one ends.

For YouTube tracks, Auto DJ only trusts the player's reported length when it is within 5 seconds of the length search returned. During an ad, the player can report the ad's length, which would otherwise start the next song early.

## Mixing

### BPM detection

`detectBpm` in `public/mixing.js`:

1. Low-pass the audio around 150 Hz to favour kick drums.
2. Measure energy in 5 ms frames, and take the positive jumps between frames as an onset envelope.
3. Autocorrelate the envelope over beat lengths for 80–170 BPM. A gentle preference for tempos near 120 settles half/double-time ambiguity.
4. Refine the peak with a parabola, for tenths of a BPM.
5. Find the beat grid's offset from the first 16 beats.

It returns `{ bpm, firstBeat, confidence }`, or `null` for silence or short clips. Tracks below confidence 2 count as "no steady beat". On synthetic drum loops the tests check tempo within ±0.5 BPM; the beat position lands within about 5 ms.

The booth analyses only what's playing and what's next (`ensureBpm`, one at a time, because decoding a whole song uses a lot of memory). It decodes at 22.05 kHz, listens to one minute starting a quarter of the way in, and saves `bpm` and `firstBeat` with the track's prefs, so each song is analysed once.

### Beat matching

`beatMatchPlan(outDeck, track)` uses `matchRate` to find a playback rate within 8% that matches the outgoing deck's playing BPM, including half and double time. It also picks a start time whose beat phase equals the outgoing deck's. After the incoming deck starts, `alignBeats` corrects the start-up delay with one small seek while the incoming deck is still nearly silent.

In Auto mix, the incoming deck then eases back to 100% over 8 seconds once the fade ends. In Manual mix, tempo stays where Sync or the DJ put it.

### Manual mix

- The crossfader sets both deck faders with an equal-power curve (`crossfaderGains`). It ramps with `setTargetAtTime`, so dragging doesn't click.
- The **live deck** is the crossfader's side, unless only the other deck is playing. `updateLiveDeck` keeps `activeDeck`, `booth.currentIndex`, and `booth.playing` in step, so the stage, the phone, and voice all follow it.
- **Auto fade** starts the far deck (on beat when possible) and moves the crossfader on a 40 ms timer. When it finishes, it pauses the deck that faded out.
- Play, Next, Play now, and voice requests are routed through `manualToggle` and `manualPlay`. Those load the free deck (file or YouTube) and auto fade. Prev restarts the live deck.
- **Safety net:** with Auto DJ on, if the live deck is about to end and the other deck is idle, the booth runs `manualPlay` on the next song.
- Switching back to Auto mix keeps the live deck and stops the other. Switching is refused during a crossfade.

## Voice Commands

```text
Mac:   Talk button / V key -> SpeechRecognition (en-US, 3 alternatives) -> runVoiceCommand
Phone: keyboard dictation -> voice box -> remote:command {type: "voice", text} -> booth -> runVoiceCommand
```

- **Parsing** lives in `public/voice.js`. `parseVoiceCommand` normalizes the text (case, punctuation, a leading "hey DJ", a trailing "please"), then matches it against an ordered list of patterns. It returns an action such as `{ action: "volume", delta: 15 }` or `{ action: "playSong", query }`, or `null`. It has no side effects, so `npm test` runs it in Node (`test/voice.test.js`).
- **Running** happens only on the booth. `runVoiceCommand` maps each action to the same setters the sliders and phone commands use (`setVolume`, `setEnergy`, `setCrossfade`, `setAutoDj`), or to next, previous, play/pause, and hype. The result goes into the booth message as `Voice: …`, so every phone sees it. The phone that sent the command shows it under its voice box.
- **Song requests** first look in the queue with `findQueuedTrack`. A track matches when at least 75% of the request's words (ignoring filler like "the", "by", "song") appear in its title and artist. The bar is high because a wrong match is worse than falling back to YouTube's top result.
- **Speech recognition** needs a secure page, so the Talk button only appears where `window.isSecureContext` is true and the browser has the Web Speech API. The booth at `localhost` qualifies; a phone on `http://<lan-ip>` does not. That's why the phone uses its keyboard's dictation instead, which works in any text box. When the recognizer offers several transcripts, the first one that parses as a command wins, because recognizers often rank a near miss first.

## Up Next

`booth.upNext` holds track ids someone asked to play next, oldest first. `chooseNextIndex` returns the first playable one before anything else, so Next, Auto DJ, and the Manual mix safety net all honour it. `rememberPlay` drops a track from the list when it becomes current. The phone sees each track's position through `publicTrack().upNext`.

## Sound Check

`soundChecks()` builds the checklist from state the booth already has: the socket, `audioContext.state`, the queue, the master volume, the phone count from `presence`, `sessionInfo` flags (YouTube search on from `/api/session`, a YouTube player reaching PLAYING, a voice command parsed), the screen wake lock (`navigator.wakeLock`, taken again on `visibilitychange` because browsers release it when the page hides), and day-stamped confirmations in local storage. `renderSoundCheck()` runs with every booth render and keeps the button's "n to do" count current.

## Phone App

The phone remote is a home-screen web app, not a full PWA:

- **Manifest.** `GET /manifest.webmanifest` is built per request. A phone points its `<link rel="manifest">` at `?remote=1&session=<code>` (or `?guest=1…`), and the manifest's `start_url` carries that link back, so the saved icon opens the remote already paired. iOS keeps home-screen apps' storage apart from Safari's, so the code has to travel in the URL, not local storage. A session with anything but base64url characters gets the booth's plain manifest, which keeps the start URL on this site.
- **Icons.** `scripts/make-icons.mjs` draws `icon-192.png`, `icon-512.png`, and `apple-touch-icon.png` from the favicon's shapes, full-bleed with the design inside the maskable safe zone, using only `node:zlib`.
- **iPhone.** `apple-mobile-web-app-capable` and a black status bar make the saved icon open full screen; `viewport-fit=cover` and the safe-area insets keep the bottom bar clear of the home indicator.
- **No service worker.** Service workers and Chrome's install prompt need a secure context, and phones reach the booth over `http://<lan-ip>`. Without one, the app can't show its own page when the server is down. The remote listens for `beforeinstallprompt` anyway and shows an Install button if a browser offers it.
- **Install card.** Shown on the DJ remote unless it's running standalone (`display-mode: standalone` or `navigator.standalone`) or was dismissed. The steps are picked from the user agent; Android is checked before the iPad test, because iPads report themselves as Macs.

## Friends' Turns

- **Commands.** `friendCommand()` in `server.js` lets through `vote`, `unvote`, `pickYouTube`, `pickTrack`, and `unpick`, rebuilt from checked fields (a YouTube video becomes `{ videoId, title, channel, duration }`). It stamps `role`, `voter` (the address), `friendId`, and `name` (20 characters: letters, numbers, emoji, a little punctuation). Each address gets 12 picks a minute.
- **Friend ids.** `friendId` is a hash of the friends code and the phone's address, so it stays the same across reconnects without showing other phones the address. The server sends each friend its own id (`friend:me`), so the phone can mark its own picks in the turns everyone sees.
- **Booth.** `booth.picks` holds `{ trackId, friendId, at }`, at most 3 per friend (`pickLimit`). `turnOrder()` in `public/turns.js` orders them: the friend who has waited longest since their last song goes first (`booth.lastTurn`), ties to whoever picked first, and each friend's picks keep their order. `chooseNextIndex()` takes the DJ's Up next first, then the turns, then Auto DJ. `rememberPlay()` removes a pick when it starts and stamps that friend's turn. Picks of unplayable tracks are skipped.
- **Phones.** The state carries `turns` (track id, friend id, name) in play order. Friend phones show them with Remove on their own, a Pick button per queue row, and YouTube results with Add to my turns. DJ phones and the booth show the turns with Drop. Friends' search card is YouTube only, without Add all or playlist import.

## Queue Sections

- **Helper.** `queueSections(tracks, { currentId, upNext, turns, nextId, autoDj })` in `public/sections.js` puts every track in exactly one section. Up next is the DJ's Up next list (`why: "asked"`), then friends' turns (`"turn"`), then the booth's `nextTrackId` if it isn't already there (`"auto"` or `"list"`). The real `nextTrackId` is moved to the top, so a request that can't play (unplayable YouTube) never looks like it's next. Later keeps list order; Played is sorted by `playedOrder`, newest first.
- **Played.** `playedOrder` is `booth.history.lastIndexOf(track.id)`, sent to phones in `publicTrack()` (-1 = not played). The current song is in the history but stays in Now.
- **Rendering.** `renderQueue()` and `renderRemote()` both call `queueSectionEls()`, which builds the section titles and a `<details>` for Played; `boothQueueRow()` and `remoteQueueRow()` build one row. `playedOpen` keeps Played open or folded across redraws. `autoDjPicks()` mirrors `chooseNextIndex()`: Auto DJ only picks once there are 3 songs. The phone's redraw signature includes `nextTrackId`, Auto DJ, energy, and `playedOrder`.

## One Booth At A Time

- **Server.** `activeBoothId` is the one booth socket that plays. A booth connecting with `wasActive: true` in its handshake takes that place; any other booth plays only if no booth does, and otherwise gets `booth:standby`. `booth:takeover` from a booth socket moves the place and sends `booth:standby` to the old one. Commands, `download:ready`, and the request list go only to the active booth, and only its `display:state` and `display:requests` count. `presence.displays` counts only the active booth. When it disconnects, no other window is promoted by itself.
- **Booth.** `boothActive` starts false, so a window sends nothing until the server says `booth:active`. `becomeBooth()` then restores YouTube songs from the server's copy of the queue (`restoreYouTubeQueue()`) before the window's own queue replaces it. It also remembers the tab in session storage, so a reload or a server restart claims the place back. `goOnStandby()` stops both decks, stops listening, and shows a standby dialog that can't be dismissed, with **Use this window as the booth**.

## Get Music Back

`recoverMusic()` runs `runRecovery()` and turns what it did into one report. The steps only touch what's wrong:

1. `setupAudio()` with a 3-second timeout, because `AudioContext.resume()` never settles while the browser refuses. Still not `running`: stop and ask for a click on the booth page.
2. A running transition gets until `transitionStartedAt + crossfade + 10 s` to finish. After that `isTransitioning` is cleared.
3. A master volume under 10% goes back up, and the master gain's scheduled values are cancelled.
4. The live deck (`liveDeck()` in Manual mix) gets the current track if it lost it. In Auto mix a loaded second deck is stopped.
5. `deck.resetChain()` puts the fader, EQ, filter, echo send, rate, and key lock back to the deck's own settings, and says whether any were off. In Manual mix the crossfader then moves to the live deck if it was muting it.
6. Tracks marked `unplayable`, and files with a media error (`deck.broken`), are skipped with `skipDeadSong()`. It marks the track unplayable and loads `chooseNextIndex()` without a fade.
7. A deck that isn't playing, or that the watchdog flagged as stuck, is started; a stuck one first goes through `deck.reload()`. That reloads the file and seeks back, or throws the YouTube player away (`resetPlayer()`) and starts the video at the same second with `loadVideoById({ startSeconds })`. `isMoving()` then watches the clock for 2 seconds. Still stuck: YouTube that's buffering or in a hidden window gets a message; anything else gets one more reload, then is skipped.

`playActive()` now tells a locked browser (`NotAllowedError`) apart from a song it can't play, so the booth no longer asks for a click when the file is the problem.

**Watchdog.** `watchPlayback()` runs every second on the booth. While `booth.playing` is true and no transition is running, a live deck whose clock hasn't moved for 6 seconds (20 for YouTube) sets `playbackWatch.stuck`. The button pulses, and the state carries `musicStuck` to phones. It doesn't act by itself.

**Phones and voice.** The DJ phone sends `{ type: "recover" }`; guests can't (the server's guest whitelist drops it). Voice parses "get the music back", "fix the sound", "no sound", "the music stopped", and similar to `{ action: "recover" }`. The report goes out as `booth.recovery = { id, text }`. The id lets a phone keep "Asked the booth…" showing until a newer report arrives, even when the text is the same as last time.

## Guests

**Commands.** `guestCommand()` in `server.js` drops anything that isn't `vote`, `unvote`, or `request`, and builds a new command from checked fields: a track id that looks like one, or request text with control and right-to-left override characters removed, capped at 100 characters. The server adds `role` and `voter` after everything else, so a command can't claim to come from the DJ or from another phone. The voter is the phone's network address. Each address gets 30 vote taps and 3 requests per sliding minute; past that, the phone gets a `phone:notice` and the command is dropped. Invalid commands are dropped before they count.

**Votes.** The booth keeps a `voters` set on each track. A guest vote counts only if that voter isn't in the set yet, and `unvote` removes it again. DJ votes (from the booth or the DJ remote) always count. The guest phone keeps its own voted track ids in local storage, tagged with the guest code, so the buttons survive a reload and start fresh after a server restart.

**Requests.** `booth.requests` holds up to 30 requests, newest first. `requestKey()` in `voice.js` normalizes the text (lower case, no punctuation, no "can you play" or "please"), so the same song typed two ways merges into one request with a set of voters. `renderRequests()` sorts by how many guests asked, then by time, and runs `findQueuedTrack` on each one to offer **Play next** when the song is already queued. Requests stay on the booth and DJ phones (see [Phone Remote](#phone-remote)): the shared state only carries a count in `booth.message`, and `guestRequests` (on or off), which the guest page uses to show or hide its request box.

**QR card.** `/api/session` returns both links and QR images. The card shows the DJ code until a DJ phone is paired (`presence.remotes > 0`). Then `switchToGuestQr()` changes it to the guest code, unless someone picked a tab by hand.

## Phone Remote

- **No queued commands.** Socket.IO buffers emits while disconnected and sends them all on reconnect, which could fire three Nexts at once. `sendCommand()` checks `connectionProblem()` first and drops the command instead, nudging the banner. The problems, in order: the server refused the link (`not-authorized`), the socket isn't connected, or no booth is connected (`connectedDisplays` from `state` and `presence`).
- **Sliders.** `holdWhileDragging()` marks a slider as held from `pointerdown` until 1.5 seconds after it's let go, and `setRemoteSlider()` skips held sliders. The booth's state, sent every 700 ms, can't pull a slider back mid-drag. Phone sliders draw their own track; `--fill` sets how much of it is lit.
- **Queue.** `renderRemote()` redraws the queue only when a signature of the rows (ids, titles, votes, Up next positions, the current track, and a guest's own votes) changes, so a button doesn't get replaced under a finger.
- **State for the phone.** The booth adds `nextTrackId` (from `chooseNextIndex`, worked out in `renderDisplay`), `youtubeSearch` (so the phone's Search on a request picks YouTube when it's set up), and each YouTube track's `videoId` (for the artwork, from `i.ytimg.com`).
- **Requests.** The booth publishes the sorted list, with each request's queue match already worked out, whenever it changes. A DJ phone's Play next and Done send `requestPlayNext` and `requestDone`, which run the same code as the booth's buttons.

## Play History

`rememberPlay` records each track that becomes current and increments its play count. Re-cueing the current track does not count twice.

Prev restarts the current song if it is more than 4 seconds in. Otherwise it pops the history and returns to the song that actually played before, without counting a new play.

## State Storage

Local browser storage keeps:

- mix mode (Auto or Manual) and the Beat match setting
- whether guests can send song requests
- on the phone: whether the install card was dismissed
- each track's detected BPM and beat offset
- master volume
- energy setting
- crossfade setting
- Auto DJ setting
- per-track energy tags

Energy tags are keyed by track: file name, size, and modified time for local files, or the Internet Archive item and file name for downloads. A tag is saved only when you set one. It is merged into the stored tags, so tags for tracks you did not load this session are kept. Both local files and downloads read their saved tag when they are added to the queue.

Play counts, votes, guest requests, and play history live in memory and reset when the page reloads. A guest phone stores which songs it voted for, for the current guest code only.

Playlist files are not stored permanently. You choose them again when you start a new browser session.

## Main Files

`server.js`

- Hosts the app.
- Prints the Mac, phone, and guest URLs.
- Generates the DJ remote and guest QR codes, keeps the DJ code in `.party-session.json`, and replaces it on request.
- Serves the home-screen manifest for each phone's link.
- Searches Internet Archive open audio collections.
- Searches YouTube with the API key from `.env`, so the key never reaches a browser.
- Downloads selected audio files into `music-downloads/`.
- Keeps a small `.music-library.json` manifest.
- Keeps the latest public booth state in memory.
- Relays remote commands to the booth, and checks, rebuilds, and rate-limits guest commands.
- Decides who is the booth, who is a paired phone, and who is a guest.

`public/app.js`

- Detects Mac booth, phone remote, or guest from URL params.
- Handles file import.
- Handles music search (open audio and YouTube), downloads, and YouTube queueing.
- Controls playback through the deck interface.
- Runs transitions between the two decks, in any of the seven styles.
- Listens for voice commands and runs them (booth), or forwards them (phone).
- Draws the visualizer.
- Renders booth, remote, and guest screens, and the booth's song request list.
- Runs Get music back and the stuck-song watchdog.
- Syncs state over Socket.IO.

`public/mixing.js`

- Detects BPM and beat offsets, matches tempos, and shapes the crossfader and filter.

`public/voice.js`

- Parses voice commands, matches song requests against the queue, and keys guest requests so duplicates merge.

`public/turns.js`

- Orders friends' picks into fair turns.

`public/sections.js`

- Splits the queue into Now, Up next, Later, and Played.

`public/styles.css`

- Responsive booth layout.
- Phone remote layout.
- Stage, queue, controls, and visual direction.

## Known Browser Limitation

A remote command from the phone may not be allowed to start audio until the Mac page has received a direct user gesture. Press Play once on the Mac after loading music. This unlocks the audio session for the rest of the party.

YouTube has a second limit: a browser tab that has never been on screen cannot start a video with sound. The video stays "unstarted", and the booth skips it after 10 seconds. Open the booth in a visible window. Once it has been on screen, videos also start while the window is in the background.

## Future Upgrade Ideas

- Loops (4/8/16 beats). Media elements can't seek without a small gap, so loops need an `AudioBufferSourceNode` playback engine with `loopStart`/`loopEnd`.
- Waveform display with the beat grid.
- MIDI DJ controller support (Web MIDI).
- Mixer controls on the phone.
- Hands-free voice with a wake word ("DJ, next"), and French voice commands.
- Saved playlist manifests.
- Album art extraction.
- Keyboard shortcuts.
- Lighting bridge for smart bulbs.
