export const MAX_ATTACHMENTS = 8;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_TEXT_BYTES = 49152;
export const MAX_TOTAL_TEXT_CHARS = 11000;

export const IMAGE_MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
};

export function resolveImageMime(name = '', mimeType = '') {
  const mime = String(mimeType || '').trim().toLowerCase();
  if (/^image\/(png|jpeg|jpg|gif|webp|bmp)$/i.test(mime)) {
    return mime === 'image/jpg' ? 'image/jpeg' : mime;
  }
  const lower = String(name || '').trim().toLowerCase();
  const dot = lower.lastIndexOf('.');
  if (dot >= 0) {
    const ext = lower.slice(dot);
    if (IMAGE_MIME_BY_EXT[ext]) return IMAGE_MIME_BY_EXT[ext];
  }
  return '';
}

export function attachmentTextLength(items = []) {
  return (Array.isArray(items) ? items : []).reduce(
    (sum, item) => sum + (item?.kind === 'image' ? 0 : String(item?.text || '').length),
    0,
  );
}

/**
 * Normalize a picker/helper return value (either `{ items, errors }` or legacy array).
 */
export function normalizeAttachmentBatch(raw) {
  if (Array.isArray(raw)) {
    return { items: raw.filter(Boolean), errors: [] };
  }
  if (raw && typeof raw === 'object') {
    return {
      items: Array.isArray(raw.items) ? raw.items.filter(Boolean) : [],
      errors: Array.isArray(raw.errors) ? raw.errors.filter(Boolean).map(String) : [],
    };
  }
  return { items: [], errors: [] };
}

/**
 * Merge newly validated attachments into existing ones without aborting the entire batch.
 * Returns `{ attachments, added, dropped, errors }` so callers can clean up dropped temp images.
 */
export function mergeAttachments(existing = [], incoming = []) {
  const base = Array.isArray(existing) ? existing.filter(Boolean) : [];
  const next = [...base];
  const added = [];
  const dropped = [];
  const errors = [];
  let textLen = attachmentTextLength(base);

  for (const item of Array.isArray(incoming) ? incoming : []) {
    if (!item) continue;
    const label = item.name || '附件';
    if (next.length >= MAX_ATTACHMENTS) {
      dropped.push(item);
      errors.push(`${label} 未添加（一条消息最多 ${MAX_ATTACHMENTS} 个附件）`);
      continue;
    }
    if (item.kind !== 'image') {
      const len = String(item.text || '').length;
      if (textLen + len > MAX_TOTAL_TEXT_CHARS) {
        dropped.push(item);
        errors.push(`${label} 未添加（附件文本总长度超过 ${MAX_TOTAL_TEXT_CHARS} 字符）`);
        continue;
      }
      textLen += len;
    }
    next.push(item);
    added.push(item);
  }

  return { attachments: next, added, dropped, errors };
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const comma = dataUrl.indexOf(',');
      resolve(comma >= 0 ? dataUrl.slice(comma + 1) : '');
    };
    reader.onerror = () => reject(new Error(`读取 ${file?.name || '图片'} 失败`));
    reader.readAsDataURL(file);
  });
}

/**
 * Validate and import browser File objects (picker, paste, or drag-drop) one by one.
 */
export async function collectBrowserAttachments(files, saveImage, { maxCount = MAX_ATTACHMENTS } = {}) {
  const list = Array.from(files || []);
  if (!list.length) return { items: [], errors: [] };
  const items = [];
  const errors = [];

  const capped = list.slice(0, maxCount);
  if (list.length > maxCount) {
    errors.push(`一次最多选择 ${maxCount} 个附件，已忽略多余的 ${list.length - maxCount} 个文件`);
  }

  for (const file of capped) {
    const name = file?.name || '附件';
    try {
      const imgMime = resolveImageMime(name, file?.type);
      if (imgMime) {
        if (!file.size) throw new Error(`${name} 图片内容为空`);
        if (file.size > MAX_IMAGE_BYTES) throw new Error(`${name} 图片超过 10MB 限制`);
        if (typeof saveImage !== 'function') throw new Error(`${name} 当前环境不支持保存图片附件`);
        const dataBase64 = await readFileAsBase64(file);
        if (!dataBase64) throw new Error(`${name} 读取图片数据失败`);
        const ext = Object.entries(IMAGE_MIME_BY_EXT).find(([, mime]) => mime === imgMime)?.[0] || '.png';
        const safeName = name && name !== 'image.png' ? name : `粘贴图片-${Date.now()}${ext}`;
        const saved = await saveImage({ name: safeName, mimeType: imgMime, dataBase64 });
        if (saved) items.push(saved);
        continue;
      }

      if (!file.size) throw new Error(`${name} 文件为空`);
      if (file.size > MAX_TEXT_BYTES) throw new Error(`${name} 超过文本附件大小限制（48KB）`);
      const buf = new Uint8Array(await file.arrayBuffer());
      let text;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
      } catch {
        throw new Error(`${name} 需要使用 UTF-8 文本格式或常见图片格式`);
      }
      if (!text.trim() || text.includes('\0')) {
        throw new Error(`${name} 不是可用的文本或图片附件`);
      }
      items.push({ name, text });
    } catch (error) {
      errors.push(error instanceof Error ? error.message : `${name} 添加失败`);
    }
  }

  return { items, errors };
}
