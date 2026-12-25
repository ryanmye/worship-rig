// The Mac and iPad app carry the app's icon (2.0 to 2.11 went out without one: an empty tile in the Dock).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const at = (p) => fileURLToPath(new URL(`../../../native/apple/${p}`, import.meta.url));
const SET = 'Assets.xcassets/AppIcon.appiconset';
const size = (png) => [png.readUInt32BE(16), png.readUInt32BE(20)];

test('both app targets take the icon set, and the release build refuses an app without one', () => {
  const yml = readFileSync(at('project.yml'), 'utf8');
  assert.match(yml, /ASSETCATALOG_COMPILER_APPICON_NAME: AppIcon\n/);
  const [mac, ipad] = yml.slice(yml.indexOf('\ntargets:')).split('\n  WorshipRig-iPad:');
  for (const t of [mac, ipad]) assert.match(t, /- path: Assets\.xcassets/);
  assert.match(readFileSync(at('scripts/package-release.sh'), 'utf8'), /die "the app has no icon/);
});

test('every size of the icon set is there, in its size; the iPad\'s has no transparency', () => {
  const { images } = JSON.parse(readFileSync(at(`${SET}/Contents.json`), 'utf8'));
  assert.equal(images.filter((i) => i.idiom === 'mac').length, 10);
  for (const i of images) {
    const png = readFileSync(at(`${SET}/${i.filename}`));
    const px = parseInt(i.size, 10) * parseInt(i.scale || '1x', 10);
    assert.deepEqual(size(png), [px, px], i.filename);
    if (i.platform === 'ios') assert.equal(png[25] & 4, 0, 'no alpha channel'); // PNG colour type
  }
});
