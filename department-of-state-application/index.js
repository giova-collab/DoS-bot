// Discord webhook bot: Department of State application notice.
// Posts one message with the application link only (no Chain of Command).
// Usage: node index.js

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const ENV_FILE = path.join(ROOT, '.env');
const EMBLEM_FILE = path.join(ROOT, 'assets', 'dos-emblem.png');
const EMBLEM_NAME = 'dos-emblem.png';
const BANNER_FILE = path.join(ROOT, 'assets', 'dos-banner.png');
const BANNER_NAME = 'dos-banner.png';

if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

const WEBHOOK_URL = (process.env.WEBHOOK_URL || '').trim();
const MESSAGE_ID = (process.env.MESSAGE_ID || '').trim();

if (!WEBHOOK_URL) {
  console.error('WEBHOOK_URL is missing: add it to the .env file');
  process.exit(1);
}

function parseWebhook(url) {
  const clean = url.split('?')[0].replace(/\/+$/, '');
  const m = clean.match(/\/api\/webhooks\/(\d+)\/([^/]+)$/);
  if (!m) throw new Error('WEBHOOK_URL is not valid');
  return { base: `https://discord.com/api/webhooks/${m[1]}/${m[2]}` };
}
const WEBHOOK = parseWebhook(WEBHOOK_URL);

const APPLICATION_URL = 'https://usmf-dos.usmf.workers.dev/';
const EMBED_COLOR = 0x1b3f73;
const CREDIT_COLOR = 0xc9a227;
const CREDIT_TEXT = 'Made by giovaAklones';

function loadImage(file, name) {
  try {
    return { name, type: 'image/png', data: fs.readFileSync(file) };
  } catch {
    return null;
  }
}

const EMBLEM = loadImage(EMBLEM_FILE, EMBLEM_NAME);
const BANNER = loadImage(BANNER_FILE, BANNER_NAME);

function buildEmbeds() {
  const main = {
    title: 'Department of State — Applications',
    description: [
      '> *"Veritatem cognoscere."*',
      '',
      `**To join the Department of State, fill out the application:** [Apply here](${APPLICATION_URL})`,
    ].join('\n'),
    color: EMBED_COLOR,
  };
  if (EMBLEM) main.thumbnail = { url: `attachment://${EMBLEM.name}` };
  if (BANNER) main.image = { url: `attachment://${BANNER.name}` };
  const credit = { description: CREDIT_TEXT, color: CREDIT_COLOR };
  return [main, credit];
}

async function discordRequest(method, url, payload, files) {
  const headers = {};
  let body;
  if (files.length) {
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
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    const err = new Error(`Discord HTTP ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return text ? JSON.parse(text) : null;
}

async function main() {
  const files = [];
  if (EMBLEM) files.push(EMBLEM);
  if (BANNER) files.push(BANNER);
  const payload = { embeds: buildEmbeds(), allowed_mentions: { parse: [] } };
  if (files.length) {
    payload.attachments = files.map((file, index) => ({ id: index, filename: file.name }));
  }

  if (MESSAGE_ID) {
    try {
      await discordRequest('PATCH', `${WEBHOOK.base}/messages/${MESSAGE_ID}`, payload, files);
      console.log(`Department of State Applications: updated (id ${MESSAGE_ID})`);
      return;
    } catch (err) {
      if (err.status !== 404) throw err;
      console.log(`Message ${MESSAGE_ID} not found: creating a new one`);
    }
  }
  const message = await discordRequest('POST', `${WEBHOOK.base}?wait=true`, payload, files);
  if (!message?.id) throw new Error('Discord did not return the message id');
  console.log(`Department of State Applications: created (id ${message.id})`);
}

try {
  await main();
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exitCode = 1;
}
