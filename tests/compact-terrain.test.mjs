import test from 'node:test';
import assert from 'node:assert/strict';
import { generateEnvironment } from '../web/environment.js';

const seeds = [7919, 39595, 102947, 126704];
const seeded = seed => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const limits = mobile => mobile
  ? { fill: 0.02, box: 0.05, width: 0.34, height: 0.22, short: 0.4, total: 0.1 }
  : { fill: 0.04, box: 0.07, width: 0.28, height: 0.3, short: 0.48, total: 0.2 };

function area(points) {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    sum += a.x * b.y - a.y * b.x;
  }
  return Math.abs(sum) / 2;
}

function footprint(environment, island) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const point of island.points) {
    minX = Math.min(minX, point.x); minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y);
  }
  const width = maxX - minX, height = maxY - minY, viewport = environment.width * environment.height;
  return {
    fill: area(island.points) / viewport,
    box: width * height / viewport,
    width: width / environment.width,
    height: height / environment.height,
    short: Math.max(width, height) / Math.min(environment.width, environment.height),
    centerX: (minX + maxX) / (2 * environment.width),
    centerY: (minY + maxY) / (2 * environment.height),
  };
}

function checkCompact(environment, mobile, minimum) {
  const cap = limits(mobile), facts = environment.islands.map(island => footprint(environment, island));
  for (const fact of facts) for (const key of ['fill', 'box', 'width', 'height', 'short']) {
    assert.ok(fact[key] > 0 && fact[key] <= cap[key] + 1e-9,
      `${mobile ? 'mobile' : 'desktop'} ${environment.width}×${environment.height}: island ${key}=${fact[key]} exceeds ${cap[key]}`);
  }
  assert.ok(facts.reduce((sum, fact) => sum + fact.fill, 0) <= cap.total + 1e-9);
  const blocked = environment.obstacles.reduce((sum, obstacle) => sum + area(obstacle.points), 0);
  assert.ok(1 - blocked / (environment.width * environment.height) >= minimum / 100 - 1e-9);
  if (minimum === 100) assert.equal(environment.obstacles.length, 0);
  else assert.ok(facts.length >= 1 && facts.length <= 5);
  return facts;
}

let sceneCache;
function scenes() {
  return sceneCache ??= [false, true].flatMap(mobile => seeds.flatMap(seed => [
    mobile ? [420, 840] : [1200, 800], mobile ? [840, 420] : [800, 1200],
  ].flatMap(([width, height]) => [50, 65, 80, 99, 100].map(minimum => ({
    seed, mobile, minimum,
    environment: generateEnvironment(width, height, minimum, seeded(seed), { mobile }),
  })))));
}

test('desktop islands respect filled, bounding-box, viewport-span and physical-short-side caps', () => {
  for (const { mobile, minimum, environment } of scenes().filter(scene => !scene.mobile)) checkCompact(environment, mobile, minimum);
});

test('mobile islands stay compact in portrait and landscape at every supported free-area extreme', () => {
  for (const { mobile, minimum, environment } of scenes().filter(scene => scene.mobile)) checkCompact(environment, mobile, minimum);
});

function dominantSide(environment, polygon) {
  const lengths = [0, 0, 0, 0], epsilon = 1e-7;
  for (let i = 0; i < polygon.points.length; i++) {
    const a = polygon.points[i], b = polygon.points[(i + 1) % polygon.points.length], length = Math.hypot(b.x - a.x, b.y - a.y);
    if (Math.abs(a.x) < epsilon && Math.abs(b.x) < epsilon) lengths[0] += length;
    if (Math.abs(a.x - environment.width) < epsilon && Math.abs(b.x - environment.width) < epsilon) lengths[1] += length;
    if (Math.abs(a.y) < epsilon && Math.abs(b.y) < epsilon) lengths[2] += length;
    if (Math.abs(a.y - environment.height) < epsilon && Math.abs(b.y - environment.height) < epsilon) lengths[3] += length;
  }
  const side = lengths.indexOf(Math.max(...lengths));
  assert.ok(lengths[side] > 0, 'each shore must attach to an actual viewport edge');
  return side;
}

test('all four viewport edges have their own irregular shore rather than two straight bands', () => {
  for (const { minimum, environment } of scenes()) {
    if (minimum === 100) continue;
    const shores = environment.obstacles.filter(obstacle => obstacle.kind === 'border');
    assert.equal(shores.length, 4);
    const sides = new Set();
    for (const shore of shores) {
      const side = dominantSide(environment, shore);
      sides.add(side);
      const inner = shore.points.filter(point => point.x > 1e-7 && point.x < environment.width - 1e-7 && point.y > 1e-7 && point.y < environment.height - 1e-7);
      assert.ok(inner.length >= 5, 'each shore needs a sampled inner coastline');
      const values = inner.map(point => side < 2 ? point.x : point.y);
      assert.ok(Math.max(...values) - Math.min(...values) > Math.min(environment.width, environment.height) * 1e-7,
        'the coastline must vary its distance from its viewport edge');
    }
    assert.equal(sides.size, 4);
  }
});

function pointSegmentSquared(point, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return (point.x - a.x - t * dx) ** 2 + (point.y - a.y - t * dy) ** 2;
}

function polygonGap(a, b) {
  let best = Infinity;
  for (let i = 0; i < a.points.length; i++) for (let j = 0; j < b.points.length; j++) {
    const a0 = a.points[i], a1 = a.points[(i + 1) % a.points.length], b0 = b.points[j], b1 = b.points[(j + 1) % b.points.length];
    if (cross(a0, a1, b0) * cross(a0, a1, b1) < 0 && cross(b0, b1, a0) * cross(b0, b1, a1) < 0) return 0;
    best = Math.min(best, pointSegmentSquared(a0, b0, b1), pointSegmentSquared(a1, b0, b1), pointSegmentSquared(b0, a0, a1), pointSegmentSquared(b1, a0, a1));
  }
  return Math.sqrt(best);
}

test('compact islands leave visible water between other islands and all shores', () => {
  for (const { minimum, environment } of scenes()) {
    if (minimum === 100) continue;
    const gap = Math.min(environment.width, environment.height) * 0.012;
    for (let i = 0; i < environment.islands.length; i++) {
      const island = environment.islands[i];
      for (const obstacle of environment.obstacles) {
        if (obstacle === island || (obstacle.kind === 'island' && environment.islands.indexOf(obstacle) < i)) continue;
        assert.ok(polygonGap(island, obstacle) >= gap - 1e-6,
          `island water gap must be at least 1.2% of the ${environment.width}×${environment.height} short side`);
      }
    }
  }
});

test('seeded compact scenes vary count and size and distribute islands beyond a central row', () => {
  for (const mobile of [false, true]) {
    const selected = scenes().filter(scene => scene.mobile === mobile && scene.minimum === (mobile ? 80 : 65));
    const facts = selected.map(scene => checkCompact(scene.environment, mobile, scene.minimum));
    const counts = new Set(facts.map(list => list.length));
    assert.ok(counts.has(5), 'five compact islands remain reachable');
    assert.ok(counts.size >= 3, 'fresh scenes vary the visible island count');
    assert.ok(facts.some(list => list.length > 1 && Math.max(...list.map(item => item.fill)) / Math.min(...list.map(item => item.fill)) >= 2),
      'some scenes must mix visibly different island sizes');
    const all = facts.flat();
    assert.ok(Math.min(...all.map(item => item.centerX)) < 0.35 && Math.max(...all.map(item => item.centerX)) > 0.65);
    assert.ok(Math.min(...all.map(item => item.centerY)) < 0.35 && Math.max(...all.map(item => item.centerY)) > 0.65,
      'placement must use upper and lower water rather than a fixed central row');
  }
});

test('a compact primary island can occupy the center without forcing every scene into the center', () => {
  for (const mobile of [false, true]) {
    const width = mobile ? 420 : 1200, height = mobile ? 840 : 800, minimum = mobile ? 80 : 65;
    const containsCenter = [];
    for (let index = 1; index <= 18; index++) {
      const seed = index * 7919;
      const cached = scenes().find(scene => scene.mobile === mobile && scene.seed === seed && scene.minimum === minimum && scene.environment.width === width && scene.environment.height === height);
      const environment = cached?.environment ?? generateEnvironment(width, height, minimum, seeded(seed), { mobile });
      checkCompact(environment, mobile, minimum);
      const primary = environment.islands.reduce((largest, island) => area(island.points) > area(largest.points) ? island : largest);
      const fact = footprint(environment, primary);
      containsCenter.push(Math.abs(fact.centerX - 0.5) <= fact.width / 2 && Math.abs(fact.centerY - 0.5) <= fact.height / 2);
    }
    assert.ok(containsCenter.some(Boolean), 'the viewport center must not be an excluded island-placement region');
    assert.ok(containsCenter.some(value => !value), 'central placement remains a possibility rather than a fixed scene layout');
  }
});

test('aspect changes conservatively shrink footprints while preserving outlines and restoring the original scene', () => {
  for (const mobile of [false, true]) {
    const environment = generateEnvironment(1200, 800, 65, seeded(102947), { mobile });
    const original = environment.islands.map(island => island.points.map(point => ({ x: point.x / 1200, y: point.y / 800 })));
    const originalFacts = checkCompact(environment, mobile, 65);
    const originalFilled = originalFacts.reduce((sum, item) => sum + item.fill, 0);
    environment.resize(600, 400);
    const proportional = checkCompact(environment, mobile, 65).reduce((sum, item) => sum + item.fill, 0);
    assert.ok(Math.abs(proportional - originalFilled) < 1e-12);
    for (const [width, height] of [[420, 1400], [2200, 320]]) {
      environment.resize(width, height);
      const resized = checkCompact(environment, mobile, 65);
      assert.ok(resized.reduce((sum, item) => sum + item.fill, 0) <= originalFilled + 1e-12);
      environment.islands.forEach((island, index) => {
        assert.ok(Math.abs(resized[index].centerX - originalFacts[index].centerX) < 1e-10);
        assert.ok(Math.abs(resized[index].centerY - originalFacts[index].centerY) < 1e-10);
        const before = original[index].map(point => ({ x: point.x * 1200, y: point.y * 800 })), after = island.points;
        assert.equal(after.length, before.length, 'resize must preserve the generated outline');
        const bx = before[1].x - before[0].x, by = before[1].y - before[0].y;
        const ax = after[1].x - after[0].x, ay = after[1].y - after[0].y;
        const scale = Math.hypot(ax, ay) / Math.hypot(bx, by);
        for (let vertex = 1; vertex < before.length; vertex++) {
          assert.ok(Math.abs((after[vertex].x - after[0].x) - (before[vertex].x - before[0].x) * scale) < 1e-8);
          assert.ok(Math.abs((after[vertex].y - after[0].y) - (before[vertex].y - before[0].y) * scale) < 1e-8);
        }
      });
    }
    environment.resize(45, 30);
    assert.equal(environment.obstacles.length, 0);
    environment.resize(1200, 800);
    checkCompact(environment, mobile, 65);
    environment.islands.forEach((island, index) => island.points.forEach((point, vertex) => {
      assert.ok(Math.abs(point.x / 1200 - original[index][vertex].x) < 1e-12);
      assert.ok(Math.abs(point.y / 800 - original[index][vertex].y) < 1e-12);
    }));
  }
});
