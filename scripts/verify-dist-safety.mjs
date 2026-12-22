import fs from 'node:fs';
import path from 'node:path';

const distDir = path.resolve(process.argv[2] || 'dist');

if (!fs.existsSync(distDir) || !fs.statSync(distDir).isDirectory()) {
  console.error(`[verify-dist] El directorio de artefacto no existe: ${distDir}`);
  process.exit(1);
}

const forbiddenExactNames = new Set([
  'console.txt',
  'security_spec.md',
  'walkthrough.md',
  'firebase-blueprint.json',
  'firebase-applet-config.json',
  'google-services.json',
  'package.json',
  'package-lock.json',
  'bun.lock',
  'render.yaml',
  'dockerfile',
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
  /\.(pem|key|p12|jks|keystore)$/i,
  /\.log$/i,
];

const secretContentPatterns = [
  { label: 'PEM private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { label: 'service_account JSON', re: /"type"\s*:\s*"service_account"/ },
  { label: 'OpenAI/Groq-style key', re: /\b(?:sk|gsk)_[A-Za-z0-9]{20,}\b/ },
  { label: 'GitHub PAT', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
];

const textExtensions = new Set(['.html', '.js', '.mjs', '.cjs', '.css', '.json', '.txt', '.md', '.xml', '.svg']);

function walk(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walk(fullPath));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

const violations = [];
const files = walk(distDir);

for (const filePath of files) {
  const rel = path.relative(distDir, filePath).replace(/\\/g, '/');
  const base = path.basename(filePath);
  const baseLower = base.toLowerCase();

  if (forbiddenExactNames.has(baseLower)) {
    violations.push(`Archivo interno/privado prohibido en dist: ${rel}`);
    continue;
  }

  if (forbiddenPatterns.some((re) => re.test(base))) {
    violations.push(`Archivo no publicable en dist (patrón prohibido): ${rel}`);
    continue;
  }

  const ext = path.extname(baseLower);
  if (textExtensions.has(ext)) {
    const size = fs.statSync(filePath).size;
    if (size <= 5 * 1024 * 1024) {
      const content = fs.readFileSync(filePath, 'utf8');
      for (const { label, re } of secretContentPatterns) {
        if (re.test(content)) {
          violations.push(`Posible secreto (${label}) detectado en dist: ${rel}`);
        }
      }
    }
  }
}

if (violations.length > 0) {
  console.error(`[verify-dist] FALLO: Se encontraron ${violations.length} problema(s) en ${distDir}:`);
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}

console.log(`[verify-dist] OK: ${files.length} archivo(s) revisado(s) en ${distDir}, sin reglas, logs ni secretos detectados.`);
