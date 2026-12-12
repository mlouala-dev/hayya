import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateEnvironment } from '../web/environment.js';

export const seeded = seed => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

function area(points) {
  let result = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) result += points[j].x * points[i].y - points[i].x * points[j].y;
  return Math.abs(result) / 2;
}

function convexHull(points) {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const lower = [], upper = [];
  for (const point of sorted) {
    while (lower.length > 1 && cross(lower.at(-2), lower.at(-1), point) <= 0) lower.pop();
    lower.push(point);
  }
  for (let i = sorted.length - 1; i >= 0; i--) {
    const point = sorted[i];
    while (upper.length > 1 && cross(upper.at(-2), upper.at(-1), point) <= 0) upper.pop();
    upper.push(point);
  }
  lower.pop(); upper.pop();
  return lower.concat(upper);
}

/** Independent geometry measurements, also used by the variety regressions. */
export function measureTerrain(environment) {
  const islands = environment.islands.map(island => {
    const points = island.points;
    let perimeter = 0, concaveVertices = 0, longestAxisSpan = 0;
    const minX = Math.min(...points.map(point => point.x)), maxX = Math.max(...points.map(point => point.x));
    const minY = Math.min(...points.map(point => point.y)), maxY = Math.max(...points.map(point => point.y));
    const width = maxX - minX, height = maxY - minY;
    for (let i = 0; i < points.length; i++) {
      const previous = points[(i + points.length - 1) % points.length], point = points[i], next = points[(i + 1) % points.length];
      perimeter += Math.hypot(next.x - point.x, next.y - point.y);
      if (cross(previous, point, next) < -1e-7) concaveVertices++;
      const dx = Math.abs(next.x - point.x), dy = Math.abs(next.y - point.y);
      if (dy <= height * 1e-7) longestAxisSpan = Math.max(longestAxisSpan, dx / width);
      if (dx <= width * 1e-7) longestAxisSpan = Math.max(longestAxisSpan, dy / height);
    }
    const islandArea = area(points), hullArea = area(convexHull(points));
    return {
      area: islandArea,
      areaPercent: islandArea / (environment.width * environment.height) * 100,
      footprintPercent: width * height / (environment.width * environment.height) * 100,
      spanWidthPercent: width / environment.width * 100,
      spanHeightPercent: height / environment.height * 100,
      longSpanShortSidePercent: Math.max(width, height) / Math.min(environment.width, environment.height) * 100,
      containsViewportCenter: minX <= environment.width / 2 && maxX >= environment.width / 2 && minY <= environment.height / 2 && maxY >= environment.height / 2,
      vertices: points.length,
      concaveVertices,
      circularity: 4 * Math.PI * islandArea / (perimeter * perimeter),
      convexity: islandArea / hullArea,
      longestAxisSpan,
    };
  }).sort((a, b) => b.area - a.area);
  return {
    count: islands.length,
    freePercent: environment.walkableFraction * 100,
    occupiedPercent: islands.reduce((sum, island) => sum + island.area, 0) / (environment.width * environment.height) * 100,
    largestFootprintPercent: Math.max(0, ...islands.map(island => island.footprintPercent)),
    largestSpanWidthPercent: Math.max(0, ...islands.map(island => island.spanWidthPercent)),
    largestSpanHeightPercent: Math.max(0, ...islands.map(island => island.spanHeightPercent)),
    areaRatio: islands.length > 1 ? islands[0].area / islands.at(-1).area : 1,
    islands,
  };
}

export async function previewTerrain(output = 'artifacts/compact-terrain-preview.svg') {
  const seeds = [7919, 47514, 39595, 63352, 102947, 126704];
  const samples = [];
  for (const seed of seeds) for (const mobile of [false, true]) {
    const width = mobile ? 420 : 1200, height = mobile ? 840 : 800, minimum = mobile ? 80 : 65;
    const environment = generateEnvironment(width, height, minimum, seeded(seed), { mobile });
    samples.push({ seed, mobile, width, height, minimum, environment, ...measureTerrain(environment) });
  }
  const panelWidth = 480, panelHeight = 400, gap = 20, columns = 3, rows = Math.ceil(samples.length / columns);
  const width = columns * (panelWidth + gap) + gap, height = rows * (panelHeight + gap) + 85;
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="100%" height="100%" fill="#0c0710"/>`,
    `<style>text{font-family:Segoe UI,Arial,sans-serif;fill:#e0c8e6} .meta{font-size:13px;fill:#a995b2} .title{font-size:16px;font-weight:600}</style>`,
    `<text x="20" y="31" font-size="23">Hayya · compact, spaced procedural islands</text>`,
    `<text x="20" y="54" class="meta">Desktop minimum free 65% / mobile 80% · filled area and bounding footprint measured against the whole viewport</text>`,
  ];
  samples.forEach((sample, index) => {
    const x = gap + index % columns * (panelWidth + gap), y = 75 + Math.floor(index / columns) * (panelHeight + gap);
    const mapWidth = panelWidth - 24, mapHeight = panelHeight - 101, scale = Math.min(mapWidth / sample.width, mapHeight / sample.height);
    const mx = x + (panelWidth - sample.width * scale) / 2, my = y + 89;
    parts.push(`<rect x="${x}" y="${y}" width="${panelWidth}" height="${panelHeight}" rx="9" fill="#1c1222"/>`);
    parts.push(`<text x="${x + 13}" y="${y + 24}" class="title">${sample.mobile ? 'Mobile' : 'Desktop'} · seed ${sample.seed}</text>`);
    parts.push(`<text x="${x + 13}" y="${y + 45}" class="meta">${sample.count} islands · occupied ${sample.occupiedPercent.toFixed(1)}% / ${sample.mobile ? 10 : 20}% · sizes ${sample.areaRatio.toFixed(1)}×</text>`);
    parts.push(`<text x="${x + 13}" y="${y + 62}" class="meta">Biggest box ${sample.largestFootprintPercent.toFixed(1)}% · max spans ${sample.largestSpanWidthPercent.toFixed(1)}% W / ${sample.largestSpanHeightPercent.toFixed(1)}% H</text>`);
    parts.push(`<text x="${x + 13}" y="${y + 79}" class="meta">Largest filled ${sample.islands[0]?.areaPercent.toFixed(1) ?? '0'}% · coast convexity ${sample.islands[0]?.convexity.toFixed(2) ?? '—'}</text>`);
    parts.push(`<g transform="translate(${mx} ${my}) scale(${scale})">`);
    parts.push(`<rect width="${sample.width}" height="${sample.height}" fill="#150c19"/>`);
    for (const obstacle of sample.environment.obstacles) {
      parts.push(`<polygon points="${obstacle.points.map(point => `${point.x.toFixed(3)},${point.y.toFixed(3)}`).join(' ')}" fill="${obstacle.kind === 'island' ? '#634666' : '#3a2b41'}" stroke="${obstacle.kind === 'island' ? '#bc91c1' : 'none'}" stroke-opacity=".4" stroke-width="${0.7 / scale}"/>`);
    }
    parts.push('</g>');
  });
  parts.push('</svg>');
  const path = resolve(output);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, parts.join('\n'));
  const metrics = samples.map(({ environment, ...sample }) => sample);
  await writeFile(path.replace(/\.svg$/i, '') + '.json', JSON.stringify(metrics, null, 2) + '\n');
  return { path, samples: metrics };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await previewTerrain(process.argv[2]);
  console.log(result.path);
  console.table(result.samples.map(({ seed, mobile, count, freePercent, occupiedPercent, areaRatio, largestFootprintPercent, largestSpanWidthPercent, largestSpanHeightPercent }) => ({
    seed, device: mobile ? 'mobile' : 'desktop', count,
    free: freePercent.toFixed(1), filled: occupiedPercent.toFixed(2), ratio: areaRatio.toFixed(2),
    box: largestFootprintPercent.toFixed(2), spanW: largestSpanWidthPercent.toFixed(1), spanH: largestSpanHeightPercent.toFixed(1),
  })));
}
