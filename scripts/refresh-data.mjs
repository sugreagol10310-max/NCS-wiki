import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const base = (process.env.FIREBASE_DATABASE_URL || '').replace(/\/$/, '');
if (!base) throw new Error('FIREBASE_DATABASE_URL is not configured');

const nodes = ['songs', 'daily_history', 'analytics_history'];
const outputDir = join(process.cwd(), 'data', 'music_chart');
await mkdir(outputDir, { recursive: true });

const downloaded = {};
for (const node of nodes) {
  const url = `${base}/music_chart/${node}.json`;
  const response = await fetch(url, { headers: { 'Accept': 'application/json' } });
  if (!response.ok) throw new Error(`${node}: Firebase returned HTTP ${response.status}`);
  const value = await response.json();
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${node}: expected a non-empty JSON object`);
  }
  if (node === 'songs' && Object.keys(value).length === 0) {
    throw new Error('songs: refusing to publish an empty song database');
  }
  downloaded[node] = value;
}

// All three downloads and validations must succeed before replacing any published file.
const stamp = new Date().toISOString();
for (const node of nodes) {
  const target = join(outputDir, `${node}.json`);
  const temp = `${target}.tmp`;
  await writeFile(temp, JSON.stringify(downloaded[node]), 'utf8');
  await rename(temp, target);
}
const meta = {
  updatedAt: stamp,
  updatedAtUnix: Date.now(),
  songCount: Object.keys(downloaded.songs).length,
  dailyHistoryDays: Object.keys(downloaded.daily_history).length,
  analyticsHistoryDays: Object.keys(downloaded.analytics_history).length,
  schemaVersion: 1
};
const metaPath = join(outputDir, 'meta.json');
const metaTemp = `${metaPath}.tmp`;
await writeFile(metaTemp, JSON.stringify(meta, null, 2) + '\n', 'utf8');
await rename(metaTemp, metaPath);
console.log('Snapshot refreshed:', meta);
