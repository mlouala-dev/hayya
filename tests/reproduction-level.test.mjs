import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation, birthChanceForLevel } from '../web/sim.js';
import { DEFAULT_SETTINGS, SETTING_GROUPS, normalizeSettings } from '../web/settings.js';

function world(settings = {}) {
  const sim = new Simulation(1000, 700, {
    initialCells: 1, maxCells: 20, autoRestart: false,
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    upgradeChance: 0, downgradeChance: 0, reproductionCooldown: 5,
    accelerationEnabled: false, ...settings,
  }, () => 0.5);
  sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts = [];
  return sim;
}

function pair(sim, level) {
  const a = sim.addCell({ level, x: 400, y: 350 });
  const b = sim.addCell({ level, x: 700, y: 350 });
  b.x = a.x + a.radius + b.radius;
  return [a, b];
}

test('reproduction defaults lose five percentage points from level one and level ten remains sterile', () => {
  assert.equal(DEFAULT_SETTINGS.birthChance, 0.5);
  assert.deepEqual(Array.from({ length: 10 }, (_, i) => birthChanceForLevel(i + 1)),
    [0.5, 0.45, 0.4, 0.35, 0.3, 0.25, 0.2, 0.15, 0.1, 0]);
  assert.equal(birthChanceForLevel(1, 0.75), 0.75);
  assert.equal(birthChanceForLevel(9, 0.75), 0.35);
  assert.equal(birthChanceForLevel(3, 0.1), 0);
  assert.equal(birthChanceForLevel(9, 0.1), 0);
  assert.equal(birthChanceForLevel(10, 1), 0);
});

test('actual same-level contacts use the level-specific success boundary and retain both cooldowns', () => {
  for (let level = 1; level <= 9; level++) {
    const chance = birthChanceForLevel(level);
    for (const success of [true, false]) {
      const sim = world(), parents = pair(sim, level);
      let chooseEncounter = level >= 6;
      sim.random = () => {
        if (chooseEncounter) { chooseEncounter = false; return 0.99; }
        return chance - (success ? 1e-10 : 0);
      };
      sim.resolveContacts();
      assert.equal(sim.stats.births, Number(success), `level ${level}, success ${success}`);
      assert.equal(sim.cells.length, success ? 3 : 2);
      assert.ok(parents.every(cell => cell.cooldown === 5));
      assert.equal(sim.birthEchoes.length, Number(success));
      assert.equal(sim.stats.fights, 0);
    }
  }
});

test('zero odds never produce a newborn and top-level contacts remain combat', () => {
  const low = world({ birthChance: 0.1 });
  pair(low, 3); low.random = () => 0; low.resolveContacts();
  assert.equal(low.stats.births, 0);
  const top = world({ birthChance: 1 });
  pair(top, 10); top.random = () => 0; top.resolveContacts();
  assert.equal(top.stats.births, 0);
  assert.equal(top.stats.fights, 1);
});

test('a high-level failed reproduction roll blocks fresh encounter choices throughout the global cooldown', () => {
  const sim = world(), [parent, previousPartner] = pair(sim, 8);
  const freshPartner = sim.addCell({ level: 8, x: 800, y: 100 });
  let rolls = 0;
  sim.random = () => ++rolls === 1 ? 0.99 : 0.2;
  sim.resolveContacts();
  assert.equal(sim.stats.births, 0);
  assert.equal(sim.stats.fights, 0);
  assert.equal(rolls, 2, 'choose reproduction before rolling its birth probability');
  previousPartner.x = 800; previousPartner.y = 500;
  freshPartner.x = parent.x + parent.radius + freshPartner.radius;
  freshPartner.y = parent.y;
  sim.resolveContacts();
  assert.equal(sim.stats.births, 0);
  assert.equal(sim.stats.fights, 0);
  assert.equal(rolls, 2, 'changing partners must not roll either encounter choice or reproduction during recovery');
  assert.equal(parent.cooldown, 5);
  assert.equal(freshPartner.cooldown, 0);
});

test('the old saved default migrates once while custom and versioned birth probabilities survive', () => {
  const migrated = normalizeSettings({ birthChance: 0.8, reproductionCooldown: 12, baseSpeed: 80 });
  assert.equal(migrated.birthChance, 0.5);
  assert.equal(migrated.reproductionProbabilityVersion, 1);
  assert.equal(migrated.reproductionCooldown, 12);
  assert.equal(migrated.baseSpeed, 80);
  for (const custom of [0, 0.2, 0.65, 1]) {
    assert.equal(normalizeSettings({ birthChance: custom }).birthChance, custom);
  }
  const explicit = normalizeSettings({ reproductionProbabilityVersion: 1, birthChance: 0.8 });
  assert.equal(explicit.birthChance, 0.8);
  assert.deepEqual(normalizeSettings(JSON.parse(JSON.stringify(explicit))), explicit);
});

test('birth control describes its level-one base and nearby-cell grouping is an independent appearance option', () => {
  const field = SETTING_GROUPS.flatMap(group => group.fields).find(item => item.key === 'birthChance');
  assert.equal(field.label, 'Level 1 birth probability');
  assert.match(field.help, /5 percentage points/);
  assert.equal(DEFAULT_SETTINGS.showCellBlobs, true);
  const appearance = SETTING_GROUPS.find(group => group.title === 'Appearance');
  const blobs = appearance.fields.find(item => item.key === 'showCellBlobs');
  assert.equal(blobs.type, 'boolean');
  assert.equal(blobs.label, 'Group nearby cells');
  assert.equal(normalizeSettings({ showCellBlobs: false }).showCellBlobs, false);
  assert.equal(normalizeSettings({ showCellBlobs: 'false' }).showCellBlobs, true);
});
