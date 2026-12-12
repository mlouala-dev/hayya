import { SETTINGS_CATEGORIES, SETTING_HINTS, getSettingField } from './settings-layout.js';
import { appearanceSettingKey } from './theme.js';
import { PLAYBACK_SPEEDS } from './playback.js';

const paths = {
  overview: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
  population: '<circle cx="8" cy="9" r="4"/><circle cx="17" cy="15" r="4"/><path d="m11 12 3 1"/>',
  world: '<path d="m3 17 5-9 5 5 3-8 5 12H3Z"/>',
  motion: '<path d="M3 7h11c5 0 5-5 1-5M3 12h16c4 0 4 6 0 6M3 17h7c4 0 4 5 0 5"/>',
  life: '<path d="M12 20 4 12C-2 5 7 0 12 7c5-7 14-2 8 5l-8 8Z"/>',
  awareness: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  style: '<path d="M12 3a9 9 0 1 0 0 18h2a2 2 0 0 0 0-4h-1a2 2 0 0 1 0-4h3c7 0 4-10-4-10Z"/><path d="M7 8h.01M12 6h.01M5 13h.01"/>',
  designs: '<path d="m12 2 10 6-10 6L2 8l10-6Zm-10 11 10 6 10-6M2 18l10 6 10-6"/>',
  wallpaper: '<rect x="3" y="2" width="18" height="20" rx="3"/><path d="m4 17 5-5 4 4 3-3 4 4"/>',
};
export function settingsIcon(name) {
  const span = document.createElement('span'); span.className = 'settings-card-icon'; span.setAttribute('aria-hidden', 'true');
  span.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${paths[name] || paths.overview}</svg>`;
  return span;
}
const descriptions = { population: 'Count & factions', world: 'Terrain & lighting', motion: 'Speed & wandering', life: 'Births & encounters', awareness: 'Vision & memory', style: 'Theme, glow & colors', designs: 'Original, fish & fantasy', wallpaper: 'Playback & battery' };
const units = { baseSpeed: 'px/s', baseRadius: 'px', glowRadius: 'px', boundaryDistance: 'px', visionDistance: 'px', wanderStrength: 'rad', reproductionCooldown: 's', newbornMaturityPeriod: 's', restartDelay: 's', accelerationCooldown: 's', accelerationDuration: 's', corpseDuration: 's', memoryDuration: 's', memorySampleInterval: 's', birthAnimationDuration: 's', deathAnimationDuration: 's', birthEchoDuration: 's', accelerationMultiplier: '×', birthEchoSize: '×', renderScale: '×' };

/** One presentation for the launcher, browser and Android wallpaper settings. */
export function createSettingsUI({ getSettings, getSpeed, getWallpaperSpeed, wallpaperSettings, mobile,
  change, setColorMode, setSpeed, requestWallpaperSpeed, graphicalMods, blocked }) {
  const $ = id => document.getElementById(id), dialog = $('settings-dialog'), area = $('settings-fields');
  const categories = [...SETTINGS_CATEGORIES];
  if (wallpaperSettings) categories.splice(1, 0, { id: 'wallpaper', title: 'Wallpaper', icon: 'wallpaper', kind: 'wallpaper', essential: [], sections: [] });
  let current = wallpaperSettings ? 'wallpaper' : 'overview', advanced = false;
  try { advanced = localStorage.getItem('hayya.settings.advanced.v1') === '1'; } catch { /* Basic view remains usable. */ }
  $('settings-advanced').checked = advanced;
  const section = (title, target = area, extra = '') => {
    const element = document.createElement('section'); element.className = `settings-section ${extra}`;
    if (title) { const heading = document.createElement('h3'); heading.textContent = title; element.append(heading); }
    const controls = document.createElement('div'); controls.className = 'settings-controls'; element.append(controls); target.append(element); return controls;
  };
  function set(key, value) { change(key, value); if (['factionMode', 'factionCount'].includes(key)) render(); }
  function field(key, target, idOverride) {
    const descriptor = getSettingField(key); if (!descriptor) return;
    const settings = getSettings(), settingKey = appearanceSettingKey(key, settings);
    const row = document.createElement('div'); row.className = 'field'; row.dataset.settingKey = key;
    const label = document.createElement('label'); label.textContent = descriptor.label; label.htmlFor = idOverride || `setting-${key}`;
    const labelWrap = document.createElement('div'); labelWrap.className = 'field-label'; labelWrap.append(label);
    row.append(labelWrap);
    const controls = document.createElement('div'); controls.className = 'field-control'; row.append(controls);
    const value = settings[settingKey];
    const help = SETTING_HINTS[key] || descriptor.help;
    if (help) {
      const button = document.createElement('button'); button.className = 'field-info'; button.type = 'button'; button.textContent = '?';
      button.setAttribute('aria-label', `About ${descriptor.label}`); button.setAttribute('aria-expanded', 'false');
      const detail = document.createElement('small'); detail.className = 'field-help'; detail.textContent = help; detail.hidden = true;
      detail.id = `help-${key}`; button.setAttribute('aria-controls', detail.id);
      button.onclick = () => { detail.hidden = !detail.hidden; button.setAttribute('aria-expanded', String(!detail.hidden)); };
      labelWrap.append(button); row.append(detail);
    }
    if (descriptor.type === 'colors') {
      controls.classList.add('color-fields'); controls.id = label.htmlFor;
      const name = key === 'factionColors' ? 'Faction' : 'Level';
      value.forEach((hex, index) => {
        const item = document.createElement('label'); item.className = 'level-color'; item.textContent = String(index + 1);
        const input = document.createElement('input'); input.type = 'color'; input.value = hex; input.setAttribute('aria-label', `${name} ${index + 1} color`);
        input.id = `${label.htmlFor}-${index}`;
        input.oninput = () => { const colors = [...getSettings()[settingKey]]; colors[index] = input.value; set(settingKey, colors); };
        item.append(input); controls.append(item);
      });
      label.htmlFor += '-0'; target.append(row); return;
    }
    let input;
    if (descriptor.type === 'select') {
      input = document.createElement('select');
      for (const option of descriptor.options) { const item = document.createElement('option'); item.value = option.value; item.textContent = option.label; input.append(item); }
      input.value = value; input.onchange = () => key === 'colorMode' ? setColorMode(input.value) : set(key, input.value);
    } else if (descriptor.type === 'boolean') {
      input = document.createElement('input'); input.type = 'checkbox'; input.checked = value;
      input.onchange = () => set(key, input.checked);
      if (key === 'showBirthEchoes' && graphicalMods.active?.manifest.options.birthEcho === false) {
        input.disabled = true; const note = document.createElement('small'); note.textContent = 'Disabled by this design'; labelWrap.append(note);
      }
      if (key === 'showLifeAnimations' && graphicalMods.active?.manifest.options.explosion === false) {
        const note = document.createElement('small'); note.textContent = 'Birth animation only'; labelWrap.append(note);
      }
    } else if (descriptor.type === 'color') {
      input = document.createElement('input'); input.type = 'color'; input.value = value; input.oninput = () => set(settingKey, input.value);
    } else {
      const factor = descriptor.max <= 1 && descriptor.min >= 0 ? 100 : 1;
      input = document.createElement('input'); input.type = 'range';
      const number = document.createElement('input'); number.type = 'number';
      for (const element of [input, number]) {
        element.min = descriptor.min * factor; element.max = descriptor.max * factor;
        element.step = (descriptor.step ?? 0.01) * factor; element.value = Number((value * factor).toFixed(4)); element.dataset.valueScale = factor;
      }
      number.setAttribute('aria-label', `${descriptor.label} value`);
      input.oninput = () => { number.value = input.value; set(key, Number(input.value) / factor); };
      number.oninput = () => { if (number.value !== '' && Number.isFinite(Number(number.value))) { set(key, Number(number.value) / factor); input.value = getSettings()[settingKey] * factor; } };
      number.onchange = () => { number.value = Number((getSettings()[settingKey] * factor).toFixed(4)); input.value = number.value; };
      controls.append(input, number);
      const unit = factor === 100 ? '%' : key.startsWith('minimumWalkable') ? '%' : units[key];
      if (unit) { const suffix = document.createElement('span'); suffix.className = 'field-unit'; suffix.textContent = unit; controls.append(suffix); }
    }
    input.id = idOverride || `setting-${key}`; input.setAttribute('aria-label', descriptor.label);
    if (['colorMode', 'factionMode'].includes(key) && blocked()) input.disabled = true;
    if (!input.parentElement) controls.append(input);
    target.append(row);
  }
  function playback(target, wallpaper = wallpaperSettings) {
    const row = document.createElement('div'); row.className = 'field'; row.dataset.settingKey = 'playback';
    const label = document.createElement('label'); label.textContent = wallpaper ? 'Wallpaper speed' : 'Playback speed';
    label.htmlFor = wallpaper ? 'wallpaper-speed' : 'settings-speed';
    const control = document.createElement('div'); control.className = 'field-control';
    const input = document.createElement('select'); input.id = label.htmlFor;
    for (const speed of PLAYBACK_SPEEDS) { const option = document.createElement('option'); option.value = speed; option.textContent = `${speed}×`; input.append(option); }
    input.value = String(wallpaper ? getWallpaperSpeed() : getSpeed()); input.setAttribute('aria-label', label.textContent);
    input.onchange = () => wallpaper ? requestWallpaperSpeed(Number(input.value)) : setSpeed(Number(input.value));
    control.append(input); row.append(label, control); target.append(row);
  }
  function choose(id) {
    current = id; setSearchOpen(false, false); dialog.classList.remove('categories-open'); $('settings-category-picker').setAttribute('aria-expanded', 'false'); render();
  }
  function render() {
    const category = categories.find(item => item.id === current) || categories[0];
    $('settings-nav').replaceChildren();
    for (const item of categories) {
      const button = document.createElement('button'); button.type = 'button'; button.dataset.category = item.id;
      button.append(settingsIcon(item.icon), document.createTextNode(item.title));
      button.className = item.id === current ? 'active' : ''; button.setAttribute('aria-current', item.id === current ? 'page' : 'false');
      button.onclick = () => choose(item.id); $('settings-nav').append(button);
    }
    $('settings-category-picker').querySelector('span').textContent = category.title;
    const scroll = area.scrollTop; area.replaceChildren();
    const query = $('settings-search').value.trim().toLowerCase();
    const heading = document.createElement('h2'); heading.textContent = query ? 'Search results' : category.title; area.append(heading);
    if (query) {
      let count = 0;
      for (const item of categories) {
        const keys = [...item.essential, ...item.sections.flatMap(part => part.keys)].filter(key => {
          const descriptor = getSettingField(key); return `${descriptor.label} ${key} ${descriptor.help || ''}`.toLowerCase().includes(query);
        });
        if (keys.length) { const target = section(item.title); keys.forEach(key => field(key, target)); count += keys.length; }
      }
      if (!count) { const empty = document.createElement('p'); empty.className = 'settings-empty'; empty.textContent = 'No matching settings'; area.append(empty); }
    } else if (category.kind === 'overview') {
      const quick = section('Quick controls'); quick.classList.add('settings-overview-controls');
      ['colorMode', 'factionMode', 'maxCells', 'qualityMode'].forEach(key => field(key, quick)); playback(quick);
      const grid = document.createElement('div'); grid.className = 'settings-overview-grid';
      for (const item of categories.filter(item => item.kind !== 'overview')) {
        const card = document.createElement('button'); card.type = 'button'; card.className = 'settings-card'; card.dataset.category = item.id;
        const copy = document.createElement('span'); copy.className = 'settings-card-copy';
        const title = document.createElement('strong'); title.textContent = item.title;
        const summary = document.createElement('small'); summary.textContent = descriptions[item.id]; copy.append(title, summary);
        card.append(settingsIcon(item.icon), copy); card.onclick = () => choose(item.id); grid.append(card);
      }
      area.append(grid);
    } else if (category.kind === 'wallpaper') {
      const target = section(''); playback(target, true);
      field('factionMode', target, 'wallpaper-faction-mode'); field('colorMode', target, 'wallpaper-color-mode');
    } else if (category.kind === 'mods') {
      graphicalMods.render(area);
      area.querySelector('.mod-description')?.remove();
      for (const detail of area.querySelectorAll('.mod-facts, .mod-fixed')) detail.hidden = !advanced;
    }
    else {
      const essential = [...category.essential];
      if (category.id === 'world' && mobile) essential.reverse();
      const keys = essential.filter(key => key !== 'factionCount' || getSettings().factionMode);
      const target = section(''); keys.forEach(key => field(key, target));
      if (advanced) for (const part of category.sections) { const target = section(part.title, area, 'is-advanced'); part.keys.forEach(key => field(key, target)); }
      else if (category.sections.length) {
        const more = document.createElement('button'); more.className = 'settings-advanced-link'; more.textContent = 'More controls';
        more.onclick = () => { $('settings-advanced').checked = true; setAdvanced(true); }; area.append(more);
      }
    }
    area.scrollTop = render.previousCategory === current ? scroll : 0; render.previousCategory = current;
  }
  function setAdvanced(value) {
    advanced = !!value;
    try { localStorage.setItem('hayya.settings.advanced.v1', advanced ? '1' : '0'); } catch { /* Usable without persistence. */ }
    render();
  }
  function closeActions(focus = false) {
    $('settings-actions').hidden = true; $('settings-more').setAttribute('aria-expanded', 'false'); if (focus) $('settings-more').focus();
  }
  function setSearchOpen(open, focus = true, clear = true) {
    dialog.classList.toggle('search-open', open);
    $('settings-search-toggle').setAttribute('aria-expanded', String(open));
    if (open) {
      closeActions();
      dialog.classList.remove('categories-open'); $('settings-category-picker').setAttribute('aria-expanded', 'false');
      if (focus) $('settings-search').focus({ preventScroll: true });
    } else {
      if (clear) $('settings-search').value = '';
      if (focus) $('settings-search-toggle').focus({ preventScroll: true });
    }
  }
  $('settings-search-toggle').onclick = () => {
    setSearchOpen(!dialog.classList.contains('search-open')); render();
  };
  const compactSettings = matchMedia('(max-width: 760px), (max-width: 1100px) and (max-height: 600px)');
  compactSettings.addEventListener('change', () => {
    setSearchOpen(compactSettings.matches && !!$('settings-search').value.trim(), false, false);
  });
  $('settings-more').onclick = () => {
    const opening = $('settings-actions').hidden; $('settings-actions').hidden = !opening; $('settings-more').setAttribute('aria-expanded', String(opening));
    if (opening) $('settings-actions').querySelector('button:not([hidden]):not(:disabled)')?.focus();
  };
  $('settings-actions').addEventListener('click', event => { if (event.target.closest('button')) closeActions(true); });
  dialog.addEventListener('keydown', event => {
    if (!$('settings-actions').hidden) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeActions(true); }
      if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault(); const buttons = [...$('settings-actions').querySelectorAll('button')].filter(button => !button.hidden && !button.disabled);
        const index = buttons.indexOf(document.activeElement), direction = event.key === 'ArrowDown' ? 1 : -1;
        buttons[(index + direction + buttons.length) % buttons.length]?.focus();
      }
    } else if (event.key === 'Escape' && dialog.classList.contains('preview-expanded')) { event.preventDefault(); dialog.classList.remove('preview-expanded'); $('settings-preview-expand').setAttribute('aria-label', 'Expand preview'); $('settings-preview-expand').setAttribute('aria-expanded', 'false'); }
    else if (event.key === 'Escape' && dialog.classList.contains('categories-open')) { event.preventDefault(); dialog.classList.remove('categories-open'); $('settings-category-picker').setAttribute('aria-expanded', 'false'); }
    else if (event.key === 'Escape' && compactSettings.matches && dialog.classList.contains('search-open')) { event.preventDefault(); event.stopPropagation(); setSearchOpen(false); render(); }
  });
  document.addEventListener('pointerdown', event => {
    if (!event.target.closest('.settings-header-actions')) closeActions();
    if (!event.target.closest('#settings-nav, #settings-category-picker')) { dialog.classList.remove('categories-open'); $('settings-category-picker').setAttribute('aria-expanded', 'false'); }
  });
  $('settings-category-picker').onclick = () => { const open = dialog.classList.toggle('categories-open'); $('settings-category-picker').setAttribute('aria-expanded', String(open)); };
  $('settings-search').oninput = render;
  $('settings-advanced').onchange = () => setAdvanced($('settings-advanced').checked);
  $('settings-preview-expand').onclick = () => {
    const expanded = dialog.classList.toggle('preview-expanded'); $('settings-preview-expand').setAttribute('aria-expanded', String(expanded));
    $('settings-preview-expand').setAttribute('aria-label', expanded ? 'Collapse preview' : 'Expand preview');
  };
  return { render, choose, close() { closeActions(); setSearchOpen(false, false); dialog.classList.remove('categories-open', 'preview-expanded'); $('settings-preview-expand').setAttribute('aria-expanded', 'false'); $('settings-preview-expand').setAttribute('aria-label', 'Expand preview'); }, get advanced() { return advanced; }, get category() { return current; } };
}
