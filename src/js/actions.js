import * as api from './api.js';
import { playNext, enqueue, insertAt } from './player.js';
import {
  state,
  scan,
  addDirectory,
  removeDirectory,
  createPlaylist,
  importPlaylist,
  navigate,
  renamePlaylist,
  deletePlaylist,
  addToPlaylist,
  removeFromPlaylist,
} from './store.js';
import { askText, confirmDialog, modal, showMenu, toast } from './overlays.js';
import { esc, on } from './util.js';
import { icon } from './visual.js';
import { PALETTES, currentPalette, setPalette } from './theme.js';
import { t, p, LANGUAGES, currentLang, setLang } from './i18n.js';

const report = (error) => toast(String(error?.message ?? error), 'error');

export async function chooseDirectory() {
  let path;
  try {
    path = await api.pickDirectory();
  } catch (error) {
    report(error);
    return;
  }
  if (!path) return;
  try {
    await addDirectory(path);
    toast(`${t('act.libraryUpdated')} · ${p('count.song', state.tracks.length)}`, 'success');
  } catch (error) {
    report(error);
  }
}

export async function rescan() {
  try {
    await scan();
    toast(`${t('act.libraryUpdated')} · ${p('count.song', state.tracks.length)}`, 'success');
  } catch (error) {
    report(error);
  }
}

export async function importM3U() {
  let path;
  try {
    path = await api.pickPlaylistFile();
  } catch (error) {
    report(error);
    return;
  }
  if (!path) return;
  try {
    const result = await importPlaylist(path);
    const skipped = result.skipped ? ` · ${t('act.notFound', { count: result.skipped })}` : '';
    toast(
      t('act.imported', { name: result.name, count: p('count.song', result.imported), skipped }),
      result.imported ? 'success' : 'info',
    );
    navigate('playlist', result.name);
  } catch (error) {
    report(error);
  }
}

export async function promptNewPlaylist(paths = []) {
  const name = await askText({
    title: t('act.newPlaylistTitle'),
    label: t('act.name'),
    placeholder: t('act.newPlaylistPlaceholder'),
    confirmText: t('act.create'),
    extraAction: {
      label: t('act.importM3u'),
      icon: 'upload',
      onClick: () => importM3U(),
    },
  });
  if (name === null) return null;
  try {
    const playlist = await createPlaylist(name, paths);
    toast(
      paths.length
        ? t('act.playlistCreatedWith', { name: playlist.name, count: p('count.song', paths.length) })
        : t('act.playlistCreated', { name: playlist.name }),
      'success',
    );
    return playlist;
  } catch (error) {
    report(error);
    return null;
  }
}

export async function promptRename(name) {
  const next = await askText({
    title: t('act.renameTitle'),
    label: t('act.newName'),
    value: name,
    confirmText: t('act.save'),
  });
  if (next === null || next === name) return;
  try {
    await renamePlaylist(name, next);
    toast(t('act.playlistRenamed'), 'success');
  } catch (error) {
    report(error);
  }
}

export async function promptDelete(name) {
  const confirmed = await confirmDialog({
    title: t('act.deleteTitle'),
    message: t('act.deleteMessage', { name }),
    confirmText: t('act.delete'),
    danger: true,
  });
  if (!confirmed) return;
  try {
    await deletePlaylist(name);
    toast(t('act.playlistDeleted'), 'success');
  } catch (error) {
    report(error);
  }
}

export async function addTracksTo(name, paths) {
  try {
    const added = await addToPlaylist(name, paths);
    if (!added) toast(t('act.alreadyIn', { name }));
    else if (added === 1) toast(t('act.addedOne', { name }), 'success');
    else toast(t('act.addedMany', { name, count: p('count.song', added) }), 'success');
  } catch (error) {
    report(error);
  }
}

export async function removeTrackAt(name, index) {
  try {
    await removeFromPlaylist(name, index);
  } catch (error) {
    report(error);
  }
}

export function enqueueTracks(tracks) {
  const { added, started } = enqueue(tracks);
  if (started || !added) return;
  toast(added === 1 ? t('act.enqueuedOne') : t('act.enqueuedMany', { count: p('count.song', added) }), 'success');
}

export function insertTracks(tracks, index) {
  const { added, started } = insertAt(tracks, index);
  if (started || !added) return;
  toast(added === 1 ? t('act.enqueuedOne') : t('act.enqueuedMany', { count: p('count.song', added) }), 'success');
}

export function playNextTracks(tracks) {
  const { added, started } = playNext(tracks);
  if (started || !added) return;
  toast(added === 1 ? t('act.playNextOne') : t('act.playNextMany', { count: p('count.song', added) }), 'success');
}

export function showAddToPlaylist(x, y, paths, onDone = null) {
  const finish = async (action) => {
    try {
      await action();
    } finally {
      onDone?.();
    }
  };
  const items = [{ header: t('act.addToPlaylist') }];
  for (const playlist of state.playlists) {
    items.push({
      label: playlist.name,
      icon: 'list',
      onSelect: () => finish(() => addTracksTo(playlist.name, paths)),
    });
  }
  if (state.playlists.length) items.push({ separator: true });
  items.push({
    label: t('act.newPlaylistMenu'),
    icon: 'plus',
    onSelect: () => finish(() => promptNewPlaylist(paths)),
  });
  showMenu(x, y, items);
}

export function showPlaylistMenu(x, y, name) {
  showMenu(x, y, [
    { label: t('act.renameMenu'), icon: 'edit', onSelect: () => promptRename(name) },
    { label: t('act.deleteMenu'), icon: 'trash', danger: true, onSelect: () => promptDelete(name) },
  ]);
}

export function openSettings() {
  const body = document.createElement('div');
  const unsubscribe = [];
  const dialog = modal({
    title: t('settings.libraryTitle'),
    content: body,
    wide: true,
    onClose: () => unsubscribe.forEach((off) => off()),
  });

  const draw = () => {
    const directories = state.directories
      .map(
        (dir) => `
        <div class="dir-row">
          <span class="dir-ico">${icon('folder', 18)}</span>
          <span class="dir-path" title="${esc(dir)}">${esc(dir)}</span>
          <button class="icon-btn sm" data-remove="${esc(dir)}" title="${esc(t('settings.removeDir'))}">${icon('x', 16)}</button>
        </div>`,
      )
      .join('');
    const scanning = state.scan.active;
    const lang = document.documentElement.lang;
    const summary = scanning
      ? state.scan.total
        ? t('settings.scanning', { done: state.scan.done.toLocaleString(lang), total: state.scan.total.toLocaleString(lang) })
        : t('scan.searching')
      : `${p('count.song', state.tracks.length)} · ${p('count.album', state.albums.length)} · ${p('count.artist', state.artists.length)}`;
    body.innerHTML = `
      <p class="hint">${esc(t('settings.libraryHint'))}</p>
      <div class="dir-list">${directories || `<div class="empty-inline">${esc(t('settings.noDirs'))}</div>`}</div>
      <p class="scan-info centered">${esc(summary)}</p>
      <div class="modal-actions center">
        <div class="btn-row">
          <button class="btn primary" data-add ${scanning ? 'disabled' : ''}>${icon('plus', 16)}${esc(t('settings.addFolder'))}</button>
          <button class="btn" data-rescan ${scanning ? 'disabled' : ''}>${icon('refresh', 16)}${esc(t('settings.rescan'))}</button>
        </div>
      </div>
      <p class="hint small">${esc(t('settings.m3uHint'))}</p>
      <p class="hint small">${esc(t('settings.playlistsDir'))}<br><code>${esc(state.playlistsDir)}</code></p>`;
  };

  body.addEventListener('click', async (event) => {
    const remove = event.target.closest('[data-remove]');
    if (remove) {
      try {
        await removeDirectory(remove.dataset.remove);
      } catch (error) {
        report(error);
      }
      return;
    }
    if (event.target.closest('[data-add]')) chooseDirectory();
    if (event.target.closest('[data-rescan]')) rescan();
  });

  for (const name of ['directories', 'scan', 'library']) {
    unsubscribe.push(on(name, draw));
  }
  unsubscribe.push(
    on('language', () => {
      dialog.el.querySelector('.modal-head h2').textContent = t('settings.libraryTitle');
      dialog.el.setAttribute('aria-label', t('settings.libraryTitle'));
      draw();
    }),
  );
  draw();
  return dialog;
}

export function openPreferences() {
  const body = document.createElement('div');
  const unsubscribe = [];
  const dialog = modal({
    title: t('settings.title'),
    content: body,
    wide: true,
    onClose: () => unsubscribe.forEach((off) => off()),
  });

  let markPalettes = () => {};
  let markLanguages = () => {};

  const paletteCards = () => PALETTES.map(
    ({ id }) => `
      <button class="palette-card" role="radio" data-palette-id="${id}" aria-label="${esc(t(`palette.${id}`))}">
        <span class="pc-preview" data-palette="${id}" aria-hidden="true">
          <span class="pc-side"></span>
          <span class="pc-main">
            <span class="pc-bar"></span>
            <span class="pc-line"></span>
            <span class="pc-line short"></span>
          </span>
        </span>
        <span class="pc-name">${esc(t(`palette.${id}`))}<span class="pc-check">${icon('check', 11)}</span></span>
      </button>`,
  ).join('');

  const languageCards = LANGUAGES.map(
    ({ id, label }) => `
      <button class="palette-card" role="radio" data-lang-id="${id}" aria-label="${esc(label)}">
        <span class="pc-preview" aria-hidden="true">
          <span class="pc-side"></span>
          <span class="pc-main">
            <span class="pc-bar"></span>
            <span class="pc-line"></span>
            <span class="pc-line short"></span>
          </span>
        </span>
        <span class="pc-name">${esc(label)}<span class="pc-check">${icon('check', 11)}</span></span>
      </button>`,
  ).join('');

  const draw = () => {
    body.innerHTML = `
      <section class="settings-section">
        <div class="settings-head"><h3>${esc(t('settings.appearance'))}</h3></div>
        <p class="settings-title">${esc(t('settings.palette'))}</p>
        <p class="hint">${esc(t('settings.paletteHint'))}</p>
        <div class="palette-grid" role="radiogroup" aria-label="${esc(t('settings.palette'))}">${paletteCards()}</div>
      </section>
      <section class="settings-section">
        <div class="settings-head"><h3>${esc(t('settings.language'))}</h3></div>
        <p class="settings-title">${esc(t('settings.languageTitle'))}</p>
        <p class="hint">${esc(t('settings.languageHint'))}</p>
        <div class="palette-grid lang-grid" role="radiogroup" aria-label="${esc(t('settings.language'))}">${languageCards}</div>
      </section>`;

    const palettes = [...body.querySelectorAll('[data-palette-id]')];
    const languages = [...body.querySelectorAll('[data-lang-id]')];
    const mark = (buttons, active) => {
      for (const button of buttons) {
        const selected = button.dataset.paletteId === active || button.dataset.langId === active;
        button.classList.toggle('active', selected);
        button.setAttribute('aria-checked', String(selected));
        button.tabIndex = selected ? 0 : -1;
      }
    };
    markPalettes = () => mark(palettes, currentPalette());
    markLanguages = () => mark(languages, currentLang());
    markPalettes();
    markLanguages();
  };

  const choose = (button) => {
    if (button.dataset.paletteId) setPalette(button.dataset.paletteId);
    if (button.dataset.langId) setLang(button.dataset.langId);
  };

  body.addEventListener('click', (event) => {
    const button = event.target.closest('.palette-card');
    if (button) choose(button);
  });

  body.addEventListener('keydown', (event) => {
    const palettes = [...body.querySelectorAll('[data-palette-id]')];
    const languages = [...body.querySelectorAll('[data-lang-id]')];
    const group = palettes.includes(document.activeElement) ? palettes : languages;
    const at = group.indexOf(document.activeElement);
    if (at < 0) return;
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const target = group[(at + step + group.length) % group.length];
    target.focus();
    choose(target);
  });

  unsubscribe.push(on('palette', () => markPalettes()));
  unsubscribe.push(
    on('language', () => {
      dialog.el.querySelector('.modal-head h2').textContent = t('settings.title');
      dialog.el.setAttribute('aria-label', t('settings.title'));
      draw();
    }),
  );
  draw();
  return dialog;
}
