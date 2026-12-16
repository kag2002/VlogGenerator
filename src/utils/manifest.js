import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MEDIA_EXTS, SOURCE_MANIFEST_PATH } from './paths.js';

export function sha1File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha1');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export function sha256Text(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

export async function listMediaFiles(sourceRoot, { recursive = false } = {}) {
  const out = [];
  async function walk(dir) {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'vlog' || entry.name === 'node_modules') continue;
        if (recursive) await walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (MEDIA_EXTS.has(ext)) {
        out.push(path.relative(sourceRoot, full));
      }
    }
  }
  await walk(sourceRoot);
  out.sort();
  return out;
}

export async function generateSourceManifest(sourceRoot, outPath = SOURCE_MANIFEST_PATH, { recursive = false } = {}) {
  const relFiles = await listMediaFiles(sourceRoot, { recursive });
  const files = [];
  for (const rel of relFiles) {
    const abs = path.join(sourceRoot, rel);
    const stat = await fs.promises.stat(abs);
    const sha1 = await sha1File(abs);
    files.push({ path: rel, size: stat.size, sha1 });
  }
  const manifest = {
    version: 1,
    generatedAt: new Date().toISOString(),
    root: '.',
    count: files.length,
    totalBytes: files.reduce((acc, f) => acc + f.size, 0),
    files,
  };
  await fs.promises.mkdir(path.dirname(outPath), { recursive: true });
  await fs.promises.writeFile(outPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return manifest;
}

export async function verifySourceManifest(sourceRoot, manifestPath = SOURCE_MANIFEST_PATH) {
  if (!fs.existsSync(manifestPath)) {
    return { ok: false, error: `Manifest not found at ${manifestPath}`, checked: 0, mismatches: [] };
  }
  const manifest = JSON.parse(await fs.promises.readFile(manifestPath, 'utf8'));
  const mismatches = [];
  for (const entry of manifest.files) {
    const abs = path.join(sourceRoot, entry.path);
    if (!fs.existsSync(abs)) {
      mismatches.push({ path: entry.path, reason: 'missing' });
      continue;
    }
    const stat = await fs.promises.stat(abs);
    if (stat.size !== entry.size) {
      mismatches.push({ path: entry.path, reason: `size changed (${entry.size} -> ${stat.size})` });
      continue;
    }
    const sha1 = await sha1File(abs);
    if (sha1 !== entry.sha1) {
      mismatches.push({ path: entry.path, reason: `sha1 changed (${entry.sha1} -> ${sha1})` });
    }
  }
  return {
    ok: mismatches.length === 0,
    checked: manifest.files.length,
    mismatches,
  };
}
