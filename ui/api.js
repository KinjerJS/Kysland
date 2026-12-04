'use strict';
// Bridge between the page and the Rust engine (Tauri commands and events).
// Same API as the old Electron preload, so bar.js and island.js barely had to change.
(() => {
  const { invoke, convertFileSrc } = window.__TAURI__.core;
  const { listen } = window.__TAURI__.event;
  const label = window.__TAURI__.webviewWindow.getCurrentWebviewWindow().label;

  window.kysland = {
    label,
    init: () => invoke('init'),
    run: (cmd) => invoke('run_command', { cmd }),
    notifications: () => invoke('notifications'),
    action: (name, arg, extra) => invoke('action', { name, arg: arg ?? null, extra: extra ?? null }),
    // Moving or resizing the island: the window covers the screen meanwhile; then where it was left,
    // and, when they changed, its size (%) and its length at rest (px, 0: as long as what it shows).
    moveIsland: (on) => invoke('island_move', { on }),
    placeIsland: (edge, along, size, width) => invoke('island_place', { edge, along, size: size ?? null, width: width ?? null }),
    // The keyboard, for typing in the island (Kys's input, the Spotlight): taken, or given back to
    // the window that had it (back: false when what the island opened takes it, an app, a page).
    typing: (on, back) => invoke('island_typing', { on, back: back ?? null }),
    // The Spotlight (Win+Space): the Start menu's apps { name, id }, their icons by id, opening one.
    spotlight: {
      apps: () => invoke('spotlight_apps'),
      icons: (ids, px) => invoke('spotlight_icons', { ids, px }),
      open: (id) => invoke('spotlight_open', { id }),
    },
    // Kys, the eyes as a pet (kys.rs).
    kys: {
      state: () => invoke('kys_state'),
      earn: (source) => invoke('kys_earn', { source }),
      buy: (item) => invoke('kys_buy', { item }),
      feed: (item) => invoke('kys_feed', { item }),
      wear: (item) => invoke('kys_wear', { item }),
      play: () => invoke('kys_play'),
      // Its brain (brain.rs): an answer { say, mood, action, brain, ms }, the smart brain's model.
      talk: (text) => invoke('kys_talk', { text }),
      brain: () => invoke('kys_brain'),
      model: (action, model) => invoke('kys_brain_model', { action, model }),
      warm: () => invoke('kys_warm'),
      free: (on) => invoke('kys_free', { on }), // pulled out of the island (option "kys-grab")
    },
    setHitRects: (rects, notch, dodgeable, grab, watch, lens) => invoke('set_hit_rects', {
      rects, notch: notch ?? null, dodgeable: !!dodgeable, grab: !!grab, watch: !!watch, lens: lens ?? null,
    }),
    fileUrl: (file) => convertFileSrc(file),
    // Events meant for a single window carry its label ("pointer-left").
    on: (channel, cb) => listen(channel, (e) => {
      const p = e.payload;
      if (p && typeof p === 'object' && p.label && p.label !== label) return;
      if (channel === 'data') cb(p.topic, p.data);
      else cb(p);
    }),
  };
})();
