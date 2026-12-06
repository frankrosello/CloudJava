/* Download pinned, verified release JARs and generate the preload catalog. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const dir = 'Preload';
const apps = [
  { file: 'discofi_lite.jar', url: 'https://github.com/gtrxAC/Discofi/releases/download/v1.0.1/discofi_lite.jar', sha256: '6aea95f24c84b2c1aefad9862bd12899a689b9024596101d3aa2f38a788fb044' },
  { file: 'discord_midp2_alt.jar', url: 'https://github.com/gtrxAC/discord-j2me/releases/download/v5.3.1/discord_midp2_alt.jar', sha256: 'b8ee647274d8ef180c2746c4cc7acfe32facfc52dcf83042833a11a1531219f8' }
];
function digest(buffer) { return crypto.createHash('sha256').update(buffer).digest('hex'); }
async function main() {
  fs.mkdirSync(dir, { recursive: true });
  for (const app of apps) {
    const target = path.join(dir, app.file);
    if (fs.existsSync(target) && digest(fs.readFileSync(target)) === app.sha256) continue;
    const response = await fetch(app.url, { redirect: 'follow', signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(app.file + ': HTTP ' + response.status);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (digest(bytes) !== app.sha256) throw new Error(app.file + ': SHA-256 mismatch');
    fs.writeFileSync(target, bytes);
    console.log('Verified ' + app.file);
  }
  const list = fs.readdirSync(dir).filter(f => /\.jar$/i.test(f)).sort();
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(list, null, 1));
  console.log('Preload: ' + list.length + ' jar(s)');
}
main().catch(err => { console.error(err); process.exitCode = 1; });
