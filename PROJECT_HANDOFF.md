# Party DJ Booth - Project Handoff

## Project Summary

Party DJ Booth is a local-first party music web app built for one personal setup:

- Mac browser acts as the main DJ booth and audio player.
- Phone browser acts as the remote controller.
- Music files stay local on the Mac.
- The app can search legal open-audio sources and download tracks locally into the project.
- The experience is designed as a premium private party control room, not a public streaming platform.

Repository:

```text
https://github.com/ramilaribi/Party-DJ-booth   (public, branch main)
```

Local checkout:

```text
/Users/macbook/Desktop/party-dj-booth
```

Current local app URL:

```text
http://localhost:4242
```

Current phone remote URL format:

```text
http://<mac-lan-ip>:4242/?remote=1&session=<code>
```

The DJ code is random, saved in `.party-session.json`, and kept across restarts so a home-screen remote stays paired; **New DJ code** on the booth replaces it. The guest code is new on every start. The QR code on the booth and the terminal output always show the current links.

## Current Status

Built and verified:

- Local web server with Express.
- Socket.IO realtime sync between Mac and phone.
- QR codes for the DJ remote and for guests (vote and request only).
- Home-screen phone remote that stays paired across restarts (added 2026-10-10, see below).
- Friends' code: friends add songs in fair turns (added 2026-10-10, see below).
- Local file and folder audio import.
- Browser audio playback with two-deck crossfade.
- Canvas visualizer.
- Queue management.
- Phone remote controls.
- Energy slider and Auto DJ flow.
- Search and local download from open audio collections.
- YouTube search and play (added 2026-10-09, see below).
- Voice control and master volume (added 2026-10-09, see below).
- DJ mixer: EQ, filter, tempo, BPM detection, beat matching, Manual mix (added 2026-10-09, see below).
- Private club-style UI redesign.
- Documentation and weekend runbook.

Validation already run:

- `npm run check`
- API session smoke test
- Search endpoint smoke test
- Socket.IO remote-control sync test
- Duplicate HTML ID check
- JS selector check
- Live server CSS/HTML smoke checks

Fixed on 2026-10-09:

- **Auto DJ repeated two songs.** It only excluded the current track, so with similar energy tags it alternated between the same two songs forever. Tracks now count their plays, and Auto DJ picks from the least-played ones, so every track plays once before any repeats. Prev now uses the real play history instead of list order.
- **Crossfades froze in hidden tabs.** Fades ran on `requestAnimationFrame`, which stops when the tab is hidden or the screen sleeps. The booth then went silent and ignored Next. Fades are now scheduled on the `AudioContext` clock.
- **Energy tags were wiped.** Saving a tag rewrote the stored tags from only the tracks loaded that session, and downloaded tracks never read their saved tag. `saveTrackPrefs` now merges one track's tag into what is stored, and downloads read their tag on load.
- **Phone count drifted after reconnects.** Clients registered once at page load, and the server kept running totals. Clients now declare their role in the Socket.IO handshake, which is resent on every reconnect, and the server counts live connections instead.
- **Session code was never checked.** Any device on the Wi-Fi could control the booth, search, download, and read the session code from `/api/session`. Phones now need the code from the QR link, and the booth must be a browser on the Mac at `localhost`. The code is now 6 random bytes from `crypto` instead of `Math.random`.
- **Any socket could overwrite party state.** Only the booth may send `display:state` now. The permissive Socket.IO CORS setting is gone, and every handshake and API call must come from the same origin, so other websites open in the Mac's browser cannot connect. A `Host` check also stops DNS-rebinding pages from posing as the booth.
- **Downloads ignored the open-audio boundary.** `/api/download` accepted any Internet Archive item. It now runs the same filtered search as the search box and refuses anything not found. Stream-only items are excluded from both, and the search text is wrapped in parentheses. Note: the "OR escapes the filter" risk from the code review did not reproduce, because the Internet Archive search kept the filter applied, so the parentheses are a safeguard rather than a fix.

How the fixes were verified:

- Every bug was reproduced first on the code before its fix, in a separate test copy with six silent test tracks.
- With animation frames disabled for the whole run, Auto DJ played all six tracks in a full round and started a second one.
- Prev stepped back through the real play history.
- Instant cuts worked at crossfade 0.
- An offline Web Audio render confirmed the fade curves and final gains.
- A tag on a downloaded track survived a reload, and survived a session where that track was not loaded.
- After a server restart, the booth showed the right phone count as phones joined and left. A scripted client also confirmed that repeat registration and a dropped connection count correctly.
- A scripted security test plays the booth, a paired phone, an unpaired Wi-Fi device (connecting through the Mac's network address), and a malicious web page (foreign `Origin`, spoofed `Host`). On the old code 10 of 16 checks failed, and the old server downloaded a LibriVox audiobook from outside the open collections. On the new code all 20 checks pass, including refusing a stream-only item and a 78rpm record, while a paired phone can still search and download open audio.
- In the browser, the booth at `localhost` connected and showed a QR link with the code, and a remote page linked, searched, and sent Hype.

Not verified yet:

- Real music on real speakers. Do the hidden-window crossfade check in [docs/WEEKEND_RUNBOOK.md](docs/WEEKEND_RUNBOOK.md) before the party.
- A real phone scanning the QR code. The in-app browser used for testing would not open the Mac's network address, so the phone-side "Scan the QR code again" message was only checked by the scripted test, not on screen.

## Known Issues

Found in the 2026-10-09 code review and not fixed yet, most important first:

1. **Large libraries are slow.** Each imported file triggers a full queue re-render and a full playlist broadcast. The whole playlist is also resent every 700 ms. (Phones now skip redrawing the queue when nothing in it changed.)
2. **Parallel downloads of the same file share one temp path.** (Fixed 2026-12-11: a failed download no longer leaves its `.download` temp file behind, and the 60 MB limit is now counted while the file streams in, not only from the size the server announces.)
3. **YouTube decks have no effects.** YouTube's audio never reaches Web Audio, so a YouTube deck has no EQ, filter, tempo, BPM, or beat matching, and transitions from it fall back to a crossfade.
4. **No visualizer or EQ on YouTube tracks.** Their audio stays inside YouTube's cross-origin player and can't reach Web Audio.
5. **A YouTube start can't be retried mid-transition.** A video that times out while starting is skipped for this round and retried in the next one.
6. **Voice is push-to-talk and English only.** There's no always-listening wake word yet, and the parser only knows English phrases. French commands would need a second pattern set and a language switch for the recognizer.
7. **Chrome's speech recognition is online.** It sends audio to Google's servers and needs internet. Safari uses on-device macOS Dictation when it's enabled.
8. **No loops yet.** They need an `AudioBufferSourceNode` playback engine instead of `<audio>` elements.
9. **BPM detection assumes a steady tempo.** Songs with tempo changes, live drums, or no clear kick may get a wrong BPM or "no steady beat". Beat matching then lands off-beat, or is skipped.
10. **Manual mix keeps matched tempos.** After Sync or an automatic fade in Manual mix, the deck stays at the matched tempo; only Auto mix eases back. A long Manual mix session can drift away from the songs' original tempos.
11. **Two videos share the stage during a mix.** Each YouTube player must stay visible while it plays, so the stage splits into two smaller videos for the length of a YouTube-to-YouTube transition.
12. **Guest votes are counted per network address.** Phones that reach the Mac through one shared address (rare on home Wi-Fi, possible on some venue networks) share one vote per song.
13. **Vibration is Android only.** iPhones don't support the Vibration API, so a tap there only flashes.
14. **Get music back can't hear the room.** It checks everything inside the browser, but not the Mac's own volume, the output device, or the speakers. The watchdog notices a song whose clock stops, not one playing into a muted Mac.
15. **No offline page for the phone app.** Service workers need HTTPS and phones use plain http, so opening the home-screen remote while the server is off shows the browser's error page.
16. **The DJ code lasts until it's replaced.** It survives restarts on purpose (for the home-screen remote), so a leaked DJ link keeps working until someone presses New DJ code.
17. **Music files don't move between booth windows.** When the booth moves to another window (or the booth page reloads), YouTube songs and downloads come back, but music files chosen from the Mac must be chosen again: only the window they were chosen in can read them.

## Important Boundary

The app must not become a copyrighted music ripper.

The current search/download feature is intentionally scoped to legal open-audio sources such as Internet Archive open audio collections. Commercial music from Spotify, Apple Music, YouTube, SoundCloud, etc. should not be downloaded unless an official licensed API or user-owned local file flow is added.

The server enforces this on both search and download (see the Open-Audio Boundary section in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)). One caveat: `opensource_audio` (Community Audio) is user-uploaded and not rights-checked by the Internet Archive. Netlabels and the Live Music Archive are curated. Decide whether Community Audio should stay in the filter or be limited to items with a license URL.

## How To Run

Requires Node.js 18 or newer.

```bash
git clone https://github.com/ramilaribi/Party-DJ-booth.git
cd Party-DJ-booth
npm install
npm start
```

The existing local checkout is at `/Users/macbook/Desktop/party-dj-booth`.

Then open:

```text
http://localhost:4242
```

The terminal prints the phone remote URL using the Mac LAN IP.

## Key Files

```text
server.js
```

Local server, QR session endpoint, Socket.IO relay, search API, download API, local music serving.

```text
public/index.html
```

Single-page app markup for both Mac booth and phone remote.

```text
public/styles.css
```

Full visual design, desktop booth layout, mobile remote layout, responsive behavior.

```text
public/app.js
```

Client logic for booth/remote mode, playlist loading, audio playback, crossfade, queue rendering, visualizer, remote commands, search, and download actions.

```text
music-downloads/
```

Local folder where downloaded open-audio tracks are saved. It is ignored by git.

```text
.music-library.json
```

Local manifest for downloaded tracks. It is ignored by git.

## Phone App

The DJ remote is a home-screen web app (built 2026-10-10, see below), not a native app:

- The DJ QR code still opens the live remote right away. The remote itself shows how to add it to the home screen, so there's no separate install QR code or `/install` page.
- The saved icon opens `http://<mac-lan-ip>:4242/?remote=1&session=<code>`, already paired, and keeps working across restarts because the DJ code is saved.
- It still needs the Mac server running on the same Wi-Fi.

Why not more:

- **Full PWA (service worker, offline page, Chrome's Install button):** needs HTTPS. Phones reach the booth over plain http on the LAN, and a self-signed certificate would show warnings and still block service workers. A local certificate authority (like mkcert) installed on each phone would work, but it's a lot of setup for a party.
- **Native app:** iPhone can't install one from a QR code without the App Store, TestFlight, or MDM. Android can sideload an APK, but that adds trust friction.

## Recommended Next Dev Task

The network-safety issues from the code review are fixed.

**Done on 2026-10-09: YouTube search and play.** The owner asked for YouTube search, play, and download. Download was declined: it breaks YouTube's Terms of Service, usually copyright, and the Important Boundary above. Search and play use the official YouTube Data API v3 and IFrame player:

- `/api/youtube/search` on the server, with the key read from `.env` (gitignored, mode 600) and pairing required.
- Three decks with one interface: two audio decks and a YouTube deck, with a fade-out / fade-in dip for YouTube-to-YouTube. (Since replaced by two decks that each play files or YouTube; see the next entry.)
- Find Music has an Open audio / YouTube switch on the Mac and the phone, with Play now and Add to queue.
- Failure handling: player and start timeouts, refused videos skipped with a reason, Play now held until a running crossfade ends, and an ad-length guard for Auto DJ.

How it was verified:

- The search endpoint was tested against a mock of the YouTube Data API: results, durations, live streams dropped, missing key, invalid key, quota used up, too-short query, and pairing required. It was also tested once against the real API with the owner's key.
- In the booth, with the browser pane visible: a real search, Play now playing with sound (volume 100, time advancing in step with the booth), a YouTube-to-YouTube switch that loads the new video and fades back in, local to YouTube and YouTube to local crossfades with smooth volume ramps, pause, and the video shown above the overlay with no overlap.
- A video YouTube refuses in the test browser was skipped with its reason, and a video that couldn't start was skipped after 10 seconds without Auto DJ retrying it in a loop.
- Adding a video from the phone put it in the booth queue. The 16 network-safety checks still pass.

Bugs found and fixed while testing:

- Cue and Play now were silently dropped during a crossfade.
- Cueing then playing made YouTube fail with error 2 or stay cued.
- A YouTube-to-YouTube switch kept playing the old video.
- A failed YouTube video stayed on screen.
- Auto DJ retried a failing video every 10 seconds.

Not verified yet: a full party-length session, ads in practice, and the phone remote on a real phone.

**Done on 2026-10-09: voice control and master volume.**

- **Mac:** push-to-talk with the Web Speech API (Talk button or the V key).
- **Phone:** a command box filled by the phone keyboard's dictation key. The owner first agreed to local HTTPS, so the phone page could use the microphone directly. The keyboard route gives the same result with no certificate to install, so HTTPS was skipped. A Talk button appears on any page served securely.
- Commands are parsed in `public/voice.js` and always run on the booth. See Voice Commands in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
- "Louder" needed something to control, so there is now a master volume. It's a Web Audio gain after the analyser, also applied to the YouTube player, with sliders on the Mac and the phone.

How it was verified:

- 44 unit tests for the parser and song matching (`npm test`). They caught "one more night" matching the queued "One More Time", which raised the match bar to 75%.
- In the booth, typed commands: play, volume, quieter, mute/unmute, energy, modes, crossfade, Auto DJ, hype, a song from the queue, a song through YouTube (mock search), a song with no results, pause, and non-commands.
- With a stand-in speech recognizer: the V key, the listening state, interim text, picking the alternative that parses ("next sun" vs "next song"), and the blocked-microphone message.
- From a phone page: a typed command ran on the booth and its answer came back. A phone that joins later doesn't show an older answer.
- The 16 network-safety checks still pass.

Not verified yet: a real microphone (needs a person in the room), and phone keyboard dictation on a real phone.

**Done on 2026-10-09: DJ mixing.**

- **Each audio deck is a mixer channel:** 3-band EQ, a sweep filter, tempo ±8% with key lock, a hot cue, and Sync.
- **BPM and beat grids** are detected in the browser (`public/mixing.js`) and saved per track.
- **Auto mix** beat-matches crossfades when tempos are within 8% (half/double time included), then eases back to the song's own tempo.
- **Manual mix** adds a crossfader, per-deck Play, A/B load buttons in the queue, Auto fade, and an Auto DJ safety net. Next, Play now, and voice requests still work by fading to the free deck.
- **Voice:** "manual mix", "auto mix", and "fade".
- **Loops were left out on purpose.** Media elements can't seek without a small gap, so loops need an `AudioBufferSourceNode` playback engine. See Future Upgrade Ideas in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

How it was verified:

- 63 unit tests (`npm test`). BPM detection is checked on synthetic drum loops at 90–160 BPM, including hi-hats and noise, plus the beat offset, tempo matching, crossfader power, and filter curves. A test caught a 0.2% frame-rate rounding error that pushed beat positions 30 ms late; it was fixed.
- In the booth, with drum loops at 120/124/128/100 BPM:
  - BPMs detected as 120.2/124/128.
  - An Auto mix Next played the 124 BPM loop at 0.9694× with key lock, with beats within about 0.05 beat, then eased back to 100% over 8 seconds.
  - A 130.6 → 100 BPM change correctly skipped matching.
  - Manual mix: loading on B, Sync to −6.1%, and Auto fade across in 5 seconds with beats aligned and the outgoing deck paused.
  - Tempo, EQ, filter, and hot cue set and jump.
  - The safety net fading to the next song on its own.
  - A mode switch refused mid-fade, and switching back to Auto mix stopping the free deck.
  - No console errors.

Not verified yet: BPM detection on a real music library (the confidence threshold of 2 is a guess), and how the EQ sounds on real speakers.

**Done on 2026-10-09: YouTube in the mixer, transitions, platters, and faster ways to add music.** The owner reported three problems: the video looked small and stuck to the left, "the DJ doesn't work" with YouTube, and they wanted transitions and an easy way to add Raï or The Weeknd. Then they asked "why is there no disk?".

- **Hybrid decks:** decks A and B each play a file or a YouTube video (two YouTube players). YouTube-to-YouTube is now a real overlapping crossfade with both videos side by side; Manual mix, the crossfader, Auto fade, and cue all work with YouTube. YouTube decks grey out EQ, filter, tempo, and sync, and say why.
- **Video layout:** the video fills the stage width, centered, up to 70% of the window height.
- **Transitions:** Crossfade, Bass swap, Filter sweep, Echo out, Brake, Cut on the beat, and Mix it up, with a **Mix next** button, a picker on the Mac and the phone, a voice command, and a status line naming the last one used. Each deck's file channel gained an echo send for Echo out.
- **Platters:** a spinning vinyl platter per deck. Its speed follows the tempo, it shows the YouTube thumbnail as its label, and dragging it on a file nudges the tempo up to ±4%.
- **Adding music:** **Add all** on YouTube results, YouTube playlist import (`/api/youtube/playlist`, up to 100 videos, skipping non-embeddable and live ones), and recent-search buttons per device.
- **Fixed on the way:** the phone remote's panel had been showing on the Mac booth since the first version (`.remote-view { display: grid }` overrode `hidden`). A global `[hidden] { display: none !important }` now makes `hidden` authoritative.

How it was verified:

- 69 unit tests (new voice phrases for transitions).
- With drum loops (muted): every transition style ran to the end without errors, including Bass swap, Filter sweep, Cut on the beat beat-matched, Brake's rate falling 0.72 → 0.46 → 0.25 with key lock off then restored, and Mix it up choosing among the valid ones.
- With the real YouTube player (search mocked), on screen:
  - File → YouTube crossfade.
  - YouTube → YouTube with Cut, and with a 5-second Crossfade where both videos played side by side (two 471×265 players) before the new one filled the stage (952×535).
- Also checked: the phone's Transition picker changing the booth, the playlist endpoint (mocked: drops blocked and live videos, clear messages for a missing playlist and a bad link), Add all, and recent-search buttons.

Not verified yet: Manual mix with two YouTube decks on the crossfader, the platter nudge by hand, and how each transition sounds on real music.

**Done on 2026-10-10: backlog items 1 and 2 (see [docs/EXPERIENCE_UPGRADES.md](docs/EXPERIENCE_UPGRADES.md)).**

- **Real Play Next:** queue rows (Mac and phone) have **Play now** and **Play next**; YouTube results have Play now, Play next, and Add to queue; voice understands "play X next". Requests sit in `booth.upNext` in the order asked, outrank Auto DJ in `chooseNextIndex`, show "Up next" / "Up next #2" badges, and leave the list when they start (`rememberPlay`). **Cancel next** removes one. The phone's Play now now always plays.
- **Sound Check:** a **Sound check** button under the QR code (showing how many items are left) opens a checklist dialog with 11 rows: booth connected, audio unlocked, music loaded, volume up, phone paired, transitions confirmed, YouTube set up, YouTube started, voice used, screen wake lock, notifications confirmed. Rows update live and offer one-click fixes. Manual confirmations last for the day. `/api/session` now reports whether YouTube search is on.

How it was verified: 72 unit tests (new "play X next" phrases). In the booth: the checklist's starting states (volume at 0% flagged as a warning with a fix); Unlock audio, Sounds good, and Done turning their rows green and the counter dropping; two Play next requests getting "Up next" and "Up next #2" and taking over the Next readout from Auto DJ; Cancel next promoting the second request; no console errors.

Not verified yet: Keep awake on a real Mac (the screen wake lock needs a visible page), and Play next from a real phone.

**Done on 2026-10-10: backlog item 3, Guest Vote QR.**

- **Two codes:** a second random code for guests, new on every server start. The QR card has **DJ remote** and **Guests** tabs and switches to Guests by itself once the DJ's phone is paired. **Show big for guests** opens a full-screen guest code. The terminal prints the guest link too.
- **Guest page** (`/?guest=1&session=<guest code>`): now playing, the queue with one Vote per song (tap again to take it back), and a request box. No transport, sliders, voice, or search.
- **Server-side permissions:** the guest code only works with the `guest` role and opens no API route. `guestCommand()` lets through only vote, unvote, and request, rebuilds them from checked fields, stamps `role` and `voter` (the phone's address) last, and limits each address to 30 vote taps and 3 requests a minute. Commands now go only to the booth (`booth` room), so phones never receive each other's commands, and `download:ready` goes only to the booth too.
- **Booth:** one guest vote per song per phone (`track.voters`), and a **Song requests** card that merges duplicates (`requestKey()` in `voice.js`), flags requests already in the queue with **Play next**, offers **Search** and **Done**, and has a **Take song requests** switch. Guests' words stay on the booth; the shared status line only counts them.

How it was verified: 73 unit tests (new request-key test). A scripted test (35 checks) against a scratch copy of the server: guests with the right code connect; no code, a wrong code, the guest code as DJ or booth, and the DJ code as guest are refused; the guest code gets 403 from every API route and `/music`; 13 kinds of DJ command from a guest never reach the booth; a vote that claims `role: "remote"` and a fake voter arrives as a guest with the real address; bad track ids and one-letter requests are dropped; request text is cleaned and capped at 100 characters; the 3-request and 30-vote limits hold, with a notice to the phone; DJ commands still work and are stamped as DJ; phones receive no commands; `null` and string commands don't crash the server. The earlier 16-check security test still passes. In the browser: the guest view (DJ-only cards hidden, Vote only); a vote showing on both screens; a second vote from the same phone ignored and Voted taking it back; three requests merging into two, one matched to the queue, whose Play next gave it "Up next" on the guest's phone; the request limit message; the requests switch hiding the guest's request box; a DJ phone joining and the card switching to Guests; the big guest code; no horizontal scroll at phone width; no console errors.

Not verified yet: real phones on Wi-Fi (the in-app browser reached the scratch server at `localhost`, so every test guest had the same address).

**Done on 2026-10-10: backlog item 4, Better Phone Remote.**

- **Transport bar:** Prev, Play, Next, and Hype sit in a bar fixed to the bottom of the DJ phone's screen (safe-area aware), with a wider Play. Taps flash, and buzz where the Vibration API exists.
- **Now playing:** the next song (`nextTrackId` in the booth state), YouTube artwork behind the title (`videoId` in `publicTrack`), and four energy presets (Afterglow 15, Warmup 38, Groove 60, Peak 86, matching the voice modes).
- **Queue:** redrawn only when its rows change, so buttons stay put. The playing song shows "Now playing" instead of buttons. Play now is highlighted.
- **Sliders:** big thumbs with a filled track, and held while dragged plus 1.5 seconds, so the booth's echo can't move them. This fixes the old "Remote sliders jump while dragging" issue.
- **Connection banner:** Connecting / Reconnecting, The booth isn't open, or This link is out of date, with controls dimmed. `sendCommand()` drops commands while any of these show, instead of letting Socket.IO buffer them and fire them all on reconnect.
- **Requests on the DJ phone:** the booth sends its sorted request list with `display:requests`; the server passes it only to DJ phones (`remotes` room) and replays it to phones that join later. Play next and Done from the phone run the booth's own code; Search fills the phone's Find Music card. This fixes the old "Song requests only show on the Mac" issue.

How it was verified: 73 unit tests. A scripted test of the request list (9 checks): it reaches DJ phones on connect and on change, keeps only id, text, count, and match, trims long text and bad counts, caps at 30, never reaches guests, can't be set by phones, and turns junk into an empty list. The 35 guest checks and 16 security checks still pass. In the browser, at phone size: the bar fixed at the bottom with no horizontal scroll; a slider held at a value through several booth updates, then catching up after release; the same queue row element surviving 5 seconds of updates; Peak and Next reaching the booth; guests' requests appearing on the DJ phone, with Play next putting a song up next on both screens and Done clearing another; the booth closing (banner, dimmed controls, a dropped tap) and reopening; the server stopping (Reconnecting) and a Play pressed then not firing after the server came back; an old code over the Mac's network address showing This link is out of date. The DJ remote and a guest also worked over the Mac's network address (`192.168.1.14`), and two guests on different addresses gave a song 2 votes.

Not verified yet: a real iPhone and Android phone (touch drag on sliders, the safe-area bar, vibration).

**Done on 2026-10-10: backlog item 5, Party Recovery Button.**

- **Get music back** on the Mac (under the transport), on the DJ phone (under Now playing), and by voice ("get the music back", "fix the sound", "the music stopped"). In order, it unlocks audio, lets a transition finish or clears a stuck one, and brings a near-zero volume back up. It then puts the right deck up (Auto mix: stop a leftover deck; Manual mix: move the crossfader) and resets that deck's fader and effects. Last, it starts or restarts the song, rebuilding the YouTube player when needed, and skips a song that won't play. It reports what it fixed, or the one step left for a person.
- **Watchdog:** a song that should be playing but hasn't moved for 6 seconds (20 for YouTube) makes the button pulse on the Mac and phone. It doesn't act by itself.
- **Clearer failure message:** a song the browser can't play no longer says "Press Play on the Mac once to unlock audio"; it says the song couldn't play and to press Get music back.

How it was verified: 79 unit tests (6 new voice phrases). The 35 guest checks (now including `recover`, `requestPlayNext`, and `requestDone` from a guest), 9 request checks, and 16 security checks pass. On a scratch server with silent test songs:
- the phone's button starting the booth ("unlocked audio, started Alpha");
- volume at 0% coming back to 80% without restarting the song;
- a song frozen at 24 seconds making both buttons pulse within 8 seconds, then the phone's press restarting it at the same second, and Auto DJ carrying on into the next song;
- a corrupt file showing "Couldn't play Broken" and Get music back skipping it;
- the voice phrase;
- a press while everything was fine saying so without touching the song;
- Manual mix with the crossfader on the silent side moving it back;
- no console errors.

Not verified yet: the "browser is blocking sound" path (the in-app browser allows autoplay, so audio was never locked), rebuilding a YouTube player that really got stuck, and the watchdog during a YouTube ad.

**Done on 2026-10-10: backlog item 6, PWA Install Mode (as a home-screen web app).**

- **Saved DJ code:** `.party-session.json` (gitignored, mode 600) keeps the DJ code across restarts, so a home-screen remote stays paired. **New DJ code** on the booth's QR card (booth-only `POST /api/session/new-code`) replaces it and disconnects every DJ phone at once; their retry is refused and they show "This link is out of date". Guests still get a new code on every start.
- **Manifest and icons:** `/manifest.webmanifest` is built per phone, with a `start_url` that carries its link. `scripts/make-icons.mjs` (`npm run icons`) draws 192, 512, and 180 px icons from the favicon's shapes. iPhone meta tags open the saved icon full screen.
- **Install card:** on the DJ remote until it's added or dismissed, with iPhone or Android steps, and an Install button if a browser offers one.
- **Not built:** a service worker and offline page (need HTTPS), and a second install QR code (the remote explains installing itself).

How it was verified: 79 unit tests. A new scripted test (26 checks), which starts and restarts a scratch server:
- the code file is created with mode 600, the DJ code survives a restart, and the guest code doesn't
- a phone with the saved code reconnects, and last party's guest link is refused
- only the booth can make a new code (Wi-Fi, DJ-code, and cross-site attempts get 403)
- a new code is saved, signs paired phones out at once, refuses the old code, and accepts the new one
- the manifest is served as `application/manifest+json`, opens the booth, a DJ remote, or a guest page as linked, and falls back to the booth for sessions with odd characters or `//evil.example`
- all icons are served, and a damaged code file is replaced

The 35 guest, 9 request, and 16 security checks still pass. In the browser, at phone size over the Mac's network address:
- the phone's manifest link and paired start_url
- Android steps on the install card (after fixing iPad detection that caught the emulated phone)
- Not now staying dismissed after a reload
- the booth's New DJ code: confirm, new QR, the phone signed out with the out-of-date banner, then pairing with the new code
- no console errors

Not verified yet: adding the remote to a real iPhone's and Android phone's home screen, and how each opens it.

**Done on 2026-10-10: friends share music in turns (asked for by the owner).** At a party of about four friends, the owner wanted everyone to add music, but in an organized way, not by asking the DJ or holding the full remote.

- **Friends code:** a third QR tab, saved with the DJ code and replaced with **New friends code**. Friends type their name once, search YouTube (**Add to my turns**) or **Pick** a song from the queue, keep up to 3 waiting, and can **Remove** their own. They can vote, but not skip, pause, change the volume, download, or import playlists.
- **Fair turns:** `public/turns.js` orders the picks round and round (whoever waited longest since their last song goes next). Order of play: the DJ's Up next, then friends' turns, then Auto DJ. The booth shows the turns above the queue, each row shows "Name · turn N", and the DJ can **Drop pick** on the booth or phone.
- **Server:** `friendCommand()` rebuilds friends' commands and stamps who sent them; friends may search YouTube at 6 searches a minute and pick 12 times a minute. The booth's QR card goes to Friends (or the last public tab used) once the DJ phone pairs.

How it was verified: 85 unit tests (6 new for the turn order). A new scripted test (40 checks): codes and refusals, the friend's own id without its address, every API route but YouTube search refused, the search limit, 18 kinds of DJ or guest command never reaching the booth, picks stamped and rebuilt (spoofed role, id, and voter ignored; name cleaned), bad ids dropped, the pick limit with a notice, requests still only to DJ phones, and New friends code signing friends out while the DJ stays. The guest (35), request (9), security (16), and home-screen (26) suites pass. In the browser with two friends on different addresses and a DJ phone: names, three picks then the limit, another friend's pick shown as taken, the fair order on the booth and both phones, Remove, Drop, turns moving on after a song, the Friends QR tab and its big-screen code, YouTube search (against a stand-in API) adding a video as a friend's turn, and no console errors.

Not verified yet: real phones, and four friends picking at once during a real party.

**Done on 2026-10-10: one booth at a time.** The owner had the booth open in Chrome and in Claude's in-app browser at once, and both played (every phone command reached every booth window).

- **Server:** one booth socket is active. Commands, downloads, and request lists go only to it, and only its `display:state` and `display:requests` count. Another booth window gets `booth:standby`; "Use this window as the booth" sends `booth:takeover`. Phones count only the active booth, so closing it shows "The booth isn't open" instead of handing the music to another window by itself.
- **Booth:** a standby window stops both decks (YouTube too), can't be dismissed, and sends nothing. The tab remembers being the booth (session storage), so a reload or a server restart gives it its place back (`wasActive` in the handshake). A window that becomes the booth first gets back the YouTube songs from the server's copy of the queue.

How it was verified: 85 unit tests. A new scripted test (18 checks): the first window plays and the second waits; phones count one booth; commands reach only the playing one; a standby window can't change what phones see; takeover moves the booth and the commands; phones can't take over; closing the booth leaves none (and no crash); after a restart, the window that was the booth gets its place back. The friends (40), guest (35), request (9), security (16), and home-screen (26) suites pass. In the browser with two booth windows: the second showed the standby screen, Use this window moved the booth and brought back 2 YouTube songs, the first went quiet on standby, and reloading the booth kept its place.

**Done on 2026-12-11: queue sections (backlog item 7).** The queue on the booth and every phone (DJ, friends, guests) is split into Now, Up next, Later, and Played.

- **Up next** shows requests, then friends' turns, then the booth's own pick with why it's next ("Auto DJ pick: best match for energy N and votes" or "Next in the list"). The top row is always the song that really plays next.
- **Played** is folded by default, newest first, and stays open or closed while the queue redraws.
- Ordering is still Play now / Play next / Cancel next: no drag and drop, on purpose.
- `public/sections.js` holds the split, with 7 tests in `test/sections.test.js`.

How it was verified: 92 unit tests (7 new). In the browser on a test port with 5 YouTube songs: Now / Up next (Auto DJ pick with its reason) / Later on the booth; Play next moved a song into Up next and the Auto DJ pick back to Later; Play now moved the old song into Played; Played opens and closes; the DJ phone (mobile size) showed the same sections.

Not verified yet: friends' and guests' phones showing the sections, and a real party.

Also on 2026-12-11: downloads now count the 60 MB limit while streaming and remove their temp file when they fail.

Next in the backlog: item 8, Smart DJ Suggestions.

For the current experience-upgrade backlog, see [docs/EXPERIENCE_UPGRADES.md](docs/EXPERIENCE_UPGRADES.md). Suggested order:

1. Preflight / Sound Check Mode
2. Real Play Next
3. Guest Vote QR
4. Better Phone Remote
5. Party Recovery Button
6. PWA Install Mode
7. Queue Sections (done)
8. Smart DJ Suggestions
9. Theme / Venue Modes
10. Waveform Preview

On 2026-10-09 the owner asked for bigger features: YouTube search and playback, DJ mixing, and voice control. Their scope and order are still being agreed, so check with the owner before starting. Downloading from YouTube stays out of scope under the Important Boundary above.

The earlier plan was a PWA install mode:

- Add `public/manifest.webmanifest`.
- Add app icons.
- Add a lightweight service worker for shell caching.
- Add `/install` route or install overlay.
- Add second QR code in the Mac booth for install.
- Keep the existing controller QR unchanged.
- Make the PWA name something personal, for example `Brama Booth`.

Acceptance criteria:

- QR controller still opens the remote immediately.
- QR install page is readable on iPhone and Android.
- App can be added to home screen.
- Installed PWA opens directly into remote mode when the Mac server is available.
- If Mac server is unavailable, the installed app shows a clear reconnect state.

## Privacy / Visibility Requirement

User requested:

```text
Save the project, but do not make it available for all users and sessions on this Mac.
Make it visible only for team/dev Brama.
```

Current state:

- The source code was pushed to a **public** GitHub repository on 2026-10-09 at the owner's request: <https://github.com/ramilaribi/Party-DJ-booth>.
- Downloaded music (`music-downloads/`) and its manifest (`.music-library.json`) are gitignored and stay on the Mac.
- The local checkout is at `/Users/macbook/Desktop/party-dj-booth`, inside the owner's private Desktop folder.
- The app itself still runs only on the local network; nothing is deployed to a server.

Recommended access policy:

- Keep downloaded music ignored and local.
- Do not deploy the app to a public server.
- To limit the code to the Brama team, make the repository private and add team members as collaborators:

```bash
gh repo edit ramilaribi/Party-DJ-booth --visibility private --accept-visibility-change-consequences
```

- If a real `brama` macOS group exists, assign the local checkout to that group and use group-only permissions.
- If no group exists, keep handoff files private to the current macOS user.

Suggested macOS permission model for a real team group:

```bash
chgrp -R brama /Users/macbook/Desktop/party-dj-booth
chmod -R o-rwx /Users/macbook/Desktop/party-dj-booth
chmod -R g+rwX /Users/macbook/Desktop/party-dj-booth
```

Do not run this unless the `brama` group exists and is the intended team group.

## Current Open Questions

- Should the GitHub repository stay public, or become private for the Brama team?
- Is `Brama` an actual macOS group, a company/team name, or a project label?
- Should the future PWA be named `Brama Booth`, `Party DJ Booth`, or something more personal?

## Handoff Note

Do not change the core direction unless the owner asks:

This is a private local party booth for one person’s Mac and phone, not a public SaaS music product.
