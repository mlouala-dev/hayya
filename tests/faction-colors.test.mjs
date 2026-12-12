import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_FACTION_COLORS, cellColor, factionBaseColor, factionLevelColor } from '../web/factions.js';

const rgb = color => [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16));

test('faction colors retain distinct hues and increase brightness through ten levels', () => {
  assert.equal(new Set(DEFAULT_FACTION_COLORS).size, 8);
  for (let faction = 0; faction < 8; faction++) {
    let previous = [0, 0, 0];
    const levels = new Set();
    for (let level = 1; level <= 10; level++) {
      const color = factionLevelColor(faction, level);
      const channels = rgb(color);
      assert.ok(channels.every((value, index) => value >= previous[index]));
      assert.ok(channels.some((value, index) => value > previous[index]));
      levels.add(color); previous = channels;
    }
    assert.equal(levels.size, 10);
    assert.equal(factionLevelColor(faction, 10), DEFAULT_FACTION_COLORS[faction]);
  }
});

test('ordinary mode retains its editable level palette while factions use their own palette', () => {
  const settings = { levelColors: Array(10).fill('#123456'), factionMode: false };
  assert.equal(cellColor({ level: 6, factionId: 1 }, settings), '#123456');
  settings.factionMode = true;
  assert.equal(cellColor({ level: 6, factionId: 1 }, settings), factionLevelColor(1, 6));
  assert.equal(cellColor({ level: 6, factionId: null }, settings), '#123456');
  assert.notEqual(cellColor({ level: 6, factionId: 0 }, settings), cellColor({ level: 6, factionId: 1 }, settings));
});

test('editable faction hues apply immediately without mutating input or sharing stale colors', () => {
  const settings = { factionColors: [...DEFAULT_FACTION_COLORS] };
  const before = JSON.stringify(settings);
  assert.equal(factionLevelColor(2, 1, settings), '#386c51');
  assert.equal(JSON.stringify(settings), before);
  settings.factionColors[2] = '#f08040';
  assert.equal(factionBaseColor(2, settings), '#f08040');
  assert.equal(factionLevelColor(2, 1, settings), '#784020');
  assert.equal(factionLevelColor(2, 10, settings), '#f08040');
});

test('malformed colors and out-of-range levels have safe deterministic fallbacks', () => {
  assert.equal(factionBaseColor(1, { factionColors: [null, 'url(x)'] }), DEFAULT_FACTION_COLORS[1]);
  assert.equal(factionBaseColor(NaN), DEFAULT_FACTION_COLORS[0]);
  assert.equal(factionLevelColor(0, -10), factionLevelColor(0, 1));
  assert.equal(factionLevelColor(0, 99), factionLevelColor(0, 10));
  assert.equal(factionLevelColor(0, NaN), factionLevelColor(0, 1));
});
