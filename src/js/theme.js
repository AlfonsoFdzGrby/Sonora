import { emit, storage } from './util.js';

export const PALETTES = [
  { id: 'purple', label: 'Morada' },
  { id: 'blue', label: 'Azul' },
  { id: 'green', label: 'Verde' },
  { id: 'red', label: 'Roja' },
  { id: 'yellow', label: 'Amarillo' },
  { id: 'orange', label: 'Naranja' },
  { id: 'gray', label: 'Gris' },
  { id: 'neon', label: 'Neón' },
];

export const DEFAULT_PALETTE = 'purple';

const isPalette = (id) => PALETTES.some((palette) => palette.id === id);

export function currentTheme() {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

export function applyTheme(theme) {
  const value = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = value;
  emit('theme', value);
  return value;
}

export function initTheme() {
  const saved = storage.get('theme', null);
  const system = window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  return applyTheme(saved === 'light' || saved === 'dark' ? saved : system);
}

export function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  storage.set('theme', next);
  return applyTheme(next);
}

export function currentPalette() {
  const id = document.documentElement.dataset.palette;
  return isPalette(id) ? id : DEFAULT_PALETTE;
}

export function applyPalette(id) {
  const value = isPalette(id) ? id : DEFAULT_PALETTE;
  document.documentElement.dataset.palette = value;
  emit('palette', value);
  return value;
}

export function initPalette() {
  return applyPalette(storage.get('palette', DEFAULT_PALETTE));
}

export function setPalette(id) {
  const value = applyPalette(id);
  storage.set('palette', value);
  return value;
}
