// Discord webhook bot for the Department of State (DoS) Roblox group.
// Auto-updated message (every run): "Department of State chain of command"
// card with the ownership, government and department leadership.
// Usage: node index.js        -> continuous loop
//        node index.js --once -> one update, then exit

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const ENV_FILE = path.join(ROOT, '.env');
const STATE_FILE = path.join(ROOT, '.state.json');
const EMBLEM_FILE = path.join(ROOT, 'assets', 'dos-emblem.png');
const EMBLEM_NAME = 'dos-emblem.png';

if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

const WEBHOOK_URL = (process.env.WEBHOOK_URL || '').trim();
const GROUP_ID = (process.env.GROUP_ID || '530551373').trim();
const POLL_SECONDS = Math.max(15, Number(process.env.POLL_SECONDS) || 300);
const ENV_MESSAGE_ID = (process.env.MESSAGE_ID || '').trim();
const ENV_CREDIT_MESSAGE_ID = (process.env.CREDIT_MESSAGE_ID || '').trim();
const ONCE = process.argv.includes('--once');
// In loop mode, stop cleanly after this many minutes (0 = run forever).
// Used by GitHub Actions to run a long job on an hourly schedule.
const RUN_MINUTES = Math.max(0, Number(process.env.RUN_MINUTES) || 0);

if (!WEBHOOK_URL) {
  console.error('WEBHOOK_URL is missing: add it to the .env file');
  process.exit(1);
}

function parseWebhook(url) {
  const clean = url.split('?')[0].replace(/\/+$/, '');
  const m = clean.match(/\/api\/webhooks\/(\d+)\/([^/]+)$/);
  if (!m) throw new Error('WEBHOOK_URL is not valid');
  return { id: m[1], token: m[2], base: `https://discord.com/api/webhooks/${m[1]}/${m[2]}` };
}
const WEBHOOK = parseWebhook(WEBHOOK_URL);

const VACANT = '[ VACANT ]';
const CREDIT_TEXT = 'Made by giovaAklones';
const EMBED_COLOR = 0x1797ca;
const PROFILE_URL = (userId) => `https://www.roblox.com/users/${userId}/profile`;

// Fixed seat that is not a Roblox role in the group.
const OVERSEER = { userId: '11205264916', label: 'Department of State Overseer', fallback: 'GiovaAklones' };

// Department Leadership positions, read from the Roblox roles by rank.
const DEPARTMENT_POSITIONS = [
  { rank: 13, label: 'Director of Foreign Relations' },
  { rank: 12, label: 'Deputy Director of Foreign Relations' },
  { rank: 10, label: 'Supervisor of Embassies' },
  { rank: 9, label: 'Junior Supervisor of Embassies' },
];

const REFRESH_LABEL =
  POLL_SECONDS === 60
    ? 'minute'
    : POLL_SECONDS > 60 && POLL_SECONDS % 60 === 0
      ? `${POLL_SECONDS / 60} minutes`
      : `${POLL_SECONDS} seconds`;
const FOOTER = `Auto-updated every ${REFRESH_LABEL}`;

const EMBLEM = loadEmblem();

function loadEmblem() {
  try {
    return { name: EMBLEM_NAME, type: 'image/png', data: fs.readFileSync(EMBLEM_FILE) };
  } catch {
    return null;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchJson(url, attempt = 0) {
  const res = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'DoS-ChainOfCommand/1.0 (Discord webhook updater)',
    },
  });
  // Retry on rate limits and on temporary Roblox errors (5xx).
  if ((res.status === 429 || res.status >= 500) && attempt < 4) {
    const retryAfter = Number(res.headers.get('retry-after')) || 0;
    await sleep(retryAfter ? (retryAfter + 0.5) * 1000 : (attempt + 1) * 2000);
    return fetchJson(url, attempt + 1);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(`HTTP ${res.status} on ${url}${text ? `: ${text.slice(0, 200)}` : ''}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function fetchRoles() {
  const data = await fetchJson(`https://groups.roblox.com/v1/groups/${GROUP_ID}/roles`);
  return Array.isArray(data.roles) ? data.roles : [];
}

// Returns Map<roleId, [{ userId, username }]>.
// Uses the v2 endpoint: this group returns HTTP 400 on the v1 users endpoint,
// and v2 also lists every role of a user (members can hold more than one).
async function fetchMembersByRole() {
  const map = new Map();
  let cursor = '';
  for (let page = 0; page < 50; page++) {
    const url =
      `https://groups.roblox.com/v2/groups/${GROUP_ID}/users?limit=100&sortOrder=Asc` +
      (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '');
    const data = await fetchJson(url);
    for (const item of data.data || []) {
      const user = item?.user;
      if (!user?.userId || !user?.username) continue;
      for (const role of item.roles || []) {
        if (!role?.id) continue;
        if (!map.has(role.id)) map.set(role.id, []);
        map.get(role.id).push({ userId: user.userId, username: user.username });
      }
    }
    cursor = data.nextPageCursor;
    if (!cursor) break;
  }
  return map;
}

function visibleRoles(roles) {
  // Guest (rank 0), the base role and the decorative divider roles are not positions.
  return roles
    .filter((role) => role.rank > 0 && !role.isBase && !/^[—–-]+$/.test(String(role.name).trim()))
    .sort((a, b) => b.rank - a.rank || String(a.name).localeCompare(String(b.name)));
}

function clampDescription(text) {
  return text.length > 4096 ? text.slice(0, 4093) + '…' : text;
}

// Sorted members of a role as markdown links, or "[ VACANT ]" when empty.
function memberLinks(role, membersByRole) {
  const members = [...(membersByRole.get(role.id) || [])].sort((a, b) =>
    a.username.localeCompare(b.username, 'en', { sensitivity: 'base' }),
  );
  if (members.length === 0) return [VACANT];
  return members.map((user) => `[${user.username}](${PROFILE_URL(user.userId)})`);
}

function findMember(membersByRole, userId) {
  for (const members of membersByRole.values()) {
    const found = members.find((user) => String(user.userId) === String(userId));
    if (found) return found;
  }
  return null;
}

// Name of a fixed person: from the group members if present, then Roblox API, then fallback.
async function fixedLink(person, membersByRole) {
  const member = findMember(membersByRole, person.userId);
  if (member) return `[${member.username}](${PROFILE_URL(member.userId)})`;
  try {
    const data = await fetchJson(`https://users.roblox.com/v1/users/${person.userId}`);
    if (data?.name) return `[${data.name}](${PROFILE_URL(person.userId)})`;
  } catch {
    // fall through to the fallback name
  }
  return person.fallback ? `[${person.fallback}](${PROFILE_URL(person.userId)})` : VACANT;
}

async function buildEmbeds(roles, membersByRole) {
  const byRank = new Map(visibleRoles(roles).map((role) => [role.rank, role]));

  const fields = [
    {
      name: OVERSEER.label,
      value: `→ ${await fixedLink(OVERSEER, membersByRole)}`,
      inline: false,
    },
  ];

  for (const position of DEPARTMENT_POSITIONS) {
    const role = byRank.get(position.rank);
    const links = role ? memberLinks(role, membersByRole) : [VACANT];
    fields.push({
      name: role ? role.name : position.label,
      value: links.map((link) => `→ ${link}`).join('\n'),
      inline: true,
    });
  }

  const embed = {
    title: 'Department of State — Chain of Command',
    description: clampDescription(
      [
        '*"Veritatem cognoscere."*',
        '',
        "The Army's diplomatic arm. DoS handles foreign affairs and alliances, coordinates allied events and protects the Army's public image.",
      ].join('\n'),
    ),
    color: EMBED_COLOR,
    fields,
    footer: { text: FOOTER },
  };
  if (EMBLEM) embed.thumbnail = { url: `attachment://${EMBLEM.name}` };
  return [embed];
}

async function discordRequest(method, url, payload, files) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const headers = {};
    let body;
    if (files && files.length) {
      const form = new FormData();
      form.append('payload_json', JSON.stringify(payload));
      files.forEach((file, index) => {
        form.append(`files[${index}]`, new Blob([file.data], { type: file.type }), file.name);
      });
      body = form;
    } else {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(payload);
    }

    const res = await fetch(url, { method, headers, body });
    if (res.status === 429) {
      const data = await res.json().catch(() => ({}));
      const wait = (Number(data.retry_after) || 1) * 1000 + 250;
      await sleep(wait);
      continue;
    }
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      const err = new Error(`Discord HTTP ${res.status}: ${text.slice(0, 300)}`);
      err.status = res.status;
      throw err;
    }
    return text ? JSON.parse(text) : null;
  }
  throw new Error('Discord: too many attempts (rate limit)');
}

function loadState() {
  let state = {};
  try {
    state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) || {};
  } catch {
    state = {};
  }
  if (!state.messages || typeof state.messages !== 'object') state.messages = {};
  if (!state.messages.dos?.messageId && ENV_MESSAGE_ID) {
    state.messages.dos = { messageId: ENV_MESSAGE_ID, hash: '' };
  }
  if (!state.messages.credit?.messageId && ENV_CREDIT_MESSAGE_ID) {
    state.messages.credit = { messageId: ENV_CREDIT_MESSAGE_ID, hash: '' };
  }
  return state;
}

const state = loadState();

function saveState() {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

async function syncMessage(key, embeds) {
  const payload = { embeds, allowed_mentions: { parse: [] } };
  const files = [];
  if (EMBLEM) files.push(EMBLEM);
  if (files.length) {
    payload.attachments = files.map((file, index) => ({ id: index, filename: file.name }));
  }
  const hash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');

  if (!state.messages[key]) state.messages[key] = {};
  const entry = state.messages[key];

  if (entry.messageId && entry.hash === hash) {
    // Same content: check that the message still exists (it may have been deleted).
    try {
      await discordRequest('GET', `${WEBHOOK.base}/messages/${entry.messageId}`);
      return { action: 'unchanged', messageId: entry.messageId };
    } catch (err) {
      if (err.status !== 404) throw err;
      entry.messageId = null;
    }
  }

  let action = 'updated';
  if (entry.messageId) {
    try {
      await discordRequest('PATCH', `${WEBHOOK.base}/messages/${entry.messageId}`, payload, files);
    } catch (err) {
      if (err.status === 404) {
        // The message was deleted: create a new one.
        entry.messageId = null;
      } else {
        throw err;
      }
    }
  }

  if (!entry.messageId) {
    const message = await discordRequest('POST', `${WEBHOOK.base}?wait=true`, payload, files);
    if (!message?.id) throw new Error('Discord did not return the message id');
    entry.messageId = message.id;
    action = 'created';
  }

  entry.hash = hash;
  saveState();
  return { action, messageId: entry.messageId };
}

// Second message of the webhook: only the credit line, no embed.
async function syncCredit() {
  const payload = { content: CREDIT_TEXT, allowed_mentions: { parse: [] } };
  const hash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');

  if (!state.messages.credit) state.messages.credit = {};
  const entry = state.messages.credit;

  if (entry.messageId && entry.hash === hash) {
    try {
      await discordRequest('GET', `${WEBHOOK.base}/messages/${entry.messageId}`);
      return { action: 'unchanged', messageId: entry.messageId };
    } catch (err) {
      if (err.status !== 404) throw err;
      entry.messageId = null;
    }
  }

  let action = 'updated';
  if (entry.messageId) {
    try {
      await discordRequest('PATCH', `${WEBHOOK.base}/messages/${entry.messageId}`, payload);
    } catch (err) {
      if (err.status === 404) {
        entry.messageId = null;
      } else {
        throw err;
      }
    }
  }

  if (!entry.messageId) {
    const message = await discordRequest('POST', `${WEBHOOK.base}?wait=true`, payload);
    if (!message?.id) throw new Error('Discord did not return the message id');
    entry.messageId = message.id;
    action = 'created';
  }

  entry.hash = hash;
  saveState();
  return { action, messageId: entry.messageId };
}

const stamp = () => new Date().toISOString();

async function tick() {
  try {
    const [roles, membersByRole] = await Promise.all([fetchRoles(), fetchMembersByRole()]);
    const embeds = await buildEmbeds(roles, membersByRole);
    const dos = await syncMessage('dos', embeds);
    console.log(`[${stamp()}] Department of State: ${dos.action} (id ${dos.messageId})`);
    try {
      const credit = await syncCredit();
      console.log(`[${stamp()}] Credit: ${credit.action} (id ${credit.messageId})`);
    } catch (err) {
      console.error(`[${stamp()}] Credit error: ${err.message}`);
    }
    return true;
  } catch (err) {
    console.error(`[${stamp()}] Error: ${err.message}`);
    return false;
  }
}

if (ONCE) {
  const ok = await tick();
  process.exitCode = ok ? 0 : 1;
} else {
  const deadline = RUN_MINUTES > 0 ? Date.now() + RUN_MINUTES * 60 * 1000 : 0;
  console.log(
    `Start: group ${GROUP_ID}, update every ${POLL_SECONDS}s${RUN_MINUTES > 0 ? `, stop after ${RUN_MINUTES} minutes` : ''}`,
  );
  let timer = null;
  let stopped = false;

  const loop = async () => {
    if (stopped) return;
    await tick();
    if (stopped) return;
    const wait = POLL_SECONDS * 1000;
    if (deadline) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        console.log(`[${stamp()}] Run time limit reached, stopping`);
        return;
      }
      timer = setTimeout(loop, Math.min(wait, remaining));
      return;
    }
    timer = setTimeout(loop, wait);
  };

  const stop = () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  await loop();
}
