import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SKIN, SKINS, pickSkin } from '../../overlay/skins/index.js';

test('the default skin is one of the listed skins', () => {
  assert.ok(SKINS.includes(DEFAULT_SKIN));
});

test('every listed skin is a plain folder name', () => {
  for (const skin of SKINS) assert.match(skin, /^[a-z0-9-]+$/, skin);
});

test('pickSkin accepts listed skins, case-insensitively', () => {
  assert.equal(pickSkin('eve'), 'eve');
  assert.equal(pickSkin(' Eve '), 'eve');
});

test('pickSkin falls back to the default for anything else', () => {
  for (const bad of [null, '', 'nope', '../core', 'eve/../../x']) {
    assert.equal(pickSkin(bad), DEFAULT_SKIN, String(bad));
  }
});
