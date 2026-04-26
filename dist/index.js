'use strict';

// headless-youtube — single-file CLI
// Read YouTube Shorts and videos from terminal via Chrome CDP + youtubei.v1 intercept.
// Mirrors architecture of headless-instagram / headless-twitter.
// Anti-doom-scroll: hard scroll cap, hard limit cap, STOP footer, no playback.

// puppeteer-core is required lazily inside connect() so --help works without install.
let puppeteer;
const { execSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// ─────────────────────────── platform / browser ───────────────────────────

const isMac = process.platform === 'darwin';
const home = os.homedir();
const xdgBin = path.join(home, '.local', 'bin');
const flatpakSystemBase = '/var/lib/flatpak/exports/bin';
const flatpakUserBase = path.join(home, '.local', 'share', 'flatpak', 'exports', 'bin');
const flatpakPaths = (id) => [path.join(flatpakSystemBase, id), path.join(flatpakUserBase, id)];

const BROWSERS = [
  {
    name: 'chrome',
    binaries: isMac
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
         '/opt/homebrew/bin/google-chrome', '/usr/local/bin/google-chrome',
         'google-chrome', 'google-chrome-stable']
      : ['google-chrome', 'google-chrome-stable', '/snap/bin/google-chrome',
         ...flatpakPaths('com.google.Chrome'), path.join(xdgBin, 'google-chrome')],
    profileDir: isMac
      ? path.join(home, 'Library', 'Application Support', 'Google', 'Chrome')
      : path.join(home, '.config', 'google-chrome'),
    debugDir: isMac
      ? path.join(home, 'Library', 'Application Support', 'Google', 'Chrome-Debug')
      : path.join(home, '.config', 'google-chrome-debug'),
    killNames: isMac ? ['Google Chrome'] : ['chrome', 'google-chrome'],
  },
  {
    name: 'chromium',
    binaries: isMac
      ? ['/Applications/Chromium.app/Contents/MacOS/Chromium',
         '/opt/homebrew/bin/chromium', '/usr/local/bin/chromium',
         'chromium', 'chromium-browser']
      : ['chromium-browser', 'chromium', '/snap/bin/chromium',
         ...flatpakPaths('org.chromium.Chromium'),
         path.join(xdgBin, 'chromium'), path.join(xdgBin, 'chromium-browser')],
    profileDir: isMac
      ? path.join(home, 'Library', 'Application Support', 'Chromium')
      : path.join(home, '.config', 'chromium'),
    debugDir: isMac
      ? path.join(home, 'Library', 'Application Support', 'Chromium-Debug')
      : path.join(home, '.config', 'chromium-debug'),
    killNames: isMac ? ['Chromium'] : ['chromium', 'chromium-browser'],
  },
  {
    name: 'brave',
    binaries: isMac
      ? ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
         '/opt/homebrew/bin/brave-browser', '/usr/local/bin/brave-browser',
         'brave', 'brave-browser']
      : ['brave-browser', 'brave', '/snap/bin/brave',
         ...flatpakPaths('com.brave.Browser'),
         path.join(xdgBin, 'brave-browser'), path.join(xdgBin, 'brave')],
    profileDir: isMac
      ? path.join(home, 'Library', 'Application Support', 'BraveSoftware', 'Brave-Browser')
      : path.join(home, '.config', 'BraveSoftware', 'Brave-Browser'),
    debugDir: isMac
      ? path.join(home, 'Library', 'Application Support', 'BraveSoftware', 'Brave-Browser-Debug')
      : path.join(home, '.config', 'BraveSoftware', 'Brave-Browser-Debug'),
    killNames: isMac ? ['Brave Browser'] : ['brave', 'brave-browser'],
  },
];

const VALID_BROWSERS = BROWSERS.map(b => b.name);

function isExecutable(bin) {
  if (bin.startsWith('/')) return fs.existsSync(bin);
  try { execSync(`command -v ${bin}`, { stdio: 'ignore', shell: '/bin/sh' }); return true; }
  catch { return false; }
}

function detectBrowser(name, override) {
  if (override) {
    const def = name ? BROWSERS.find(b => b.name === name) : BROWSERS[0];
    if (!def) return null;
    return { binary: override, profileDir: def.profileDir, debugDir: def.debugDir, killNames: def.killNames };
  }
  const candidates = name ? BROWSERS.filter(b => b.name === name) : BROWSERS;
  for (const def of candidates) {
    for (const bin of def.binaries) {
      if (isExecutable(bin)) {
        return { binary: bin, profileDir: def.profileDir, debugDir: def.debugDir, killNames: def.killNames };
      }
    }
  }
  return null;
}

function ensureDebugProfile(info) {
  if (fs.existsSync(path.join(info.debugDir, 'Default'))) return true;
  if (!fs.existsSync(path.join(info.profileDir, 'Default'))) {
    console.error('Error: No browser profile found to copy');
    console.error(`Expected: ${info.profileDir}/Default`);
    console.error('Override with BROWSER_PATH env var or --browser <chrome|chromium|brave>');
    return false;
  }
  console.error('First run: copying browser profile for CDP mode...');
  fs.mkdirSync(info.debugDir, { recursive: true });
  execSync(`cp -r "${info.profileDir}/Default" "${info.debugDir}/Default"`);
  try { execSync(`cp "${info.profileDir}/Local State" "${info.debugDir}/Local State"`); } catch {}
  console.error('Profile copied.');
  return true;
}

function isCdpReachable(url) {
  try { execSync(`curl -s --max-time 2 "${url}/json/version"`, { stdio: 'ignore' }); return true; }
  catch { return false; }
}

function killBrowserProcesses(info) {
  for (const name of info.killNames) {
    try { execSync(`killall -9 "${name}" 2>/dev/null`); } catch {}
  }
}

async function connect(cdpUrl, debug, browserName) {
  if (!isCdpReachable(cdpUrl)) {
    const port = new URL(cdpUrl).port || '9222';
    const info = detectBrowser(browserName, process.env.BROWSER_PATH || null);
    if (!info) {
      const searched = browserName ? `'${browserName}'` : 'chrome, chromium, brave';
      console.error(`Error: No supported browser found (searched: ${searched})`);
      process.exit(1);
    }
    if (debug) console.error(`[DEBUG] Using browser: ${info.binary}`);
    if (!ensureDebugProfile(info)) process.exit(1);
    killBrowserProcesses(info);
    try { fs.unlinkSync(path.join(info.debugDir, 'SingletonLock')); } catch {}

    console.error(`Launching browser with CDP on port ${port}...`);
    const child = spawn(info.binary, [
      `--remote-debugging-port=${port}`,
      '--remote-allow-origins=*',
      `--user-data-dir=${info.debugDir}`,
      '--no-first-run',
      '--restore-last-session',
    ], { stdio: 'ignore', detached: true });
    child.unref();

    for (let i = 0; i < 30; i++) {
      await new Promise(r => setTimeout(r, 500));
      if (isCdpReachable(cdpUrl)) { if (debug) console.error('[DEBUG] CDP ready'); break; }
      if (i === 29) { console.error('Error: CDP not responding after 15s'); process.exit(1); }
    }
  } else if (debug) {
    console.error('[DEBUG] CDP already reachable');
  }

  if (!puppeteer) {
    try { puppeteer = require('puppeteer-core'); }
    catch (e) {
      console.error('Error: puppeteer-core is not installed.');
      console.error('Run: cd ~/.claude/skills/headless-youtube && npm install');
      process.exit(1);
    }
  }
  const browser = await puppeteer.connect({ browserURL: cdpUrl });
  const page = await browser.newPage();
  return { browser, page };
}

// ─────────────────────────── read-only guards ───────────────────────────

const MUTATION_PATH_PATTERNS = [
  /\/youtubei\/v1\/like\b/i,
  /\/youtubei\/v1\/comment\b/i,
  /\/youtubei\/v1\/subscription\b/i,
  /\/youtubei\/v1\/feedback\b/i,
  /\/youtubei\/v1\/notification\b/i,
  /\/youtubei\/v1\/share\b/i,
  /\/youtubei\/v1\/playlist\/(create|update|delete|edit)/i,
  /\/youtubei\/v1\/account\b/i,
  /\/youtubei\/v1\/flag\b/i,
  /\/youtubei\/v1\/live_chat\b/i,
  /\/youtubei\/v1\/reel\/reel_item_action/i,
  /\/youtubei\/v1\/reel\/reel_item_watch_action/i,
  /\/youtubei\/v1\/log_event\b/i,
  /\/api\/stats\/(qoe|playback|atr|watchtime)/i,
  /\/api\/stats\/delayplay/i,
  /\/youtubei\/v1\/att\/log/i,
  /\/youtubei\/v1\/updated_metadata/i,
  /\/youtubei\/v1\/get_account_switcher_endpoint/i,
];

const MUTATION_QUERY_KEYWORDS = [
  'like', 'dislike', 'subscribe', 'unsubscribe', 'comment', 'reply',
  'flag', 'report', 'addto', 'remove', 'create', 'delete', 'share',
  'broadcast', 'publish',
];

function isMutationUrl(url) {
  if (MUTATION_PATH_PATTERNS.some(re => re.test(url))) return true;
  try {
    const u = new URL(url);
    const action = (u.searchParams.get('action') || '').toLowerCase();
    if (action && MUTATION_QUERY_KEYWORDS.some(k => action.includes(k))) return true;
  } catch {}
  return false;
}

async function installReadOnlyGuards(page) {
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const method = request.method().toUpperCase();
    const url = request.url();
    if (method === 'PUT' || method === 'DELETE' || method === 'PATCH') {
      request.abort('blockedbyclient'); return;
    }
    if (method === 'POST' && isMutationUrl(url)) {
      request.abort('blockedbyclient'); return;
    }
    request.continue();
  });

  await page.evaluateOnNewDocument(`(() => {
    const BLOCKED = ['click','submit','input','change','keydown','keypress','keyup','pointerdown','pointerup','mousedown','mouseup','touchstart','touchend'];
    const orig = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function(type, listener, opts) {
      if (BLOCKED.includes(type)) return orig.call(this, type, () => {}, opts);
      return orig.call(this, type, listener, opts);
    };
    HTMLFormElement.prototype.submit = () => {};
    HTMLFormElement.prototype.requestSubmit = () => {};
    if (navigator.sendBeacon) navigator.sendBeacon = () => true;
    // Mute media so even if a video starts on a /watch URL there's no audio.
    document.addEventListener('loadedmetadata', (e) => {
      const t = e.target;
      if (t && t.tagName === 'VIDEO') { try { t.muted = true; t.pause(); } catch {} }
    }, true);
  })()`);
}

async function autoScroll(page, maxScrolls, delayMs) {
  for (let i = 0; i < maxScrolls; i++) {
    await page.evaluate('window.scrollBy(0, window.innerHeight * 2)');
    await new Promise(r => setTimeout(r, delayMs));
  }
}

// ─────────────────────────── extraction ───────────────────────────

function runsToText(runs) {
  if (!runs) return '';
  if (typeof runs === 'string') return runs;
  if (runs.simpleText) return runs.simpleText;
  if (Array.isArray(runs.runs)) return runs.runs.map(r => r.text || '').join('');
  if (Array.isArray(runs)) return runs.map(r => r.text || '').join('');
  if (runs.content) return String(runs.content);
  return '';
}

function parseCount(text) {
  if (!text) return 0;
  const s = String(text).trim().toLowerCase().replace(/,/g, '').replace(/\s/g, '');
  const m = s.match(/^([\d.]+)\s*([kmb])?/);
  if (!m) return 0;
  const n = parseFloat(m[1]);
  const mult = m[2] === 'k' ? 1e3 : m[2] === 'm' ? 1e6 : m[2] === 'b' ? 1e9 : 1;
  return Math.round(n * mult);
}

function parseDuration(text) {
  if (!text) return 0;
  const parts = String(text).split(':').map(s => parseInt(s, 10)).filter(n => !isNaN(n));
  if (!parts.length) return 0;
  let sec = 0;
  for (const p of parts) sec = sec * 60 + p;
  return sec;
}

function detectLang(text) {
  if (!text) return 'unknown';
  const sample = text.slice(0, 200);
  if (/[぀-ゟ゠-ヿ]/.test(sample)) return 'ja';
  if (/[一-鿿]/.test(sample)) return 'zh';
  if (/[가-힯]/.test(sample)) return 'ko';
  if (/[؀-ۿ]/.test(sample)) return 'ar';
  if (/[ऀ-ॿ]/.test(sample)) return 'hi';
  if (/[઀-૿]/.test(sample)) return 'gu';
  if (/[Ѐ-ӿ]/.test(sample)) return 'ru';
  if (/[a-zA-Z]/.test(sample)) return 'en';
  return 'unknown';
}

// Pull a video object out of any of the common YouTube renderer shapes.
function pullVideoFromRenderer(node) {
  if (!node || typeof node !== 'object') return null;

  // Standard video renderer (search/browse/related)
  if (node.videoId && (node.title || node.headline)) {
    const title = runsToText(node.title) || runsToText(node.headline);
    if (!title) return null;
    const channel = runsToText(node.longBylineText) || runsToText(node.shortBylineText) || '';
    const desc = runsToText(node.descriptionSnippet) || runsToText(node.detailedMetadataSnippets?.[0]?.snippetText) || '';
    const viewsText = runsToText(node.viewCountText) || runsToText(node.shortViewCountText) || '';
    const lengthText = runsToText(node.lengthText) ||
      runsToText(node.thumbnailOverlays?.find?.(o => o?.thumbnailOverlayTimeStatusRenderer)?.thumbnailOverlayTimeStatusRenderer?.text) || '';
    const published = runsToText(node.publishedTimeText) || '';
    const isLive = !!(node.badges || []).find?.(b => /LIVE/i.test(JSON.stringify(b || '')));
    return {
      id: node.videoId,
      kind: 'video',
      title,
      channel,
      desc: desc.slice(0, 500),
      lang: detectLang(`${title} ${desc}`),
      views: parseCount(viewsText),
      viewsText,
      duration: parseDuration(lengthText),
      lengthText,
      published,
      isLive,
      url: `https://www.youtube.com/watch?v=${node.videoId}`,
    };
  }

  // Shorts lockup (newer shape)
  if (node.entityId && node.onTap?.innertubeCommand?.reelWatchEndpoint) {
    const id = node.onTap.innertubeCommand.reelWatchEndpoint.videoId;
    const title = runsToText(node.overlayMetadata?.primaryText) || '';
    const viewsText = runsToText(node.overlayMetadata?.secondaryText) || '';
    // accessibilityText shape: "<title>, by <channel>, <duration>, <views>, <when>"
    // Try to extract channel from it; fall back to empty.
    const accText = typeof node.accessibilityText === 'string' ? node.accessibilityText : '';
    let channel = '';
    const byMatch = accText.match(/,\s*by\s+(.+?)\s*,/i);
    if (byMatch) channel = byMatch[1].trim();
    if (!id) return null;
    return {
      id, kind: 'short', title, channel, desc: '',
      lang: detectLang(title),
      views: parseCount(viewsText), viewsText,
      duration: 0, lengthText: '#shorts',
      published: '', isLive: false,
      url: `https://www.youtube.com/shorts/${id}`,
    };
  }

  // Older reelItemRenderer
  if (node.videoId && node.headline && node.viewCountText && node.navigationEndpoint?.reelWatchEndpoint) {
    const title = runsToText(node.headline);
    const viewsText = runsToText(node.viewCountText);
    return {
      id: node.videoId, kind: 'short', title, channel: '', desc: '',
      lang: detectLang(title),
      views: parseCount(viewsText), viewsText,
      duration: 0, lengthText: '#shorts',
      published: '', isLive: false,
      url: `https://www.youtube.com/shorts/${node.videoId}`,
    };
  }

  return null;
}

function extractVideosFrom(data, debug) {
  const videos = [];
  const seen = new Set();
  let nodeCount = 0;

  const walk = (obj, depth = 0) => {
    if (!obj || typeof obj !== 'object' || depth > 30) return;
    nodeCount++;

    const v = pullVideoFromRenderer(obj);
    if (v && !seen.has(v.id)) {
      seen.add(v.id);
      videos.push(v);
    }

    if (Array.isArray(obj)) {
      for (const child of obj) walk(child, depth + 1);
    } else {
      for (const k of Object.keys(obj)) walk(obj[k], depth + 1);
    }
  };

  walk(data);
  if (debug) console.error(`[DEBUG] Walked ${nodeCount} nodes, extracted ${videos.length} unique videos`);
  return videos;
}

// ─────────────────────────── tech filter ───────────────────────────

const TECH_INTRO_SIGNALS = {
  strong: [
    /\bjust\s+(launched|released|shipped|dropped|announced)\b/i,
    /\bintroduc(ing|es?)\b/i,
    /\bnew\s+(tool|framework|library|api|feature|release|version|update|model)\b/i,
    /\bv\d+\.\d+/,
    /\bopen[\s-]?sourced?\b/i,
    /\bgame[\s-]?changer\b/i,
    /\byou\s+need\s+to\s+(try|know|see)\b/i,
    /\bbest\s+(?:new\s+)?(?:tool|framework|library|model|ide)/i,
    /\breplace[sd]?\s+(my|your|the)\b/i,
    /\bbetter\s+than\s+\w+/i,
    /\bstop\s+using\b/i,
    /\b(tutorial|crash\s?course|deep\s?dive|explained|walkthrough)\b/i,
  ],
  domain: [
    /\b(react|vue|svelte|angular|next\.?js|nuxt|remix|astro|flutter)\b/i,
    /\b(python|javascript|typescript|rust|golang?|swift|kotlin|c\+\+|zig)\b/i,
    /\b(api|sdk|cli|npm|pip|cargo|docker|kubernetes|k8s|wasm)\b/i,
    /\b(ai|llm|gpt|claude|openai|anthropic|hugging\s?face|gemini|llama|mistral)\b/i,
    /\b(saas|startup|devtool|dev\s?tool|developer|sde|software\s?engineer)\b/i,
    /\b(github|vscode|cursor|copilot|vercel|supabase|firebase|neovim)\b/i,
    /\b(database|backend|frontend|fullstack|full[\s-]stack|distributed)\b/i,
    /\b(machine\s?learning|deep\s?learning|neural\s?net|transformer|rag|agent)\b/i,
    /\b(cloud|aws|gcp|azure|serverless|lambda|terraform)\b/i,
    /\b(linux|kernel|systems?\s?programming|compiler|gpu|cuda|ebpf|risc-?v)\b/i,
    /\b(no[\s-]?code|low[\s-]?code|automation|n8n|zapier)\b/i,
  ],
};

const TECH_CHANNELS = new Set([
  'fireship', 'theprimeagen', 'thecodingtrain', 'fireshipdev',
  'thenewstack', 'computerphile', 'twominutepapers', 'yannic kilcher',
  'andrej karpathy', 'sebastian raschka', 'hugging face', 'web dev simplified',
  'theo - t3.gg', 'level up coding', 'beyond fireship', 'corey schafer',
  'sentdex', 'hardware unboxed', 'gamers nexus', 'asianometry',
  'low level learning', 'low byte productions', 'jonas tyroller',
  'lex fridman', 'practical engineering', 'real engineering',
]);

function isTechVideo(v) {
  const text = `${v.title} ${v.desc} ${v.channel}`.toLowerCase();
  const hasStrong = TECH_INTRO_SIGNALS.strong.some(rx => rx.test(text));
  const hasDomain = TECH_INTRO_SIGNALS.domain.some(rx => rx.test(text));
  if (hasStrong && hasDomain) return true;
  if (TECH_CHANNELS.has(v.channel.toLowerCase())) return true;
  // Two domain hits alone are enough (e.g. "Python tutorial: build a CLI")
  let domainHits = 0;
  for (const rx of TECH_INTRO_SIGNALS.domain) if (rx.test(text)) domainHits++;
  return domainHits >= 2;
}

// ─────────────────────────── format ───────────────────────────

function formatCount(n) {
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'm';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k';
  return String(n);
}

function formatDuration(sec) {
  if (!sec) return '';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function classify(v) {
  const text = `${v.title} ${v.desc} ${v.channel}`.toLowerCase();
  let topic = 'General';
  if (/\b(claude|gpt|llm|anthropic|openai|chatgpt|gemini|llama|mistral)\b/i.test(text)) topic = 'AI/LLM';
  else if (/\b(devtool|cli|vscode|cursor|github|copilot|terminal|neovim)\b/i.test(text)) topic = 'DevTools';
  else if (/\b(react|next|vue|svelte|frontend|css|html|tailwind|flutter)\b/i.test(text)) topic = 'Frontend';
  else if (/\b(python|rust|golang|backend|api|sdk|database|distributed)\b/i.test(text)) topic = 'Backend';
  else if (/\b(linux|kernel|gpu|cuda|systems|compiler|risc)\b/i.test(text)) topic = 'Systems';
  else if (/\b(saas|startup|builder|launch|founder)\b/i.test(text)) topic = 'Startup';
  else if (/\b(tutorial|crash\s?course|explained|walkthrough)\b/i.test(text)) topic = 'Learning';

  let priority = 'P3';
  const hasIntro = TECH_INTRO_SIGNALS.strong.some(rx => rx.test(text));
  const hasDomain = TECH_INTRO_SIGNALS.domain.some(rx => rx.test(text));
  if (hasIntro && hasDomain) priority = 'P0';
  else if (hasDomain && v.views > 100000) priority = 'P1';
  else if (hasDomain) priority = 'P2';
  return { priority, topic };
}

function padRight(s, w) { return s + ' '.repeat(Math.max(0, w - s.length)); }
function wrap(text, w) {
  const out = [];
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    let cur = '';
    for (const word of line.split(/\s+/)) {
      if ((cur + ' ' + word).trim().length <= w) cur = (cur + ' ' + word).trim();
      else { if (cur) out.push(cur); cur = word.length > w ? word.slice(0, w) : word; }
    }
    if (cur) out.push(cur);
  }
  return out;
}

function formatJSON(videos, config) {
  return JSON.stringify({
    source: 'youtube',
    mode: config.mode,
    query: config.query,
    count: videos.length,
    videos,
  });
}

function formatTUI(videos, config) {
  const lines = [''];
  const W = 76;
  const inner = W - 2;

  const titleMap = {
    shorts: 'YouTube Shorts',
    search: `YouTube search "${config.query}"`,
    channel: `YouTube @${config.query}`,
    trending: 'YouTube Trending',
    home: 'YouTube Home',
    subscriptions: 'YouTube Subscriptions',
    watch: `YouTube watch ${config.query}`,
    playlist: `YouTube playlist ${config.query}`,
  };

  lines.push('═'.repeat(W));
  lines.push(`  ${titleMap[config.mode] || 'YouTube'} — ${videos.length} videos`);
  lines.push('═'.repeat(W));
  lines.push('');

  videos.forEach((v, idx) => {
    const { priority, topic } = classify(v);
    const tag = `[${priority}] ${topic}`;
    const kindTag = v.kind === 'short' ? '◇ short' : v.isLive ? '● LIVE' : '▶ video';
    const head = ` ${kindTag}  #${idx + 1}  ${v.channel || 'unknown'}`;
    const headLine = padRight(head, inner - tag.length - 1) + tag + ' ';

    const dur = v.kind === 'short' ? '#shorts' : (formatDuration(v.duration) || v.lengthText || '');
    const stats = `       ▶ ${formatCount(v.views)} views   ⏱ ${dur}`;
    const right = v.published || '';
    const statsLine = padRight(stats, inner - right.length - 1) + right + ' ';

    lines.push('┌' + '─'.repeat(inner) + '┐');
    lines.push('│' + padRight(headLine, inner) + '│');
    lines.push('│' + padRight(statsLine, inner) + '│');
    lines.push('│' + ' '.repeat(inner) + '│');

    const titleLines = wrap(v.title, inner - 4);
    titleLines.slice(0, 2).forEach(t => {
      lines.push('│  ' + padRight(t, inner - 2) + '│');
    });

    if (v.desc) {
      const descLines = wrap(v.desc, inner - 4);
      descLines.slice(0, 2).forEach(d => {
        lines.push('│  ' + padRight(d, inner - 2) + '│');
      });
    }

    lines.push('│' + ' '.repeat(inner) + '│');
    const url = '  → ' + v.url;
    const urlT = url.length > inner ? url.slice(0, inner - 3) + '...' : url;
    lines.push('│' + padRight(urlT, inner) + '│');
    lines.push('└' + '─'.repeat(inner) + '┘');
    lines.push('');
  });

  // Anti-doom-scroll footer
  lines.push('━'.repeat(W));
  lines.push(`  STOP. ${videos.length} item${videos.length === 1 ? '' : 's'} read. Close terminal. Do not open YouTube.`);
  lines.push('━'.repeat(W));
  lines.push('');

  return lines.join('\n');
}

// ─────────────────────────── CLI ───────────────────────────

const VALID_MODES = ['shorts', 'search', 'channel', 'trending', 'home', 'subscriptions', 'watch', 'playlist'];

function getArgValue(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

function showHelp() {
  console.log(`
headless-youtube — YouTube reader via Chrome CDP. Read-only. Anti-doom-scroll.

USAGE:
  headless-youtube [SOURCE] [MODE] [QUERY] [LIMIT] [OPTIONS]

ARGUMENTS:
  SOURCE    youtube (default)
  MODE      shorts | search | channel | trending | home | subscriptions | watch | playlist
  QUERY     search term, channel handle (with or without @), videoId, or playlistId
  LIMIT     number of videos (default: 15, hard max: 50 — anti-doom-scroll)

OPTIONS:
  --cdp-url URL          CDP endpoint (default: http://localhost:9222)
  --browser NAME         chrome | chromium | brave (default: auto-detect)
  --lang LANG            filter by language (en, es, ja, hi, gu, zh, ko, ...)
  --json                 output as JSON
  --no-card              standard list output
  --no-filter            skip tech filter, return all videos
  --max-scrolls N        scroll iterations (default: 4, hard max: 8)
  --debug                show network endpoints and extraction details
  --help                 show this message

EXAMPLES:
  headless-youtube youtube shorts '' 15 --lang en
  headless-youtube youtube search "rust async tutorial" 10
  headless-youtube youtube channel fireship 10
  headless-youtube youtube channel @theprimeagen 10
  headless-youtube youtube trending '' 15
  headless-youtube youtube home '' 15
  headless-youtube youtube subscriptions '' 15
  headless-youtube youtube watch dQw4w9WgXcQ 1 --json
  headless-youtube youtube search "ai agents" 20 --json
  headless-youtube youtube shorts '' 30 --no-filter

WHY ANTI-DOOM-SCROLL:
  • Hard cap on results (50 max) and scroll iterations (8 max)
  • Video element is force-muted and paused on load
  • No "open in browser" button. No autoplay. No watch UI.
  • STOP footer printed after every fetch
  • Cannot like, subscribe, comment — read-only by design

READ-ONLY:
  • Blocks POST to like/subscribe/comment/feedback/playlist-mutation endpoints
  • Freezes click/submit/input events at the DOM
  • Reads JSON responses directly (no DOM scraping, no clicks)
`);
}

function parseArgs() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    showHelp(); process.exit(0);
  }

  const mode = process.argv[3] || 'shorts';
  if (!VALID_MODES.includes(mode)) {
    console.error(`Error: Invalid mode '${mode}'. Valid: ${VALID_MODES.join(', ')}`);
    process.exit(1);
  }

  const limitRaw = process.argv[5];
  let limit = parseInt(limitRaw || '15', 10);
  if (isNaN(limit) || limit < 1) {
    console.error(`Error: LIMIT must be a positive number, got '${limitRaw}'`);
    process.exit(1);
  }
  if (limit > 50) {
    console.error(`Note: LIMIT capped at 50 (anti-doom-scroll). Was ${limit}.`);
    limit = 50;
  }

  const query = process.argv[4] || '';
  if (['search', 'channel', 'watch', 'playlist'].includes(mode) && !query) {
    console.error(`Error: MODE '${mode}' requires QUERY argument`);
    process.exit(1);
  }

  const browserRaw = getArgValue('--browser', '');
  if (browserRaw && !VALID_BROWSERS.includes(browserRaw)) {
    console.error(`Error: Invalid --browser '${browserRaw}'. Valid: ${VALID_BROWSERS.join(', ')}`);
    process.exit(1);
  }

  let maxScrolls = parseInt(getArgValue('--max-scrolls', '4'), 10);
  if (isNaN(maxScrolls) || maxScrolls < 0) maxScrolls = 4;
  if (maxScrolls > 8) {
    console.error(`Note: --max-scrolls capped at 8 (anti-doom-scroll). Was ${maxScrolls}.`);
    maxScrolls = 8;
  }

  const langRaw = getArgValue('--lang', '');

  return {
    source: process.argv[2] || 'youtube',
    mode,
    query,
    limit,
    lang: langRaw ? langRaw.toLowerCase() : null,
    cdpUrl: getArgValue('--cdp-url', 'http://localhost:9222'),
    json: process.argv.includes('--json'),
    card: !process.argv.includes('--no-card'),
    debug: process.argv.includes('--debug'),
    browser: browserRaw || null,
    techOnly: !process.argv.includes('--no-filter'),
    maxScrolls,
  };
}

// ─────────────────────────── orchestration ───────────────────────────

function targetUrlFor(config) {
  const q = encodeURIComponent(config.query || '');
  switch (config.mode) {
    case 'shorts': return 'https://www.youtube.com/shorts';
    case 'search': return `https://www.youtube.com/results?search_query=${q}`;
    case 'channel': {
      const handle = config.query.startsWith('@') ? config.query : `@${config.query}`;
      return `https://www.youtube.com/${handle}/videos`;
    }
    case 'trending': return 'https://www.youtube.com/feed/trending';
    case 'home': return 'https://www.youtube.com/';
    case 'subscriptions': return 'https://www.youtube.com/feed/subscriptions';
    case 'watch': return `https://www.youtube.com/watch?v=${config.query}`;
    case 'playlist': return `https://www.youtube.com/playlist?list=${config.query}`;
    default: return 'https://www.youtube.com/';
  }
}

async function run() {
  const config = parseArgs();
  const { browser, page } = await connect(config.cdpUrl, config.debug, config.browser);

  try {
    await installReadOnlyGuards(page);

    const captured = [];
    const seenUrls = new Set();

    page.on('response', async (response) => {
      const ct = response.headers()['content-type'] || '';
      if (!ct.includes('application/json')) return;
      const url = response.url();
      // Only collect youtubei API and ytInitialData fetches.
      if (!/\/youtubei\/v1\//.test(url)) return;
      if (!seenUrls.has(url)) {
        seenUrls.add(url);
        if (config.debug) console.error(`[DEBUG] XHR: ${url.substring(0, 140)}`);
      }
      try {
        const text = await response.text();
        captured.push(JSON.parse(text));
      } catch {}
    });

    const gotoUrl = targetUrlFor(config);
    if (config.debug) console.error(`[DEBUG] Navigating to: ${gotoUrl}`);

    await page.goto(gotoUrl, { waitUntil: 'networkidle2', timeout: 30000 });
    if (config.debug) console.error('[DEBUG] Page loaded');

    // Pull ytInitialData out of the page HTML — first paint of videos lives there.
    try {
      const initialData = await page.evaluate(`(() => {
        return window.ytInitialData ? JSON.parse(JSON.stringify(window.ytInitialData)) : null;
      })()`);
      if (initialData) captured.push(initialData);
    } catch {}

    if (config.mode !== 'watch') {
      await autoScroll(page, config.maxScrolls, 1500);
    }

    await new Promise(r => setTimeout(r, 1500));

    let videos = [];
    for (const data of captured) {
      videos.push(...extractVideosFrom(data, config.debug));
    }

    // Dedupe across captures
    const seenIds = new Set();
    videos = videos.filter(v => {
      if (seenIds.has(v.id)) return false;
      seenIds.add(v.id);
      return true;
    });

    if (config.debug) console.error(`[DEBUG] Total unique videos: ${videos.length}`);

    if (config.lang) {
      const before = videos.length;
      videos = videos.filter(v => v.lang === config.lang);
      if (config.debug) console.error(`[DEBUG] Lang filter '${config.lang}': ${before} → ${videos.length}`);
    }

    if (config.techOnly && config.mode !== 'watch') {
      const before = videos.length;
      videos = videos.filter(isTechVideo);
      if (config.debug) console.error(`[DEBUG] Tech filter: ${before} → ${videos.length}`);
    }

    // For shorts mode, prefer items that look like shorts
    if (config.mode === 'shorts') {
      const shorts = videos.filter(v => v.kind === 'short');
      if (shorts.length) videos = shorts;
    }

    const result = videos.slice(0, config.limit);
    if (config.json) process.stdout.write(formatJSON(result, config));
    else process.stdout.write(formatTUI(result, config));
  } finally {
    try { await page.close(); } catch {}
    try { browser.disconnect(); } catch {}
  }
}

run().catch((e) => {
  console.error(`Error: ${e && e.message ? e.message : e}`);
  process.exit(1);
});
