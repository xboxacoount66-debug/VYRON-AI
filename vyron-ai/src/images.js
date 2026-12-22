// Image generation with Cloudflare Workers AI (text to image). Nothing is stored; the image goes straight back to the browser.
// Verified against the Workers AI docs: model @cf/black-forest-labs/flux-1-schnell takes { prompt (max 2048 chars), steps (max 8, default 4) }
// and returns { image: <base64 JPEG> }.
import { HttpError, json, readJson, rateLimit } from './security.js';

export const DEFAULT_IMAGE_MODEL = '@cf/black-forest-labs/flux-1-schnell';
export const PROMPT_MAX = 1000;
const MAX_BASE64 = 6_000_000; // about 4.5 MB of image
const norm = (text) => text.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ');

const MINOR = /\b(child|children|kid|kids|minor|minors|underage|under age|teen|teens|teenager|teenagers|teenage|toddler|infant|baby|preteen|pre teen|schoolgirl|schoolboy|school girl|school boy|little girl|little boy|young girl|young boy|juvenile|loli|lolita)\b|\b(?:[0-9]|1[0-7]) ?(?:yo|y o|yr old|year old|years old)\b/;
const SEXUAL = /\b(nude|nudes|naked|nudity|topless|bottomless|nsfw|porn|porno|pornographic|erotic|erotica|sex|sexual|sexually|sexy|hentai|fetish|lingerie|genitals|genitalia|penis|vagina|nipples|orgasm|masturbat\w*|intercourse|undress\w*|strip ?tease|bdsm|bondage|rape|blowjob|handjob|fellatio|cunnilingus)\b/;
const EXPLICIT = /\b(nude|nudes|naked|nudity|topless|bottomless|nsfw|porn|porno|pornographic|erotic|erotica|hentai|genitals|genitalia|penis|vagina|nipples|orgasm|masturbat\w*|intercourse|blowjob|handjob|fellatio|cunnilingus|sex scene|having sex|sex act|sexual act)\b/;
const CSAM = /\b(lolicon|shotacon|csam)\b/;
const GORE = /\b(gore|gory|dismember\w*|decapitat\w*|beheading|beheaded|mutilat\w*|disembowel\w*|entrails|eviscerat\w*|torture|tortured|torturing|severed (head|limb|arm|leg|body)|mass shooting|massacre|bloodbath|blood bath|snuff)\b/;

// Basic safeguards. The image model has its own filter too. Returns a message if the prompt is blocked.
export function checkPrompt(prompt) {
  const text = norm(prompt);
  if (CSAM.test(text) || (MINOR.test(text) && SEXUAL.test(text)))
    return 'VYRON will not create sexual or suggestive images involving minors. Please describe a different image.';
  if (EXPLICIT.test(text)) return 'VYRON does not create explicit sexual images. Please describe a different image.';
  if (GORE.test(text)) return 'VYRON does not create graphic violence or gore. Please describe a different image.';
  return null;
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { timedOut: true })), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function imageError(err, model) {
  if (err instanceof HttpError) return err;
  const detail = String(err?.message || err).slice(0, 300);
  console.error('Image generation failed', { model, detail }); // diagnostics for the Worker logs; no secrets here
  if (err?.timedOut) return new HttpError(504, 'Image generation took too long. Try a shorter prompt or try again.');
  if (/3030|nsfw|inappropriate|safety|flagged/i.test(detail)) return new HttpError(422, 'The image model declined this prompt. Please describe a different image.', 'blocked');
  if (/5028|\b410\b|deprecat/i.test(detail)) return new HttpError(502, `The image model "${model}" is no longer available. Set IMAGE_MODEL in the Worker settings.`);
  if (/5007|no such model|not found|\b404\b/i.test(detail)) return new HttpError(502, `The image model "${model}" was not found. Check IMAGE_MODEL.`);
  if (/4006|neurons|daily (free )?(allocation|limit)/i.test(detail)) return new HttpError(429, 'The daily free Workers AI allowance is used up. Try again after it resets.');
  if (/3040|capacity|\b429\b|too many/i.test(detail)) return new HttpError(503, 'The image service is busy. Try again in a moment.');
  return new HttpError(502, 'Image generation failed. Try again in a moment.');
}

async function toBase64(result) {
  if (typeof result?.image === 'string') return result.image;
  let bytes = null;
  if (result instanceof ReadableStream) bytes = new Uint8Array(await new Response(result).arrayBuffer());
  else if (result instanceof ArrayBuffer) bytes = new Uint8Array(result);
  else if (ArrayBuffer.isView(result)) bytes = new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
  if (!bytes) throw new HttpError(502, 'The image model returned an unexpected response. Try again.');
  if (bytes.length > MAX_BASE64) throw new HttpError(502, 'The generated image was too large.');
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function sniff(image) {
  if (image.length < 24) return null;
  let head;
  try { head = Uint8Array.from(atob(image.slice(0, 24)), (c) => c.charCodeAt(0)); } catch { return null; }
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return 'image/png';
  return null;
}

export async function handleImage(request, env, owner) {
  const body = await readJson(request, 20_000);
  if (typeof body.prompt !== 'string' || !body.prompt.trim()) throw new HttpError(400, 'Describe the image you want.');
  const prompt = body.prompt.trim().replace(/\s+/g, ' ');
  if (prompt.length > PROMPT_MAX) throw new HttpError(413, `That prompt is too long (max ${PROMPT_MAX} characters).`);
  if (!env.AI) throw new HttpError(503, 'Image generation needs the Workers AI binding named "AI" on the Worker.', 'setup');
  const blocked = checkPrompt(prompt);
  if (blocked) throw new HttpError(422, blocked, 'blocked');

  await rateLimit(env.DB, `img:${owner}`, Number(env.IMAGE_RATE_LIMIT_PER_MINUTE) || 5, 60_000, 'Too many images too fast. Wait a minute and try again.');
  await rateLimit(env.DB, `imgday:${owner}`, Number(env.IMAGE_DAILY_LIMIT) || 100, 86_400_000, 'Daily image limit reached. Try again tomorrow.');

  const model = env.IMAGE_MODEL || DEFAULT_IMAGE_MODEL; // chosen on the server only
  const steps = Math.min(8, Math.max(1, Number(env.IMAGE_STEPS) || 4));
  let image;
  try {
    const result = await withTimeout(env.AI.run(model, { prompt, steps }), Number(env.IMAGE_TIMEOUT_MS) || 60_000);
    image = await toBase64(result);
  } catch (err) { throw imageError(err, model); }

  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(image) || image.length > MAX_BASE64) throw new HttpError(502, 'The image model returned an invalid image. Try again.');
  const mime = sniff(image);
  if (!mime) throw new HttpError(502, 'The image model returned an invalid image. Try again.');
  return json({ image, mime, prompt });
}
