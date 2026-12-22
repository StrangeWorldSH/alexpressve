import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_TEXT_SCAN_BYTES = 64 * 1024 * 1024; // 64 MiB hard ceiling (fail closed if exceeded)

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

const knownBinaryAssetExtensions = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.ico',
  '.bmp',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.otf',
  '.mp3',
  '.wav',
  '.ogg',
  '.mp4',
  '.webm',
  '.pdf',
  '.zip',
]);

const knownNoExtSafeFiles = new Set(['.nojekyll']);

function findLineNumber(content, matchIndex) {
  let line = 1;
  for (let i = 0; i < matchIndex && i < content.length; i += 1) {
    if (content.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function isProbablyUtf8Text(buffer) {
  // Null byte inside a file with unknown extension indicates binary content
  return !buffer.includes(0);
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
 * Scans a built artifact directory for forbidden files, internal paths,
 * hardcoded credentials/tokens, and any uninspectable entries.
 * Never returns or prints matched secret values.
 */
export function scanDirectoryForSecretsAndForbiddenFiles(targetDir) {
  const rootDir = path.resolve(targetDir);
  if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    return {
      ok: false,
      rootDir,
      filesScanned: 0,
      textFilesScanned: 0,
      binaryAssetsVerifiedByName: 0,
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
  let binaryAssetsVerifiedByName = 0;

  for (const { fullPath, rel, size } of entries) {
    const base = path.basename(fullPath);
    const baseLower = base.toLowerCase();
    const segments = rel.split('/');

    if (segments.slice(0, -1).some((s) => forbiddenPathSegments.has(s.toLowerCase()))) {
      violations.push(`Ruta interna prohibida en artefacto público: ${rel}`);
      continue;
    }

    if (forbiddenExactNames.has(baseLower)) {
      violations.push(`Archivo interno/privado prohibido en artefacto público: ${rel}`);
      continue;
    }

    if (forbiddenPatterns.some((re) => re.test(base))) {
      violations.push(`Archivo no publicable (patrón prohibido): ${rel}`);
      continue;
    }

    if (knownNoExtSafeFiles.has(baseLower) && size <= 16) {
      textFilesScanned += 1;
      continue;
    }

    const ext = path.extname(baseLower);

    if (knownBinaryAssetExtensions.has(ext)) {
      binaryAssetsVerifiedByName += 1;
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

    if (!textExtensions.has(ext) && !isProbablyUtf8Text(rawBuffer)) {
      uninspected.push(`Archivo binario con extensión desconocida no inspeccionable: ${rel}`);
      continue;
    }

    const content = rawBuffer.toString('utf8');
    textFilesScanned += 1;

    for (const { label, re } of secretContentPatterns) {
      const match = re.exec(content);
      if (match) {
        const line = findLineNumber(content, match.index);
        violations.push(`Posible secreto (${label}) detectado en ${rel}:${line} (valor oculto)`);
      }
    }

    const publicKeyMatches = content.match(publicGoogleApiKeyPattern);
    if (publicKeyMatches && publicKeyMatches.length > 0) {
      infoWarnings.push(
        `Clave pública Google API (AIza...) detectada (${publicKeyMatches.length} ocurrencia(s)) en ${rel} (valor oculto; verifica restricciones de dominio en Google Cloud Console)`
      );
    }
  }

  return {
    ok: violations.length === 0 && uninspected.length === 0,
    rootDir,
    filesScanned: entries.length,
    textFilesScanned,
    binaryAssetsVerifiedByName,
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
    `[verify-dist] OK: ${result.filesScanned} archivo(s) inspeccionado(s) (${result.textFilesScanned} de texto, ${result.binaryAssetsVerifiedByName} asset(s) binario(s) validado(s) por nombre) en ${result.rootDir}, 0 secretos privados ni archivos no inspeccionables.`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCli();
}
