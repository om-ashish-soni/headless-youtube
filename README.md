# headless-youtube

Read YouTube Shorts and videos from your terminal. Chrome CDP, `youtubei/v1` JSON intercept. Tech videos only by default. Anti-doom-scroll. Zero API keys. Zero mutations. Read-only by design.

> Sister skills: [headless-twitter](../headless-twitter), [headless-instagram](../headless-instagram). Same architecture (Chrome CDP, JSON intercept, 3-layer read-only guards), tuned for YouTube's `youtubei` internal API.

## Why

Shorts and YouTube videos carry real signal — launches, tutorials, deep-dives. But the YouTube app is designed to keep you in the feed. This tool gives you the **metadata only**: titles, channels, view counts, descriptions, URLs. You decide what's worth opening on a real screen later. The tool refuses to play anything, refuses to scroll forever, and ends every fetch with a STOP reminder.

## Install

```bash
cd ~/.claude/skills/headless-youtube
npm install
npm link        # exposes the `headless-youtube` binary on PATH
```

Or, if published:

```bash
npm install -g headless-youtube
```

No browser download needed — uses your installed Chrome/Chromium/Brave.

## Usage

```bash
# Tech shorts (default 15, capped at 50)
headless-youtube youtube shorts '' 15 --lang en

# Search
headless-youtube youtube search "rust async tutorial" 10

# Channel
headless-youtube youtube channel @theprimeagen 10

# Trending / Home / Subscriptions
headless-youtube youtube trending '' 15
headless-youtube youtube home '' 15
headless-youtube youtube subscriptions '' 15

# Single video metadata
headless-youtube youtube watch dQw4w9WgXcQ 1 --json

# Bypass tech filter
headless-youtube youtube shorts '' 30 --no-filter

# JSON for piping
headless-youtube youtube search "ai agents" 20 --json
```

See `headless-youtube --help` for all flags.

## How

1. Connects to your running Chrome via CDP (auto-launches with debug port if not running).
2. Installs three layers of read-only guards:
   - **Network:** blocks every `POST/PUT/DELETE/PATCH` to `youtubei/v1/like`, `subscription`, `comment`, `feedback`, `share`, `playlist/{create,update,delete}`, `log_event`, watchtime/qoe, etc.
   - **DOM:** freezes `click`, `submit`, `input`, `keydown`, pointer/mouse/touch events.
   - **Code:** zero `page.click` / `page.fill` / `page.type` calls.
3. Navigates to the requested page, pulls `window.ytInitialData`, intercepts subsequent `youtubei/v1/*` JSON responses.
4. Auto-scrolls a bounded number of times (≤8) to load more cards.
5. Walks every JSON node looking for `videoRenderer`, `shortsLockupViewModel`, `reelItemRenderer`, etc., and pulls out a normalized record.
6. Filters by language and by tech-intro signals.
7. Prints TUI cards and a STOP footer. Closes the tab. Browser stays running.

## Anti-Doom-Scroll Guarantees

- Hard cap on results: `LIMIT` is silently clamped to 50.
- Hard cap on scrolls: `--max-scrolls` is silently clamped to 8.
- Every `<video>` element on the page is force-muted and paused on `loadedmetadata`.
- No autoplay, no thumbnails, no clickable UI in the output — text and URLs only.
- STOP footer printed after every fetch.
- Read-only network layer means even if the page tries to log a watch event, it's blocked.

## License

MIT
