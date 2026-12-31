// Empaqueta electron-updater en dist-electron/ (la aplicación instalada no lleva node_modules) con los avisos de licencia de lo que incluye.
const fs = require('node:fs');
const path = require('node:path');
const { buildSync } = require('esbuild');

const root = path.join(__dirname, '..'), out = path.join(root, 'dist-electron');
const { metafile } = buildSync({
  stdin: { contents: "exports.NsisUpdater = require('electron-updater/out/NsisUpdater').NsisUpdater;", resolveDir: root },
  bundle: true, platform: 'node', format: 'cjs', target: 'node22', minify: true, external: ['electron'], alias: { sax: path.join(__dirname, 'vacio.cjs') }, logLevel: 'error', metafile: true, outfile: path.join(out, 'electron-updater.cjs'),
});
const paquetes = [...new Set(Object.keys(metafile.inputs).map((f) => /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(f)?.[1]).filter(Boolean))].sort();
const avisos = paquetes.map((r) => {
  const dir = path.join(root, r), n = r.slice(r.lastIndexOf('node_modules/') + 13), p = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')), lic = fs.readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
  return `${n} ${p.version} (${p.license})\n${'-'.repeat(60)}\n${lic ? fs.readFileSync(path.join(dir, lic), 'utf8').trim() : `Licencia ${p.license}. ${p.repository?.url ?? p.repository ?? ''}`}`;
});
fs.writeFileSync(path.join(root, 'docs', 'licencias', 'dependencias-electron-updater.txt'), avisos.join('\n\n\n').replace(/\r\n/g, '\n') + '\n');
console.log(`Actualizador empaquetado en dist-electron/ (${paquetes.length} paquetes)`);
