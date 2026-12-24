// The phone's pages (app/remote) say "the Mac": the packaged Windows app's copy says "the PC". The pages can't ask what
// serves them before they are paired, and in git they stay as they are. ci/app.ps1 runs this on the copy it packages:
//   node phone-words.mjs <folder of app/remote>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Whole phrases only: a rule never touches a name in the code (macLimited, /Mac|iPhone/, "This Mac" of a selector). */
export const RULES = Object.freeze([
  [/Settings › Mac\b/g, 'Settings › PC'],
  [/\b([Tt]he) Mac\b/g, '$1 PC'],
  [/\bMac (locked|screen locked|output level)\b/g, 'PC $1'],
]);

/** @param {string} text */
export const pcWords = (text) => RULES.reduce((t, [from, to]) => t.replace(from, to), text);

/** Every page, script and style below `dir`. @returns {string[]} the files that changed */
export function rewrite(dir) {
  const changed = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) changed.push(...rewrite(f));
    else if (/\.(html|js|css)$/.test(e.name)) {
      const was = fs.readFileSync(f, 'utf8');
      const now = pcWords(was);
      if (now !== was) {
        fs.writeFileSync(f, now);
        changed.push(f);
      }
    }
  }
  return changed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir || !fs.existsSync(path.join(dir, 'index.html'))) {
    console.error('usage: node phone-words.mjs <folder of app/remote>');
    process.exit(2);
  }
  console.log(`The phone's pages say "the PC": ${rewrite(dir).length} files`);
}
