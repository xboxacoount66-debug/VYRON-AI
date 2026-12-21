import { HttpError } from './security.js';

export const LIMITS = { text: 200_000, binary: 1_000_000, count: 3, total: 1_800_000 };

const startsWith = (bytes, sig, at = 0) => sig.every((b, i) => bytes[at + i] === b);
const SNIFF = {
  'application/pdf': (b) => startsWith(b, [0x25, 0x50, 0x44, 0x46]),
  'image/png': (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47]),
  'image/jpeg': (b) => startsWith(b, [0xff, 0xd8, 0xff]),
  'image/gif': (b) => startsWith(b, [0x47, 0x49, 0x46, 0x38]),
  'image/webp': (b) => startsWith(b, [0x52, 0x49, 0x46, 0x46]) && startsWith(b, [0x57, 0x45, 0x42, 0x50], 8),
};

// Input: [{name, mime, data(base64)}]. The content is checked, not just the declared type.
export function validateAttachments(list) {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.length > LIMITS.count) throw new HttpError(400, `Attach at most ${LIMITS.count} files`);
  let total = 0;
  return list.map((file) => {
    const name = String(file?.name || 'file').replace(/[^\p{L}\p{N} ._-]/gu, '_').slice(0, 100);
    const { mime, data } = file || {};
    if (typeof data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new HttpError(400, `${name}: invalid data`);
    total += data.length;
    if (total > LIMITS.total * 1.34) throw new HttpError(413, 'Attachments are too large together');
    let bytes;
    try { bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0)); }
    catch { throw new HttpError(400, `${name}: invalid data`); }
    if (mime === 'text/plain') {
      if (bytes.length > LIMITS.text) throw new HttpError(413, `${name}: text files are limited to 200 KB`);
      try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { throw new HttpError(415, `${name}: not a UTF-8 text file`); }
      if (bytes.includes(0)) throw new HttpError(415, `${name}: not a text file`);
    } else {
      if (!Object.hasOwn(SNIFF, mime) || !SNIFF[mime](bytes)) throw new HttpError(415, `${name}: unsupported file type`);
      if (bytes.length > LIMITS.binary) throw new HttpError(413, `${name}: PDFs and images are limited to 1 MB`);
    }
    return { name, mime, data };
  });
}

export const decodeText = (data) => new TextDecoder().decode(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
