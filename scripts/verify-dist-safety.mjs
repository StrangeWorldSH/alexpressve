import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';

const MAX_TEXT_SCAN_BYTES = 64 * 1024 * 1024; // 64 MiB hard ceiling (fail closed if exceeded)
const MAX_ZIP_ENTRIES = 1000;
const MAX_ZIP_ENTRY_BYTES = 16 * 1024 * 1024; // 16 MiB per entry
const MAX_ZIP_TOTAL_BYTES = 32 * 1024 * 1024; // 32 MiB total decompressed
const MAX_INFLATE_BYTES = 4 * 1024 * 1024; // 4 MiB for PNG compressed text chunks

const forbiddenPathSegments = new Set([
  '.git',
  '.github',
  '.aistudio',
  'server',
  'scripts',
  'tests',
  'electron',
  'deliverables',
]);

const forbiddenExactNames = new Set([
  'console.txt',
  'security_spec.md',
  'walkthrough.md',
  'readme.md',
  'firebase.json',
  '.firebaserc',
  'firebase-blueprint.json',
  'firebase-applet-config.json',
  'google-services.json',
  'package.json',
  'package-lock.json',
  'bun.lock',
  'bun.lockb',
  'yarn.lock',
  'pnpm-lock.yaml',
  'render.yaml',
  'dockerfile',
  '.dockerignore',
  '.gitignore',
  'tsconfig.json',
  'vite.config.ts',
  'eslint.config.js',
  'capacitor.config.ts',
  'metadata.json',
]);

const forbiddenPatterns = [
  /\.rules$/i,
  /^\.env(\..+)?$/i,
  /^logs_.*\.txt$/i,
  /^package(-lock)?_.*\.json$/i,
  /^index_.*\.html$/i,
  /^main_.*\.js$/i,
  /service[-_]?account.*\.json$/i,
  /credentials.*\.json$/i,
  /\.(pem|key|p12|pfx|jks|keystore|crt|der)$/i,
  /\.(log|bak|orig|sql|sqlite|sqlite3|db|map)$/i,
];

const secretContentPatterns = [
  { label: 'PEM private key', re: /-----BEGIN (?:[A-Z0-9 ]* )?PRIVATE KEY-----/ },
  { label: 'service_account JSON', re: /"type"\s*:\s*"service_account"/ },
  { label: 'service_account client_email', re: /"client_email"\s*:\s*"[^"]+@[^"]*\.iam\.gserviceaccount\.com"/ },
  { label: 'JSON private_key field', re: /"private_key"\s*:\s*"-----BEGIN/ },
  { label: 'OpenAI/Anthropic/Groq API key', re: /\b(?:sk-(?:proj-|ant-api\d+-)?[A-Za-z0-9_-]{24,}|gsk_[A-Za-z0-9]{20,})\b/ },
  { label: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{22,})\b/ },
  { label: 'AWS access key ID', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { label: 'Slack token', re: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  { label: 'Stripe live key', re: /\b(?:sk|rk)_live_[0-9A-Za-z]{24,}\b/ },
  { label: 'SendGrid API key', re: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/ },
  { label: 'Google OAuth client secret', re: /\bGOCSPX-[A-Za-z0-9_-]{20,}\b/ },
  { label: 'OAuth client_secret field', re: /"client_secret"\s*:\s*"[A-Za-z0-9_.\-]{16,}"/ },
  {
    label: 'Database URI with embedded credentials',
    re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s\/"']+:[^@\s\/"']+@/i,
  },
  {
    label: 'Hardcoded backend secret assignment',
    re: /\b(?:TURNSTILE_SECRET|IDENTITY_HMAC_SECRET|ADMIN_PAYMENT_ACCESS_KEY|KYC_WEBHOOK_SECRET|AL_CAMBIO_API_TOKEN|FIREBASE_SERVICE_ACCOUNT_JSON)\s*[:=]\s*["'][^"']{8,}["']/,
  },
  {
    label: 'Hardcoded JWT token',
    re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{16,}\b/,
  },
];

// Public browser Google API keys (Firebase / Google Maps) are intentionally client-side.
// Count and report file paths ONLY (never print the key value) as informational reminders.
const publicGoogleApiKeyPattern = /\bAIza[0-9A-Za-z_-]{35}\b/g;

const textExtensions = new Set([
  '.html',
  '.htm',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.css',
  '.json',
  '.txt',
  '.md',
  '.xml',
  '.svg',
  '.webmanifest',
  '.yaml',
  '.yml',
  '.csv',
  '.map',
]);

const zipExtensions = new Set(['.zip', '.jar', '.apk', '.docx', '.xlsx', '.pptx', '.odt', '.epub']);
const pdfExtensions = new Set(['.pdf']);
const unverifiedArchiveExtensions = new Set(['.gz', '.tgz', '.tar', '.bz2', '.xz', '.7z', '.rar']);
const imageExtensions = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico']);
const knownNoExtSafeFiles = new Set(['.nojekyll']);

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ZIP_LOCAL_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const ZIP_EMPTY_MAGIC = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const ZIP_SPAN_MAGIC = Buffer.from([0x50, 0x4b, 0x07, 0x08]);
const PDF_MAGIC = Buffer.from('%PDF-', 'ascii');
const POLYGLOT_BYTE_NEEDLES = [
  { label: 'embedded ZIP signature', needle: ZIP_LOCAL_MAGIC },
  { label: 'embedded PDF signature', needle: PDF_MAGIC },
  { label: 'embedded PEM private key header', needle: Buffer.from('-----BEGIN ', 'ascii') },
  { label: 'embedded service_account marker', needle: Buffer.from('"service_account"', 'ascii') },
];

function findLineNumber(content, matchIndex) {
  let line = 1;
  for (let i = 0; i < matchIndex && i < content.length; i += 1) {
    if (content.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function isProbablyUtf8Text(buffer) {
  return !buffer.includes(0);
}

function isZipMagic(buf) {
  return (
    buf.length >= 4 &&
    (buf.subarray(0, 4).equals(ZIP_LOCAL_MAGIC) ||
      buf.subarray(0, 4).equals(ZIP_EMPTY_MAGIC) ||
      buf.subarray(0, 4).equals(ZIP_SPAN_MAGIC))
  );
}

function isPdfMagic(buf) {
  return buf.length >= 5 && buf.subarray(0, 5).equals(PDF_MAGIC);
}

function isPngMagic(buf) {
  return buf.length >= 8 && buf.subarray(0, 8).equals(PNG_MAGIC);
}

function isJpegMagic(buf) {
  return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

function isGifMagic(buf) {
  if (buf.length < 6) return false;
  const head = buf.subarray(0, 6).toString('ascii');
  return head === 'GIF87a' || head === 'GIF89a';
}

function isWebpMagic(buf) {
  return (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  );
}

function isIcoMagic(buf) {
  return (
    buf.length >= 6 &&
    buf.readUInt16LE(0) === 0 &&
    buf.readUInt16LE(2) === 1 &&
    buf.readUInt16LE(4) >= 1
  );
}

function checkForbiddenRelativePath(relPath) {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) return null;
  if (segments.some((s) => s === '..')) {
    return `Ruta con salto de directorio prohibida: ${normalized}`;
  }
  const base = segments[segments.length - 1];
  const baseLower = base.toLowerCase();
  if (segments.slice(0, -1).some((s) => forbiddenPathSegments.has(s.toLowerCase()))) {
    return `Ruta interna prohibida: ${normalized}`;
  }
  if (forbiddenExactNames.has(baseLower)) {
    return `Archivo interno/privado prohibido: ${normalized}`;
  }
  if (forbiddenPatterns.some((re) => re.test(base))) {
    return `Archivo no publicable (patrón prohibido): ${normalized}`;
  }
  return null;
}

function scanTextForSecrets(text, label, violations, infoWarnings) {
  for (const { label: ruleLabel, re } of secretContentPatterns) {
    const match = re.exec(text);
    if (match) {
      const line = findLineNumber(text, match.index);
      violations.push(`Posible secreto (${ruleLabel}) detectado en ${label}:${line} (valor oculto)`);
    }
  }
  const publicKeyMatches = text.match(publicGoogleApiKeyPattern);
  if (publicKeyMatches && publicKeyMatches.length > 0) {
    infoWarnings.push(
      `Clave pública Google API (AIza...) detectada (${publicKeyMatches.length} ocurrencia(s)) en ${label} (valor oculto; verifica restricciones de dominio en Google Cloud Console)`
    );
  }
}

function checkPolyglotNeedles(buf, rel, violations) {
  for (const { label, needle } of POLYGLOT_BYTE_NEEDLES) {
    if (buf.includes(needle)) {
      violations.push(`Posible archivo políglota (${label}) detectado en binario: ${rel}`);
    }
  }
}

function inspectPngBuffer(buf, rel, violations, uninspected, infoWarnings) {
  if (!isPngMagic(buf)) {
    violations.push(`Firma mágica PNG inválida (extensión falsificada o archivo corrupto): ${rel}`);
    return;
  }
  checkPolyglotNeedles(buf, rel, violations);
  let off = 8;
  let sawIhdr = false;
  let sawIend = false;
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString('ascii');
    const dataStart = off + 8;
    const dataEnd = dataStart + len;
    const chunkEnd = dataEnd + 4; // + CRC
    if (chunkEnd > buf.length) {
      violations.push(`Chunk PNG truncado (${type}) en ${rel}`);
      return;
    }
    const data = buf.subarray(dataStart, dataEnd);
    if (type === 'IHDR') sawIhdr = true;
    if (type === 'tEXt') {
      scanTextForSecrets(data.toString('latin1'), `${rel}#tEXt`, violations, infoWarnings);
    } else if (type === 'zTXt') {
      const nulIdx = data.indexOf(0);
      if (nulIdx >= 0 && nulIdx + 2 <= data.length && data[nulIdx + 1] === 0) {
        try {
          const inflated = zlib.inflateSync(data.subarray(nulIdx + 2), { maxOutputLength: MAX_INFLATE_BYTES });
          scanTextForSecrets(inflated.toString('utf8'), `${rel}#zTXt`, violations, infoWarnings);
        } catch {
          uninspected.push(`No se pudo descomprimir chunk zTXt de PNG: ${rel}`);
        }
      } else {
        uninspected.push(`Chunk zTXt malformado o compresión no soportada en PNG: ${rel}`);
      }
    } else if (type === 'iTXt') {
      const kwEnd = data.indexOf(0);
      if (kwEnd >= 0 && kwEnd + 3 <= data.length) {
        const compFlag = data[kwEnd + 1];
        const compMethod = data[kwEnd + 2];
        const langEnd = data.indexOf(0, kwEnd + 3);
        const transEnd = langEnd >= 0 ? data.indexOf(0, langEnd + 1) : -1;
        if (transEnd >= 0) {
          const payload = data.subarray(transEnd + 1);
          if (compFlag === 0) {
            scanTextForSecrets(payload.toString('utf8'), `${rel}#iTXt`, violations, infoWarnings);
          } else if (compFlag === 1 && compMethod === 0) {
            try {
              const inflated = zlib.inflateSync(payload, { maxOutputLength: MAX_INFLATE_BYTES });
              scanTextForSecrets(inflated.toString('utf8'), `${rel}#iTXt`, violations, infoWarnings);
            } catch {
              uninspected.push(`No se pudo descomprimir chunk iTXt de PNG: ${rel}`);
            }
          } else {
            uninspected.push(`Compresión iTXt no soportada en PNG: ${rel}`);
          }
        }
      }
    }
    off = chunkEnd;
    if (type === 'IEND') {
      sawIend = true;
      break;
    }
  }
  if (!sawIhdr || !sawIend) {
    violations.push(`Estructura PNG incompleta (falta IHDR o IEND): ${rel}`);
    return;
  }
  if (off !== buf.length) {
    violations.push(`Datos ocultos/añadidos tras IEND en PNG (${buf.length - off} byte(s)): ${rel}`);
  }
}

function inspectJpegBuffer(buf, rel, violations, _uninspected, infoWarnings) {
  if (!isJpegMagic(buf)) {
    violations.push(`Firma mágica JPEG inválida (extensión falsificada o archivo corrupto): ${rel}`);
    return;
  }
  checkPolyglotNeedles(buf, rel, violations);
  if (buf.length < 4 || buf[buf.length - 2] !== 0xff || buf[buf.length - 1] !== 0xd9) {
    violations.push(`JPEG no termina en marcador EOI (posibles datos añadidos tras fin de imagen): ${rel}`);
    return;
  }
  let off = 2;
  let sawSos = false;
  while (off + 2 <= buf.length) {
    if (buf[off] !== 0xff) {
      violations.push(`Marcador JPEG inválido antes de SOS en ${rel}`);
      return;
    }
    while (off < buf.length && buf[off] === 0xff) off += 1;
    if (off >= buf.length) break;
    const marker = buf[off];
    off += 1;
    if (marker === 0xd9) break; // EOI
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // standalone
    if (off + 2 > buf.length) {
      violations.push(`Segmento JPEG truncado en ${rel}`);
      return;
    }
    const segLen = buf.readUInt16BE(off);
    if (segLen < 2 || off + segLen > buf.length) {
      violations.push(`Longitud de segmento JPEG inválida en ${rel}`);
      return;
    }
    const segData = buf.subarray(off + 2, off + segLen);
    if (marker === 0xfe || (marker >= 0xe1 && marker <= 0xef)) {
      scanTextForSecrets(
        segData.toString('latin1'),
        `${rel}#seg-0x${marker.toString(16)}`,
        violations,
        infoWarnings
      );
    }
    off += segLen;
    if (marker === 0xda) {
      sawSos = true;
      break;
    }
  }
  if (!sawSos) {
    violations.push(`Estructura JPEG incompleta (falta SOS): ${rel}`);
    return;
  }
  // Verify EOI exists inside entropy-coded data and check for trailing bytes after final EOI
  const lastEoi = buf.lastIndexOf(Buffer.from([0xff, 0xd9]));
  if (lastEoi < off || lastEoi !== buf.length - 2) {
    violations.push(`Datos ocultos/añadidos tras marcador EOI en JPEG: ${rel}`);
  }
}

function inspectGifBuffer(buf, rel, violations, _uninspected, infoWarnings) {
  if (!isGifMagic(buf)) {
    violations.push(`Firma mágica GIF inválida: ${rel}`);
    return;
  }
  checkPolyglotNeedles(buf, rel, violations);
  if (buf[buf.length - 1] !== 0x3b) {
    violations.push(`GIF no termina en marcador de cierre 0x3B (posibles datos añadidos): ${rel}`);
  }
  // Scan ASCII comment extension blocks (0x21 0xFE <sub-blocks>)
  for (let i = 6; i + 2 < buf.length; i += 1) {
    if (buf[i] === 0x21 && buf[i + 1] === 0xfe) {
      let j = i + 2;
      const chunks = [];
      while (j < buf.length && buf[j] > 0) {
        const subLen = buf[j];
        if (j + 1 + subLen > buf.length) break;
        chunks.push(buf.subarray(j + 1, j + 1 + subLen));
        j += 1 + subLen;
      }
      if (chunks.length > 0) {
        scanTextForSecrets(Buffer.concat(chunks).toString('latin1'), `${rel}#comment`, violations, infoWarnings);
      }
    }
  }
}

function inspectWebpBuffer(buf, rel, violations, _uninspected, infoWarnings) {
  if (!isWebpMagic(buf)) {
    violations.push(`Firma mágica WEBP inválida: ${rel}`);
    return;
  }
  checkPolyglotNeedles(buf, rel, violations);
  const riffSize = buf.readUInt32LE(4);
  if (riffSize + 8 !== buf.length) {
    violations.push(`Tamaño RIFF WEBP inconsistente (posibles datos ocultos/añadidos): ${rel}`);
    return;
  }
  let off = 12;
  while (off + 8 <= buf.length) {
    const fourcc = buf.subarray(off, off + 4).toString('ascii');
    const size = buf.readUInt32LE(off + 4);
    const dataStart = off + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > buf.length) {
      violations.push(`Chunk WEBP truncado (${fourcc}) en ${rel}`);
      return;
    }
    if (fourcc === 'EXIF' || fourcc === 'XMP ') {
      scanTextForSecrets(buf.subarray(dataStart, dataEnd).toString('utf8'), `${rel}#${fourcc.trim()}`, violations, infoWarnings);
    }
    off = dataEnd + (size % 2);
  }
}

function inspectIcoBuffer(buf, rel, violations, uninspected, infoWarnings) {
  if (!isIcoMagic(buf)) {
    violations.push(`Firma mágica ICO inválida: ${rel}`);
    return;
  }
  checkPolyglotNeedles(buf, rel, violations);
  const count = buf.readUInt16LE(4);
  const headerEnd = 6 + count * 16;
  if (headerEnd > buf.length) {
    violations.push(`Directorio ICO truncado en ${rel}`);
    return;
  }
  const ranges = [[0, headerEnd]];
  for (let i = 0; i < count; i += 1) {
    const entryOff = 6 + i * 16;
    const bytesInRes = buf.readUInt32LE(entryOff + 8);
    const imgOffset = buf.readUInt32LE(entryOff + 12);
    if (bytesInRes === 0 || imgOffset < headerEnd || imgOffset + bytesInRes > buf.length) {
      violations.push(`Entrada ICO #${i} fuera de rango en ${rel}`);
      return;
    }
    const imgBuf = buf.subarray(imgOffset, imgOffset + bytesInRes);
    if (isPngMagic(imgBuf)) {
      inspectPngBuffer(imgBuf, `${rel}#icon-${i}.png`, violations, uninspected, infoWarnings);
    }
    ranges.push([imgOffset, imgOffset + bytesInRes]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start > cursor) {
      violations.push(`Bytes no referenciados dentro de ICO (${start - cursor} byte(s)): ${rel}`);
      return;
    }
    cursor = Math.max(cursor, end);
  }
  if (cursor < buf.length) {
    violations.push(`Datos ocultos/añadidos al final de ICO (${buf.length - cursor} byte(s)): ${rel}`);
  }
}

function inspectPdfBuffer(buf, rel, violations) {
  const rawLatin = buf.toString('latin1');
  const flags = [];
  if (/\/Encrypt\b/.test(rawLatin)) flags.push('cifrado (/Encrypt)');
  if (/\/EmbeddedFiles\b/.test(rawLatin)) flags.push('archivos incrustados (/EmbeddedFiles)');
  if (/\/(?:JavaScript|JS)\b/.test(rawLatin)) flags.push('scripts (/JS)');
  const dummyInfo = [];
  scanTextForSecrets(rawLatin, rel, violations, dummyInfo);
  const detail = flags.length > 0 ? ` [${flags.join(', ')}]` : '';
  violations.push(
    `Documento PDF rechazado en artefacto público (no verificable exhaustivamente de forma segura)${detail}: ${rel}`
  );
}

function inspectZipBuffer(buf, rel, violations, uninspected, infoWarnings) {
  // Locate End of Central Directory (EOCD)
  const minEocdOff = Math.max(0, buf.length - 65557);
  let eocdOff = -1;
  for (let i = buf.length - 22; i >= minEocdOff; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOff = i;
      break;
    }
  }
  if (eocdOff < 0) {
    violations.push(`Archivo ZIP malformado o sin directorio central (EOCD): ${rel}`);
    return;
  }
  const commentLen = buf.readUInt16LE(eocdOff + 20);
  if (eocdOff + 22 + commentLen !== buf.length) {
    violations.push(`Datos ocultos/añadidos tras el cierre EOCD del ZIP: ${rel}`);
    return;
  }
  if (commentLen > 0) {
    const comment = buf.subarray(eocdOff + 22, eocdOff + 22 + commentLen).toString('utf8');
    scanTextForSecrets(comment, `${rel}#zip-comment`, violations, infoWarnings);
  }
  const totalEntries = buf.readUInt16LE(eocdOff + 10);
  const cdSize = buf.readUInt32LE(eocdOff + 12);
  const cdOffset = buf.readUInt32LE(eocdOff + 16);
  if (totalEntries > MAX_ZIP_ENTRIES) {
    uninspected.push(`ZIP excede el límite de entradas (${totalEntries} > ${MAX_ZIP_ENTRIES}): ${rel}`);
    return;
  }
  if (cdOffset + cdSize > eocdOff) {
    violations.push(`Directorio central ZIP fuera de rango o truncado: ${rel}`);
    return;
  }

  let off = cdOffset;
  let totalUncompressed = 0;
  for (let i = 0; i < totalEntries; i += 1) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) {
      violations.push(`Entrada de directorio central ZIP corrupta (#${i}): ${rel}`);
      return;
    }
    const flags = buf.readUInt16LE(off + 8);
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const uncompSize = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const entryCommentLen = buf.readUInt16LE(off + 32);
    const localHeaderOff = buf.readUInt32LE(off + 42);
    const nameEnd = off + 46 + nameLen;
    if (nameEnd + extraLen + entryCommentLen > buf.length) {
      violations.push(`Metadatos de entrada ZIP truncados (#${i}): ${rel}`);
      return;
    }
    const entryName = buf.subarray(off + 46, nameEnd).toString('utf8');
    off = nameEnd + extraLen + entryCommentLen;

    const entryLabel = `${rel}!${entryName}`;
    const forbiddenPathErr = checkForbiddenRelativePath(entryName);
    if (forbiddenPathErr) {
      violations.push(`Contenido prohibido dentro de ZIP (${forbiddenPathErr}): ${entryLabel}`);
      continue;
    }
    if (entryName.endsWith('/')) continue; // directory entry

    if ((flags & 0x1) !== 0) {
      violations.push(`Entrada cifrada prohibida dentro de ZIP (no inspeccionable): ${entryLabel}`);
      continue;
    }
    if (uncompSize > MAX_ZIP_ENTRY_BYTES || totalUncompressed + uncompSize > MAX_ZIP_TOTAL_BYTES) {
      uninspected.push(`Entrada ZIP excede límite de descompresión (posible zip bomb): ${entryLabel}`);
      continue;
    }
    if (localHeaderOff + 30 > buf.length || buf.readUInt32LE(localHeaderOff) !== 0x04034b50) {
      violations.push(`Cabecera local ZIP inválida o truncada: ${entryLabel}`);
      continue;
    }
    const localNameLen = buf.readUInt16LE(localHeaderOff + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOff + 28);
    const dataStart = localHeaderOff + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > buf.length) {
      violations.push(`Datos comprimidos ZIP truncados: ${entryLabel}`);
      continue;
    }
    const compressed = buf.subarray(dataStart, dataStart + compSize);
    let contentBuf;
    if (method === 0) {
      contentBuf = compressed;
    } else if (method === 8) {
      try {
        contentBuf = zlib.inflateRawSync(compressed, { maxOutputLength: MAX_ZIP_ENTRY_BYTES });
      } catch {
        uninspected.push(`No se pudo descomprimir entrada ZIP (method 8): ${entryLabel}`);
        continue;
      }
    } else {
      uninspected.push(`Método de compresión ZIP no soportado (${method}): ${entryLabel}`);
      continue;
    }
    totalUncompressed += contentBuf.length;

    const entryExt = path.extname(entryName).toLowerCase();
    if (zipExtensions.has(entryExt) || isZipMagic(contentBuf)) {
      violations.push(`Archivo comprimido anidado prohibido dentro de ZIP: ${entryLabel}`);
      continue;
    }
    if (pdfExtensions.has(entryExt) || isPdfMagic(contentBuf)) {
      inspectPdfBuffer(contentBuf, entryLabel, violations);
      continue;
    }
    if (unverifiedArchiveExtensions.has(entryExt)) {
      uninspected.push(`Archivo comprimido no verificable dentro de ZIP: ${entryLabel}`);
      continue;
    }
    if (imageExtensions.has(entryExt)) {
      inspectImageByExt(contentBuf, entryExt, entryLabel, violations, uninspected, infoWarnings);
      continue;
    }
    if (isProbablyUtf8Text(contentBuf)) {
      scanTextForSecrets(contentBuf.toString('utf8'), entryLabel, violations, infoWarnings);
    } else {
      uninspected.push(`Archivo binario no verificable dentro de ZIP: ${entryLabel}`);
    }
  }
}

function inspectImageByExt(buf, ext, rel, violations, uninspected, infoWarnings) {
  if (ext === '.png') inspectPngBuffer(buf, rel, violations, uninspected, infoWarnings);
  else if (ext === '.jpg' || ext === '.jpeg') inspectJpegBuffer(buf, rel, violations, uninspected, infoWarnings);
  else if (ext === '.gif') inspectGifBuffer(buf, rel, violations, uninspected, infoWarnings);
  else if (ext === '.webp') inspectWebpBuffer(buf, rel, violations, uninspected, infoWarnings);
  else if (ext === '.ico') inspectIcoBuffer(buf, rel, violations, uninspected, infoWarnings);
  else uninspected.push(`Formato de imagen no verificable: ${rel}`);
}

function walkStrict(dir, rootDir, violations, uninspected, entries) {
  let dirEntries;
  try {
    dirEntries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    const rel = path.relative(rootDir, dir).replace(/\\/g, '/') || '.';
    uninspected.push(`No se pudo leer el directorio "${rel}": ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  for (const entry of dirEntries) {
    const fullPath = path.join(dir, entry.name);
    const rel = path.relative(rootDir, fullPath).replace(/\\/g, '/');

    let stat;
    try {
      stat = fs.lstatSync(fullPath);
    } catch (err) {
      uninspected.push(`No se pudo obtener metadatos de "${rel}": ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }

    if (stat.isSymbolicLink()) {
      violations.push(`Enlace simbólico prohibido en artefacto público: ${rel}`);
      continue;
    }

    if (stat.isDirectory()) {
      if (forbiddenPathSegments.has(entry.name.toLowerCase())) {
        violations.push(`Directorio interno/privado prohibido en artefacto público: ${rel}`);
        continue;
      }
      walkStrict(fullPath, rootDir, violations, uninspected, entries);
      continue;
    }

    if (stat.isFile()) {
      entries.push({ fullPath, rel, size: stat.size });
      continue;
    }

    uninspected.push(`Entrada especial no inspeccionable en artefacto público: ${rel}`);
  }
}

/**
 * Scans a built artifact directory with deep binary inspection (magic bytes,
 * image structure/metadata, ZIP central directory inspection, PDF fail-closed
 * rejection) and full text secret detection. Never trusts file extensions alone
 * and never prints matched secret values.
 */
export function scanDirectoryForSecretsAndForbiddenFiles(targetDir) {
  const rootDir = path.resolve(targetDir);
  if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    return {
      ok: false,
      rootDir,
      filesScanned: 0,
      textFilesScanned: 0,
      binaryFilesDeepScanned: 0,
      archivesInspected: 0,
      violations: [`El directorio de artefacto no existe: ${rootDir}`],
      uninspected: [],
      infoWarnings: [],
    };
  }

  const violations = [];
  const uninspected = [];
  const infoWarnings = [];
  const entries = [];

  walkStrict(rootDir, rootDir, violations, uninspected, entries);

  let textFilesScanned = 0;
  let binaryFilesDeepScanned = 0;
  let archivesInspected = 0;

  for (const { fullPath, rel, size } of entries) {
    const baseLower = path.basename(fullPath).toLowerCase();
    const pathErr = checkForbiddenRelativePath(rel);
    if (pathErr) {
      violations.push(pathErr);
      continue;
    }

    if (size > MAX_TEXT_SCAN_BYTES) {
      uninspected.push(`Archivo demasiado grande para inspección completa (${size} bytes): ${rel}`);
      continue;
    }

    let rawBuffer;
    try {
      rawBuffer = fs.readFileSync(fullPath);
    } catch (err) {
      uninspected.push(`No se pudo leer "${rel}": ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }

    if (knownNoExtSafeFiles.has(baseLower) && size <= 16 && isProbablyUtf8Text(rawBuffer)) {
      textFilesScanned += 1;
      continue;
    }

    const ext = path.extname(baseLower);

    // 1. Magic-byte detection overrides extension (catches renamed PDF/ZIP/archives)
    if (pdfExtensions.has(ext) || isPdfMagic(rawBuffer)) {
      inspectPdfBuffer(rawBuffer, rel, violations);
      continue;
    }

    if (zipExtensions.has(ext) || isZipMagic(rawBuffer)) {
      archivesInspected += 1;
      inspectZipBuffer(rawBuffer, rel, violations, uninspected, infoWarnings);
      continue;
    }

    if (unverifiedArchiveExtensions.has(ext)) {
      uninspected.push(`Formato comprimido no verificable rechazado (fail-closed): ${rel}`);
      continue;
    }

    // 2. Allowed image binaries MUST pass magic-byte + structural + metadata inspection
    if (imageExtensions.has(ext)) {
      binaryFilesDeepScanned += 1;
      inspectImageByExt(rawBuffer, ext, rel, violations, uninspected, infoWarnings);
      continue;
    }

    // 3. Text files must not be disguised binary formats
    if (textExtensions.has(ext)) {
      if (isPngMagic(rawBuffer) || isJpegMagic(rawBuffer) || isGifMagic(rawBuffer) || isWebpMagic(rawBuffer)) {
        violations.push(`Imagen binaria disfrazada con extensión de texto: ${rel}`);
        continue;
      }
      if (!isProbablyUtf8Text(rawBuffer)) {
        uninspected.push(`Archivo con extensión de texto contiene bytes binarios no verificables: ${rel}`);
        continue;
      }
      textFilesScanned += 1;
      scanTextForSecrets(rawBuffer.toString('utf8'), rel, violations, infoWarnings);
      continue;
    }

    // 4. Unknown extensions: scan if pure UTF-8 text, otherwise FAIL CLOSED
    if (isProbablyUtf8Text(rawBuffer)) {
      textFilesScanned += 1;
      scanTextForSecrets(rawBuffer.toString('utf8'), rel, violations, infoWarnings);
    } else {
      uninspected.push(`Archivo binario no verificable rechazado (fail-closed): ${rel}`);
    }
  }

  return {
    ok: violations.length === 0 && uninspected.length === 0,
    rootDir,
    filesScanned: entries.length,
    textFilesScanned,
    binaryFilesDeepScanned,
    archivesInspected,
    violations,
    uninspected,
    infoWarnings,
  };
}

function runCli() {
  const targetDir = process.argv[2] || 'dist';
  const result = scanDirectoryForSecretsAndForbiddenFiles(targetDir);

  for (const note of result.infoWarnings) {
    console.warn(`[verify-dist][INFO] ${note}`);
  }

  if (result.uninspected.length > 0) {
    console.error(`[verify-dist] FALLO: ${result.uninspected.length} entrada(s) no pudieron inspeccionarse en ${result.rootDir}:`);
    for (const item of result.uninspected) console.error(`  - ${item}`);
  }

  if (result.violations.length > 0) {
    console.error(`[verify-dist] FALLO: ${result.violations.length} problema(s) de seguridad en ${result.rootDir}:`);
    for (const v of result.violations) console.error(`  - ${v}`);
  }

  if (!result.ok) {
    process.exit(1);
  }

  console.log(
    `[verify-dist] OK: ${result.filesScanned} archivo(s) inspeccionado(s) (${result.textFilesScanned} texto, ${result.binaryFilesDeepScanned} imagen(es) con validación estructural/metadatos, ${result.archivesInspected} archivo(s) ZIP inspeccionado(s)) en ${result.rootDir}, 0 secretos privados ni archivos no verificables.`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCli();
}
