import { writeFileSync } from 'node:fs';
import { DEFAULT_SETTINGS, SETTING_GROUPS } from '../web/settings.js';
import { SETTINGS_CATEGORIES, SETTING_HINTS, SETTING_LABELS } from '../web/settings-layout.js';
import { PLAYBACK_SPEEDS } from '../web/playback.js';

const fields = SETTING_GROUPS.flatMap(group => group.fields).map(field => ({
  ...field, label: SETTING_LABELS[field.key] || field.label || field.key,
  help: SETTING_HINTS[field.key] || field.help || '',
}));
fields.push({ key: 'playbackSpeed', label: 'Playback speed', type: 'select',
  options: PLAYBACK_SPEEDS.map(value => ({ value, label: value + '×' })) });
writeFileSync(process.argv[2], JSON.stringify({
  defaults: { ...DEFAULT_SETTINGS, playbackSpeed: 1 }, fields, categories: SETTINGS_CATEGORIES,
}));
