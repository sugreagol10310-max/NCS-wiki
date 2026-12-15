
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getDatabase } from 'firebase-admin/database';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const outputPath = path.join(repoRoot, 'data', 'hall_of_fame.json');
const databaseURL = process.env.FIREBASE_DATABASE_URL;
const serviceAccountText = process.env.FIREBASE_SERVICE_ACCOUNT;

if (!databaseURL) throw new Error('Missing FIREBASE_DATABASE_URL environment variable.');
if (!serviceAccountText) throw new Error('Missing FIREBASE_SERVICE_ACCOUNT environment variable.');

let serviceAccount;
try {
  serviceAccount = JSON.parse(serviceAccountText);
} catch (error) {
  throw new Error(`FIREBASE_SERVICE_ACCOUNT is not valid JSON: ${error.message}`);
}

if (!serviceAccount.project_id || !serviceAccount.private_key || !serviceAccount.client_email) {
  throw new Error('FIREBASE_SERVICE_ACCOUNT must be a complete service-account JSON object.');
}

const app = getApps()[0] ?? initializeApp({
  credential: cert(serviceAccount),
  databaseURL
});

try {
  const snapshot = await getDatabase(app).ref('hall_of_fame').once('value');
  const raw = snapshot.val() ?? {};
  const rawEntries = raw.entries ?? {};
  const rawHistory = raw.history ?? {};

  function requireRecord(value, label) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`${label} must be an object keyed by ID.`);
    }
    return value;
  }

  requireRecord(rawEntries, 'hall_of_fame/entries');
  requireRecord(rawHistory, 'hall_of_fame/history');

  const categoryOrder = ['super', 'hall', 'near', 'important'];

  const entries = Object.entries(rawEntries).map(([id, entry]) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Invalid Hall of Fame entry: ${id}`);
    }
    if (String(entry.songId ?? id) !== String(id)) {
      throw new Error(`Song ID mismatch in Hall of Fame entry: ${id}`);
    }
    if (!categoryOrder.includes(entry.category)) {
      throw new Error(`Invalid category in Hall of Fame entry: ${id}`);
    }
    if (!['active', 'removed'].includes(entry.status)) {
      throw new Error(`Invalid status in Hall of Fame entry: ${id}`);
    }
    return { id, ...entry, songId: String(entry.songId ?? id) };
  }).sort((a, b) =>
    categoryOrder.indexOf(a.category) - categoryOrder.indexOf(b.category) ||
    String(b.inductedAt ?? '').localeCompare(String(a.inductedAt ?? ''))
  );

  const history = Object.entries(rawHistory).map(([id, event]) => {
    if (!event || typeof event !== 'object' || Array.isArray(event)) {
      throw new Error(`Invalid Hall of Fame history event: ${id}`);
    }
    if (!event.songId || !event.action || !event.at) {
      throw new Error(`Incomplete Hall of Fame history event: ${id}`);
    }
    return { id, ...event, songId: String(event.songId) };
  }).sort((a, b) => String(b.at).localeCompare(String(a.at)));

  const output = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    categories: [
      { id: 'super', name: '超殿堂' },
      { id: 'hall', name: '殿堂' },
      { id: 'near', name: '準殿堂' },
      { id: 'important', name: '重要曲' }
    ],
    entries,
    history
  };

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const temporaryPath = `${outputPath}.tmp`;
  await fs.writeFile(temporaryPath, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
  await fs.rename(temporaryPath, outputPath);

  console.log(`Exported ${entries.length} entries (${entries.filter(e => e.status !== 'removed').length} active) and ${history.length} history events.`);
  console.log(`Updated ${path.relative(repoRoot, outputPath)} at ${output.updatedAt}.`);

} finally {
  await app.delete();
  console.log('Firebase Admin app closed.');
}
