'use strict';
// Settings window: the right-click menu's options with more room. Each change is written to
// config.jsonc by the engine; the reload that follows sends the new state back.
(() => {
  const { invoke } = window.__TAURI__.core;
  const { listen } = window.__TAURI__.event;
  const { t } = window.i18n;
  const $ = (s) => document.querySelector(s);
  // No browser menu (back, reload, print, inspect...) outside text fields, and no printing.
  document.addEventListener('contextmenu', (e) => { if (!e.target.closest('input, textarea')) e.preventDefault(); });
  document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') e.preventDefault(); });
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  // Island options and their defaults (same as island.js / the engine).
  const ISLAND = {
    'expand-on-hover': true, 'side-shape': 'bubble', size: 100, width: null, outline: 'auto', theme: 'classic', glass: 'frosted', dodge: true, 'dodge-speed': 450, 'dodge-eyes': true,
    'dodge-roam': true, 'dodge-roam-delay': 20, 'auto-hide': false, 'auto-hide-distance': 300, peek: true,
    'close-bounce': true, 'visible-in-captures': false, 'glass-light': true, notifications: true, 'hide-windows-osd': true, claude: false, 'kys-brain': 'simple', 'kys-grab': false, 'kys-skin': 'auto',
    spotlight: true, 'spotlight-pinch': true,
  };
  // Top-level options, as named in the state sent by the engine.
  const TOP = { language: 'language', monitors: 'monitors', 'hide-on-fullscreen': 'hideOnFullscreen', autostart: 'autostart' };

  let S = null;
  let K = null; // Kys, the eyes as a pet (kys.rs)
  // Tab: "#kys" when opened from the Kys menu entry, otherwise the one used last.
  let tab = location.hash === '#kys' ? 'kys' : (() => {
    try { return localStorage.getItem('tab') || 'settings'; } catch { return 'settings'; }
  })();

  // Kys of glass: the buddy bends the page behind it, as the island bends the screen (glass-kit.js,
  // Lens), with the island's kind of glass (one filter per kind, made the first time).
  const lenses = {};
  function lensBuddy(on, kind) {
    for (const l of Object.values(lenses)) l.detach(buddy.el);
    if (on) (lenses[kind] ||= new GlassKit.Lens(`kys-lens-buddy-${kind}`, kind)).attach(buddy.el);
  }

  async function load() {
    [S, K] = await Promise.all([invoke('settings_state'), invoke('kys_state')]);
    buddy.setKys(K);
    buddy.setAway(S.kysFree === true);
    S.island = { ...ISLAND, ...S.island };
    S.language = S.language ?? 'auto';
    S.monitors = S.monitors ?? 'primary';
    i18n.setLang(S.lang);
    render();
  }

  const val = (key) => (key in ISLAND ? S.island[key] : S[TOP[key]]);

  function set(key, value) {
    // Shown right away; the engine confirms with the reloaded state.
    if (key in ISLAND) S.island[key] = value; else S[TOP[key]] = value;
    render();
    invoke('set_setting', { key, value }).catch((e) => toast(t('set.error', { error: e })));
  }

  let toastT = 0;
  function toast(text) {
    const el = $('.toast');
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toastT);
    toastT = setTimeout(() => el.classList.remove('show'), 4000);
  }

  // --- Building blocks ---------------------------------------------------------------------------
  const section = (title, rows) => `<section><h2>${esc(title)}</h2><div class="card">${rows.join('')}</div></section>`;

  function row(title, desc, control, { disabled = false, block = false, sub = false } = {}) {
    const cls = ['row', disabled && 'disabled', block && 'block', sub && 'sub'].filter(Boolean).join(' ');
    return `<div class="${cls}"><div class="text"><div class="title">${esc(title)}</div>`
      + `${desc ? `<div class="desc">${esc(desc)}</div>` : ''}</div><div class="control">${control}</div></div>`;
  }

  const toggle = (key) => `<button class="switch" role="switch" aria-checked="${val(key) === true}" data-toggle="${key}"><span></span></button>`;

  const seg = (key, options) => `<div class="seg">${options.map(([v, label]) => {
    const on = JSON.stringify(val(key)) === JSON.stringify(v);
    return `<button class="${on ? 'on' : ''}" data-key="${key}" data-value="${esc(JSON.stringify(v))}">${esc(label)}</button>`;
  }).join('')}</div>`;

  // Screens: the main one, all of them, or picked ones (click a screen to add or remove it).
  function screens() {
    const m = S.monitors;
    const mode = m === 'all' ? 'all' : Array.isArray(m) && m.length ? 'pick' : 'primary';
    const modes = [['primary', t('set.screens_primary')], ['all', t('set.screens_all')], ['pick', t('set.screens_pick')]];
    const cards = S.screens.map((s) => {
      const on = shownOn(s);
      return `<button class="screen${on ? ' on' : ''}" data-screen="${s.index}">`
        + `<div class="monitor" style="aspect-ratio: ${s.width} / ${s.height}">${s.index + 1}</div>`
        + `<div class="screen-name">${esc(s.name)}</div>`
        + `<div class="screen-meta">${s.width}×${s.height}${s.primary ? ` · <span class="badge">${esc(t('set.screen_main'))}</span>` : ''}</div>`
        + '</button>';
    }).join('');
    return `<div class="seg">${modes.map(([v, label]) => `<button class="${mode === v ? 'on' : ''}" data-screens="${v}">${esc(label)}</button>`).join('')}</div>`
      + `<div class="screens">${cards}</div>`;
  }

  function shownOn(s) {
    const m = S.monitors;
    if (m === 'all') return true;
    if (Array.isArray(m) && m.length) return m.includes(s.index);
    return s.primary;
  }

  const action = (name, icon, label) => `<button data-action="${name}"><i class="icon icon-${icon}"></i><span>${esc(label)}</span></button>`;

  // --- Page ----------------------------------------------------------------------------------------
  function render() {
    const I = S.island;
    // Kys's skin (option "kys-skin"): the buddy's body too (settings.css), of the island's kind of
    // glass (kys-glass.css).
    const kysGlass = I['kys-skin'] === 'glass' || (I['kys-skin'] !== 'classic' && I.theme === 'glass');
    document.body.classList.toggle('kys-skin-glass', kysGlass);
    document.body.dataset.kysGlass = I.glass || 'frosted';
    lensBuddy(kysGlass, I.glass || 'frosted');
    const dodgeOff = !I.dodge;
    const eyesOff = dodgeOff || !I['dodge-eyes'];
    const roamOff = eyesOff || !I['dodge-roam'];
    document.title = t('set.window_title');
    $('.version').textContent = t('set.version', { version: S.version });
    // What's being typed to Kys survives the redraws (its state changes while you talk).
    const input = $('.talk input');
    const draft = input && { value: input.value, focused: document.activeElement === input, at: input.selectionStart };
    $('#sections').innerHTML = tabsBar() + (tab === 'kys' && K ? kysTab() : [
      section(t('set.general'), [
        row(t('set.language'), '', seg('language', [['auto', t('set.lang_auto')], ['en', 'English'], ['fr', 'Français']])),
        row(t('set.autostart'), t('set.autostart_desc'), toggle('autostart')),
        row(t('set.screens'), t('set.screens_desc'), screens(), { block: true }),
      ]),
      section(t('set.island'), [
        row(t('set.position'), t('set.position_desc', { size: I.size }),
          `<div class="actions">${action('adjust-island', 'move', t('set.adjust'))}${action('center-island', 'align-center-horizontal', t('set.center'))}`
          + `${I.size !== 100 || I.width != null ? action('reset-size', 'rotate-ccw', t('set.size_reset')) : ''}</div>`, { block: true }),
        row(t('set.side_shape'), t('set.side_shape_desc'), seg('side-shape', [['bubble', t('set.side_bubble')], ['vertical', t('set.side_vertical')]]), { sub: true }),
        row(t('set.expand'), t('set.expand_desc'), toggle('expand-on-hover')),
        row(t('set.close_bounce'), t('set.close_bounce_desc'), toggle('close-bounce')),
        row(t('set.autohide'), t('set.autohide_desc'), toggle('auto-hide')),
        row(t('set.autohide_distance'), '', seg('auto-hide-distance', [[200, '200 px'], [300, '300 px'], [500, '500 px']]), { disabled: !I['auto-hide'], sub: true }),
        row(t('set.fullscreen'), t('set.fullscreen_desc'), toggle('hide-on-fullscreen')),
        row(t('set.peek'), t('set.peek_desc'), toggle('peek')),
        row(t('set.theme'), t('set.theme_desc'), seg('theme', [['classic', t('set.theme_classic')], ['glass', 'Liquid Glass']])),
        row(t('set.glass'), t('set.glass_desc'), seg('glass', [['frosted', t('set.glass_frosted')], ['balanced', t('set.glass_balanced')], ['crystal', t('set.glass_crystal')]]),
          { disabled: !kysGlass && I.theme !== 'glass', sub: true }), // Kys in glass: its kind too
        row(t('set.glass_light'), t('set.glass_light_desc'), toggle('glass-light'), { disabled: I.theme !== 'glass', sub: true }),
        row(t('set.in_captures'), t('set.in_captures_desc'), toggle('visible-in-captures'), { disabled: I.theme !== 'glass', sub: true }),
        // The glass always has its rim: no outline to choose.
        row(t('set.outline'), t('set.outline_desc'), seg('outline', [['auto', t('set.outline_auto')], [true, t('set.outline_on')], [false, t('set.outline_off')]]), { disabled: I.theme === 'glass' }),
      ]),
      section(t('set.dodge_section'), [
        row(t('set.dodge'), t('set.dodge_desc'), toggle('dodge')),
        row(t('set.dodge_speed'), '', seg('dodge-speed', [[300, t('set.speed_low')], [450, t('set.speed_medium')], [650, t('set.speed_high')]]), { disabled: dodgeOff, sub: true }),
        row(t('set.eyes'), t('set.eyes_desc'), toggle('dodge-eyes'), { disabled: dodgeOff, sub: true }),
        row(t('set.roam'), t('set.roam_desc'), toggle('dodge-roam'), { disabled: eyesOff, sub: true }),
        row(t('set.roam_delay'), '', seg('dodge-roam-delay', [[10, '10 s'], [20, '20 s'], [40, '40 s']]), { disabled: roamOff, sub: true }),
        row(t('set.kys_grab'), t('set.kys_grab_desc'), toggle('kys-grab'), { disabled: eyesOff, sub: true }),
      ]),
      section(t('set.features'), [
        row(t('set.spotlight'), t('set.spotlight_desc'), toggle('spotlight')),
        row(t('set.pinch'), t('set.pinch_desc'), toggle('spotlight-pinch'), { disabled: !I.spotlight, sub: true }),
        row(t('set.notifications'), t('set.notifications_desc'), toggle('notifications')),
        row(t('set.osd'), t('set.osd_desc'), toggle('hide-windows-osd')),
        row(t('set.claude'), S.claudeInstalled ? t('set.claude_desc') : t('set.claude_missing'), toggle('claude'), { disabled: !S.claudeInstalled }),
      ]),
      section(t('set.advanced'), [
        `<div class="actions">${[
          action('edit-config', 'file-cog', t('set.edit_config')),
          action('edit-style', 'palette', t('set.edit_style')),
          action('open-config', 'folder-open', t('set.open_folder')),
          action('devtools', 'code', t('set.devtools')),
          action('reload', 'refresh-cw', t('set.reload')),
        ].join('')}</div>`,
      ]),
    ].join(''));
    const talk = $('.talk input');
    if (talk && draft) {
      talk.value = draft.value;
      if (draft.focused) { talk.focus(); talk.setSelectionRange(draft.at, draft.at); }
    }
    const log = $('.chat-log');
    if (log) log.scrollTop = log.scrollHeight;
  }

  // --- Kys tab: the eyes as a pet (kys.rs) ----------------------------------------------------------
  // Its belly and joy, the credits, what it owns (food to give, the ball, things to wear), the shop,
  // and how to earn credits with today's progress. Every change goes through the engine, which
  // tells every window (the island shows Kys eating or playing).
  const KYS_ICON = { cookie: '🍪', apple: '🍎', candy: '🍬', cake: '🍰', ball: '⚽', bow: '🎀', cap: '🧢', glasses: '👓', crown: '👑' };

  const tabsBar = () => `<div class="tabs seg">${[['kys', 'Kys'], ['settings', t('set.tab_settings')]]
    .map(([id, label]) => `<button class="${tab === id ? 'on' : ''}" data-tab="${id}">${esc(label)}</button>`).join('')}</div>`;

  function kysEffect(i) {
    if (i.kind === 'toy') return t('kys.effect_toy');
    if (i.kind === 'wear') return t('kys.effect_wear');
    return [i.food && t('kys.effect_food', { n: i.food }), i.joy && t('kys.effect_joy', { n: i.joy })].filter(Boolean).join(' · ');
  }

  /** An item it has, to drag onto it (see startDrag). */
  function itemTile(i, k) {
    const worn = k.wearing === i.id, tired = i.kind === 'toy' && !k.canPlay;
    const state = worn ? t('kys.worn') : tired ? t('kys.resting') : i.kind === 'food' ? `×${k.inventory[i.id]}` : '';
    const tip = worn ? t('kys.take_off_tip') : tired ? t('kys.tired') : t('kys.drag_tip');
    return `<div class="inv-item${worn ? ' worn' : ''}${tired ? ' tired' : ''}" data-kys-item="${i.id}" title="${esc(tip)}">`
      + `<div class="inv-icon">${KYS_ICON[i.id]}</div><div class="inv-name">${esc(t(`kys.item.${i.id}`))}</div>`
      + `<div class="inv-state">${esc(state)}</div></div>`;
  }

  const earnRow = (label, credits, today) => `<div class="row"><div class="text"><div class="title">${esc(label)}</div></div>`
    + `<div class="control earn"><span class="plus">${esc(credits)} ✦</span><span class="today">${esc(today)}</span></div></div>`;

  function kysTab() {
    const k = K;
    const hungry = k.food < 30, sad = k.food < 10 || k.joy < 15;
    const status = sad ? 'kys.status_sad' : hungry ? 'kys.status_hungry' : k.food > 60 && k.joy > 70 ? 'kys.status_great' : 'kys.status_ok';
    const bar = (label, value, cls) => `<div class="kys-bar"><span>${esc(label)}</span>`
      + `<div class="track"><div class="fill ${cls}" style="width:${value}%"></div></div><b>${value}</b></div>`;
    const top = `<div class="kys-top">
        <div class="kys-credits"><span class="coin">✦</span><b>${k.credits}</b><span>${esc(t('kys.credits'))}</span></div>
        ${k.streak > 1 ? `<div class="kys-streak">🔥 ${esc(t('kys.streak', { n: k.streak }))}</div>` : ''}
      </div>
      <div class="kys-bars">${bar(t('kys.food'), k.food, 'food')}${bar(t('kys.joy'), k.joy, 'joy')}</div>
      <div class="kys-status${sad || hungry ? ' warn' : ''}">${esc(t(status))}</div>`;
    const items = [
      ...k.items.filter((i) => i.kind === 'food' && (k.inventory[i.id] || 0) > 0),
      ...k.items.filter((i) => i.kind !== 'food' && k.owned.includes(i.id)),
    ];
    const inventory = items.length
      ? [`<div class="row inv-hint"><div class="desc">${esc(t('kys.drag_hint'))}</div></div>`, `<div class="inv">${items.map((i) => itemTile(i, k)).join('')}</div>`]
      : [`<div class="row"><div class="desc">${esc(t('kys.inventory_empty'))}</div></div>`];
    const shop = k.items.map((i) => {
      const have = i.kind !== 'food' && k.owned.includes(i.id);
      return `<div class="shop-item${have ? ' have' : ''}"><div class="shop-icon">${KYS_ICON[i.id]}</div>`
        + `<div class="shop-name">${esc(t(`kys.item.${i.id}`))}</div><div class="shop-effect">${esc(kysEffect(i))}</div>`
        + `<button class="btn" data-kys-buy="${i.id}" ${have || k.credits < i.price ? 'disabled' : ''}>${have ? esc(t('kys.owned')) : `✦ ${i.price}`}</button></div>`;
    }).join('');
    const earn = [
      ...k.sources.map((s) => earnRow(t(`kys.source.${s.id}`), `+${s.credits}`, `${s.today}/${s.cap}`)),
      earnRow(t('kys.source.daily'), '+10', ''),
    ];
    return [
      section('Kys', [`<div class="kys-card">${top}</div>`,
        row(t('kys.skin'), t('kys.skin_desc'), seg('kys-skin', [['auto', t('kys.skin_auto')], ['classic', t('kys.skin_classic')], ['glass', 'Liquid Glass']]))]),
      section(t('kys.talk'), [chatBox(), ...brainRows()]),
      section(t('kys.inventory'), inventory),
      section(t('kys.shop'), [`<div class="shop">${shop}</div>`]),
      section(t('kys.earn'), earn),
    ].join('');
  }

  // --- Talking to Kys (brain.rs): what was said since the window opened, the brain, its model -------
  const chat = [];
  let thinking = false;

  function chatBox() {
    const lines = chat.map((c) => `<div class="bubble ${c.who}">${esc(c.text)}</div>`).join('')
      || `<div class="chat-hint">${esc(t('kys.talk_hint'))}</div>`;
    return `<div class="chat"><div class="chat-log">${lines}${thinking ? '<div class="bubble kys thinking"><i></i><i></i><i></i></div>' : ''}</div>`
      + `<form class="talk"><input type="text" maxlength="200" spellcheck="false" autocomplete="off" placeholder="${esc(t('kys.talk_placeholder'))}">`
      + `<button class="send" type="submit" title="${esc(t('kys.send'))}"><i class="icon icon-send-horizontal"></i></button></form></div>`;
  }

  const size = (bytes) => (bytes >= 1e9 ? t('kys.size_gb', { n: (bytes / 1e9).toLocaleString(i18n.lang, { maximumFractionDigits: 1 }) })
    : t('kys.size_mb', { n: Math.round(bytes / 1e6).toLocaleString(i18n.lang) }));

  // About how long each model takes to answer, in seconds (brain.rs).
  const SECONDS = { light: 1, smart: 3 };

  function brainRows() {
    const b = S.brain || { models: [] };
    const brain = S.island['kys-brain'];
    const rows = [row(t('kys.brain'), t('kys.brain_desc'), seg('kys-brain', [
      ['simple', t('kys.brain_simple')], ['light', t('kys.brain_light')], ['smart', t('kys.brain_smart')],
    ]))];
    // The chosen model, then the other ones downloaded (to free their space).
    const shown = b.models.filter((m) => m.id === brain || m.ready || b.downloading?.model === m.id)
      .sort((x, y) => (y.id === brain) - (x.id === brain));
    return rows.concat(shown.map((m) => modelRow(m, b, m.id === brain)));
  }

  function modelRow(m, b, chosen) {
    const dl = b.downloading?.model === m.id ? b.downloading : null;
    let desc, control = '';
    if (dl) {
      desc = `<span class="dl-text">${esc(t('kys.model_progress', { done: size(dl.done), total: size(dl.total) }))}</span>`
        + `<div class="dl"><div class="dl-fill" style="width:${((dl.done / dl.total) * 100).toFixed(1)}%"></div></div>`;
    } else if (m.ready) {
      desc = esc(t(chosen ? 'kys.model_ready' : 'kys.model_other', { size: size(m.size) }));
      control = `<button class="btn" data-model="delete" data-model-id="${m.id}">${esc(t('kys.delete'))}</button>`;
    } else {
      desc = `${esc(t('kys.model_missing', { size: size(m.size), s: SECONDS[m.id] }))}<br><span class="warn">${esc(t('kys.model_needed'))}</span>`;
      control = `<button class="btn on" data-model="download" data-model-id="${m.id}" ${b.downloading ? 'disabled' : ''}>`
        + `<i class="icon icon-download"></i> ${esc(t('kys.download'))}</button>`;
    }
    return `<div class="row sub model"><div class="text"><div class="title">${esc(t(`kys.model_${m.id}`))}</div>`
      + `<div class="desc">${desc}</div></div><div class="control">${control}</div></div>`;
  }

  async function talk(text) {
    chat.push({ who: 'you', text });
    thinking = true;
    render();
    buddy.setMood('curious');
    let reply = null;
    try { reply = await invoke('kys_talk', { text }); } catch (e) { toast(String(e)); }
    thinking = false;
    if (reply?.say) chat.push({ who: 'kys', text: reply.say }); // its mood comes with the "kys-mood" event
    else buddy.setMood('neutral');
    while (chat.length > 12) chat.shift();
    render();
  }

  /** The model's download goes on in the engine: only the bar moves, the rest stays put. */
  function onBrain(b) {
    const was = S?.brain;
    if (!S) return;
    S.brain = b;
    if (tab !== 'kys') return;
    const fill = $('.dl-fill');
    if (was?.downloading && b.downloading?.model === was.downloading.model && fill) {
      fill.style.width = `${((b.downloading.done / b.downloading.total) * 100).toFixed(1)}%`;
      $('.dl-text').textContent = t('kys.model_progress', { done: size(b.downloading.done), total: size(b.downloading.total) });
      return;
    }
    render();
  }

  document.addEventListener('submit', (e) => {
    e.preventDefault();
    const input = e.target.querySelector('input');
    const text = input?.value.trim();
    if (!text || thinking) return;
    input.value = '';
    talk(text);
  });

  /** Buttons of the Kys tab; the engine answers with the new state (event "kys"). */
  function kysAction(d) {
    if (!d.kysBuy) return false;
    invoke('kys_buy', { item: d.kysBuy }).catch(kysError);
    return true;
  }

  const kysError = (e) => toast(String(e).includes('credits') ? t('kys.poor') : String(e).includes('tired') ? t('kys.tired') : String(e));

  function onKys(k, gain) {
    K = k;
    buddy.setKys(k);
    if (dragging) redraw = true; // after the drop: the tile being dragged stays
    else if (S && tab === 'kys') render();
    if (gain?.amount) requestAnimationFrame(() => $('.kys-credits')?.classList.add('bump'));
    else if (gain && !buddy.away && ['talk', 'dizzy'].includes(gain.source)) floatAt(buddy.pos, t('kys.capped'), 'capped'); // today's cap reached
  }

  /** A little something floating away from a point (a heart when Kys eats). */
  function floatAt(p, text, cls = '') {
    const el = document.createElement('div');
    el.className = `kys-float ${cls}`;
    el.textContent = text;
    el.style.left = `${p.x}px`;
    el.style.top = `${p.y}px`;
    el.addEventListener('animationend', () => el.remove());
    document.body.appendChild(el);
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !S || b.closest('.disabled')) return;
    const d = b.dataset;
    if (d.tab) {
      tab = d.tab;
      try { localStorage.setItem('tab', tab); } catch { /* no storage: the tab just isn't remembered */ }
      return render();
    }
    if (kysAction(d)) return;
    if (d.model) return invoke('kys_brain_model', { action: d.model, model: d.modelId });
    if (d.toggle) return set(d.toggle, val(d.toggle) !== true);
    if (d.key) return set(d.key, JSON.parse(d.value));
    if (d.screens) {
      const primary = S.screens.find((s) => s.primary)?.index ?? 0;
      if (d.screens === 'pick') return Array.isArray(S.monitors) && S.monitors.length ? undefined : set('monitors', [primary]);
      return set('monitors', d.screens);
    }
    if (d.screen) {
      // Starts from the screens showing the island right now, adds or removes this one.
      const i = Number(d.screen);
      const current = S.screens.filter(shownOn).map((s) => s.index);
      const next = current.includes(i) ? current.filter((x) => x !== i) : [...current, i].sort((a, b) => a - b);
      if (next.length) set('monitors', next);
      return;
    }
    if (d.action) invoke('settings_action', { name: d.action });
  });

  // --- Giving Kys something: an item of the inventory dragged onto the buddy -------------------------
  // The item follows the pointer; the buddy comes over (stopping a little short), watches it, and
  // for food opens its mouth wider as it comes near. Dropped on it, it's eaten, played with or worn;
  // dropped elsewhere, it goes back. A click on what it wears takes it off. Out of the window, it's
  // for Kys running free on the screen (option "kys-grab"): the island takes over (kys_offer).
  let dragging = false, redraw = false;
  const offer = (item, outside = false, drop = false) => invoke('kys_offer', { item, outside, drop }).catch(() => {});

  function startDrag(e) {
    const tile = e.target.closest('[data-kys-item]');
    const item = tile && K?.items.find((i) => i.id === tile.dataset.kysItem);
    if (!item || e.button !== 0) return;
    e.preventDefault();
    tile.setPointerCapture(e.pointerId);
    const from = { x: e.clientX, y: e.clientY };
    const reach = (x, y) => { const c = buddy.mouthAt(); return buddy.away ? Infinity : Math.hypot(x - c.x, y - c.y); };
    let ghost = null, outside = false;
    const out = (ev) => ev.clientX < 0 || ev.clientY < 0 || ev.clientX >= innerWidth || ev.clientY >= innerHeight;
    const move = (ev) => {
      if (!ghost) {
        if (Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < 5) return; // a click, so far
        ghost = document.createElement('div');
        ghost.className = 'kys-drag';
        ghost.textContent = KYS_ICON[item.id];
        document.body.appendChild(ghost);
        tile.classList.add('dragging');
        dragging = true;
        buddy.setMood(item.kind === 'food' ? 'surprised' : 'curious');
        offer(item.id);
      }
      if (out(ev) !== outside) {
        outside = !outside;
        ghost.hidden = outside; // past the window, the island shows it
        offer(item.id, outside);
      }
      ghost.style.left = `${ev.clientX}px`;
      ghost.style.top = `${ev.clientY}px`;
      if (!buddy.away) buddy.want({ x: ev.clientX, y: ev.clientY });
      const d = reach(ev.clientX, ev.clientY);
      if (item.kind === 'food') buddy.mouth(Math.max(0, Math.min(1, 1 - (d - 25) / 110)));
      ghost.classList.toggle('near', d < 50);
    };
    const end = (ev) => {
      tile.removeEventListener('pointermove', move);
      tile.removeEventListener('pointerup', end);
      tile.removeEventListener('pointercancel', end);
      tile.classList.remove('dragging');
      dragging = false;
      buddy.want(null);
      if (!ghost) {
        if (tile.classList.contains('worn')) invoke('kys_wear', { item: null }).catch(kysError);
      } else if (outside && ev.type !== 'pointercancel') {
        // Let go out of the window: Kys running free takes it if it's on its mouth.
        ghost.remove();
        buddy.mouth(0);
        buddy.setMood('neutral');
        offer(item.id, true, true);
      } else if (ev.type === 'pointercancel' || reach(ev.clientX, ev.clientY) > 55) {
        // Not for it: back where it was.
        const r = tile.getBoundingClientRect();
        ghost.classList.add('back');
        ghost.style.left = `${r.left + r.width / 2}px`;
        ghost.style.top = `${r.top + r.height / 2}px`;
        setTimeout(() => ghost.remove(), 260);
        buddy.mouth(0);
        buddy.setMood('neutral');
        offer(null);
      } else {
        const c = buddy.mouthAt();
        ghost.classList.add('given');
        ghost.style.left = `${c.x}px`;
        ghost.style.top = `${c.y}px`;
        setTimeout(() => ghost.remove(), 180);
        buddy.handFedAt = performance.now();
        offer(null);
        if (item.kind !== 'food') buddy.setMood('happy', 1800);
        const call = item.kind === 'food' ? ['kys_feed', { item: item.id }] : item.kind === 'toy' ? ['kys_play', {}] : ['kys_wear', { item: item.id }];
        invoke(...call).catch((err) => {
          buddy.mouth(0);
          buddy.setMood('sad', 1500);
          kysError(err);
        });
      }
      if (redraw) {
        redraw = false;
        render();
      }
    };
    tile.addEventListener('pointermove', move);
    tile.addEventListener('pointerup', end);
    tile.addEventListener('pointercancel', end);
  }
  document.addEventListener('pointerdown', startDrag);

  // --- Buddy: the little island of the header --------------------------------------------------
  // At the top of the page it sits in the header and only follows the cursor with its eyes (it
  // blinks, and dozes off with z's when the mouse stays still). Scroll down and it comes along: it
  // sticks to the top of the window, then keeps you company: wanders and looks around, comes next
  // to the cursor in two or three hops (never onto it), stares, hops away when the cursor gets onto
  // it. A calmer cousin of the hidden island's eyes. Back at the top, it goes home. It never catches
  // the mouse; with reduced motion it stays home.
  const rand = (min, max) => min + Math.random() * (max - min);
  const pick = (list) => list[Math.floor(Math.random() * list.length)];
  const STICK = 44; // px from the top of the window where it stays when the page scrolls

  class Buddy {
    constructor(home, calm) {
      this.home = home;
      this.calm = calm;
      this.el = document.createElement('div');
      this.el.className = 'buddy';
      this.el.setAttribute('aria-hidden', 'true');
      this.el.innerHTML = '<div class="buddy-eyes"><span class="eye l"><b></b><i></i></span><span class="eye r"><b></b><i></i></span></div>'
        + '<div class="stars"><span>✦</span><span>✧</span><span>✦</span></div>' // circle while dizzy
        + '<span class="hat"></span><span class="ask">🍪</span>' // Kys's accessory; asking for food
        + '<span class="mouth"></span>'; // for food held out to it
      document.body.appendChild(this.el);
      this.eyes = this.el.firstElementChild;
      this.stars = this.el.querySelector('.stars');
      this.mode = 'home';
      this.settled = true;
      this.pos = this.homeSpot();
      this.cursor = null;
      this.cursorAt = performance.now();
      this.trail = [];
      this.move = null;
      document.addEventListener('mousemove', (e) => this.track(e.clientX, e.clientY));
      document.documentElement.addEventListener('mouseleave', () => { this.cursor = null; });
      const blink = () => {
        if (this.move?.kind !== 'doze' && !this.eating()) { // not in its sleep, not with its mouth full
          this.eyes.classList.add('blink');
          setTimeout(() => this.eyes.classList.remove('blink'), 120);
        }
        setTimeout(blink, rand(2200, 5500));
      };
      setTimeout(blink, rand(1500, 3000));
      let last = 0;
      const tick = (now) => {
        const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
        last = now;
        this.step(now, dt);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }

    homeSpot() {
      const r = this.home.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }

    track(x, y) {
      const now = performance.now();
      this.cursor = { x, y };
      this.cursorAt = now;
      this.trail.push({ t: now, x, y });
      while (this.trail.length && now - this.trail[0].t > 400) this.trail.shift();
      this.spinCheck(x, y, now);
    }

    /** Circling the cursor around it (about a turn per second for two seconds) makes it dizzy. */
    spinCheck(x, y, now) {
      if (this.wanted) return;
      const dx = x - this.pos.x, dy = y - this.pos.y, r = Math.hypot(dx, dy);
      const dt = this.spinAt ? (now - this.spinAt) / 1000 : 0;
      this.spinAt = now;
      this.spin = (this.spin || 0) * Math.exp(-dt / 1.6);
      if (r < 20 || r > 300) { this.spinAngle = null; return; }
      const a = Math.atan2(dy, dx);
      if (this.spinAngle != null) {
        let d = a - this.spinAngle;
        if (d > Math.PI) d -= 2 * Math.PI;
        else if (d < -Math.PI) d += 2 * Math.PI;
        this.spin += d;
      }
      this.spinAngle = a;
      if (Math.abs(this.spin) > 8) {
        if (!this.dizzyUntil) {
          this.spinDir = Math.sign(this.spin) || 1;
          this.setMood('dizzy');
          this.el.classList.add('dizzy');
          invoke('kys_earn', { source: 'dizzy' });
        }
        this.dizzyUntil = now + 2200;
      }
    }

    /** Distance the cursor covered in the last 400 ms (a slow sneak doesn't wake it). */
    travel() {
      let d = 0;
      for (let i = 1; i < this.trail.length; i++) d += Math.hypot(this.trail[i].x - this.trail[i - 1].x, this.trail[i].y - this.trail[i - 1].y);
      return d;
    }

    step(now, dt) {
      if (this.away) return;
      const home = this.homeSpot();
      // Leaves home when the header scrolls past the top, comes back when it's there again.
      if (this.mode === 'home' && home.y < STICK && !this.calm) {
        this.mode = 'out';
        this.setMove(this.stick(now));
      } else if (this.mode === 'out' && home.y >= STICK) {
        this.mode = 'home';
        this.settled = false;
        this.setMove(this.rest(now));
        this.setMood('happy', 800);
      }
      if (this.wanted) return this.fetch(dt);
      const c = this.cursor;
      const out = this.mode === 'out';
      const asleep = this.move?.kind === 'doze';
      // Cursor onto it: hops away (out and about only, not in its sleep, not too often).
      if (out && c && now - this.cursorAt < 400 && !asleep && !this.dizzyUntil && this.move?.kind !== 'stick'
          && now - (this.fledAt || 0) > 2200 && Math.hypot(c.x - this.pos.x, c.y - this.pos.y) < 42) {
        this.fledAt = now;
        this.setMove(this.flee(now, c));
      }
      // Asleep, a cursor sneaking right up to it (10 to 20 px away): the eye on that side opens a
      // crack, and watches it.
      const side = asleep && c && Math.hypot(Math.max(0, Math.abs(c.x - this.pos.x) - 36), Math.max(0, Math.abs(c.y - this.pos.y) - 20)) < 18
        ? (c.x < this.pos.x ? 'l' : 'r') : null;
      this.eyes.classList.toggle('peek-l', side === 'l');
      this.eyes.classList.toggle('peek-r', side === 'r');
      this.cracked = side;
      if (asleep && this.travel() > 45) {
        this.setMood('surprised', 700, ['grumpy', 1400]);
        this.setMove(null);
      }
      if (!this.move || now > this.move.until) this.setMove(this.nextMove(now));
      if (!out && this.settled) {
        this.pos = home; // sits in the header, scrolling with it
      } else {
        const t = this.move.target(now);
        const k = 1 - Math.exp(-dt * this.move.pull);
        this.pos = { x: this.pos.x + (t.x - this.pos.x) * k, y: this.pos.y + (t.y - this.pos.y) * k };
        if (out) this.pos = { x: this.clampX(this.pos.x), y: this.clampY(this.pos.y) };
        else if (Math.hypot(home.x - this.pos.x, home.y - this.pos.y) < 0.5) this.settled = true;
      }
      const breath = out ? Math.sin(now / 800) * 1.5 : 0;
      this.el.style.setProperty('--x', `${this.pos.x.toFixed(1)}px`);
      this.el.style.setProperty('--y', `${(this.pos.y + breath).toFixed(1)}px`);
      if (this.dizzyUntil && now > this.dizzyUntil) {
        // Over: a bit cross.
        this.dizzyUntil = 0;
        this.el.classList.remove('dizzy');
        this.spin = 0;
        this.setMood('grumpy', 1600);
      }
      if (this.dizzyUntil) {
        // Rolling eyes, turning the way the cursor went round.
        const a = (now / 90) * this.spinDir;
        this.eyes.style.setProperty('--gx', `${(Math.cos(a) * 4).toFixed(2)}px`);
        this.eyes.style.setProperty('--gy', `${(Math.sin(a) * 3).toFixed(2)}px`);
        // Stars circling above it.
        const t = now, rx = 32, ry = 6, cy = -27;
        [...this.stars.children].forEach((star, i) => {
          const b = (t / 240) * this.spinDir + (i * 2 * Math.PI) / 3;
          const depth = (Math.sin(b) + 1) / 2; // 1: in front, 0: behind
          star.style.setProperty('--sx', `${(Math.cos(b) * rx).toFixed(1)}px`);
          star.style.setProperty('--sy', `${(cy + Math.sin(b) * ry).toFixed(1)}px`);
          star.style.setProperty('--ss', (0.6 + depth * 0.5).toFixed(2));
          star.style.setProperty('--so', (0.45 + depth * 0.55).toFixed(2));
        });
        return;
      }
      if (this.busy) return; // watching the ball
      const spot = this.move.look?.(now) ?? c;
      if (spot) this.aim(spot.x, spot.y);
    }

    /** Something held out to it: it comes over, stopping a little short (the last bit is yours). */
    fetch(dt) {
      const w = this.wanted, d = Math.hypot(w.x - this.pos.x, w.y - this.pos.y);
      if (d > 90) {
        const t = { x: w.x + ((this.pos.x - w.x) / d) * 90, y: w.y + ((this.pos.y - w.y) / d) * 90 };
        const k = 1 - Math.exp(-dt * 3.5);
        this.pos = { x: this.clampX(this.pos.x + (t.x - this.pos.x) * k), y: this.clampY(this.pos.y + (t.y - this.pos.y) * k) };
      }
      this.el.style.setProperty('--x', `${this.pos.x.toFixed(1)}px`);
      this.el.style.setProperty('--y', `${this.pos.y.toFixed(1)}px`);
      this.aim(w.x, w.y);
    }

    /** The item dragged toward it (null: the drag is over, back to its business). */
    want(p) {
      const was = this.wanted;
      this.wanted = p;
      if (!p && was) {
        this.settled = false;
        this.setMove(this.mode === 'home' ? this.rest(performance.now()) : null);
      }
    }

    /** Where its mouth is. */
    mouthAt() { return { x: this.pos.x, y: this.pos.y + 10 }; }

    /** Out on the screen (Kys pulled out of the island, option "kys-grab"): there's only one Kys,
     *  so it's not here meanwhile; back, it pops in again. */
    setAway(on) {
      if (on === !!this.away) return;
      this.away = on;
      this.el.classList.toggle('away', on);
      if (on) return;
      this.el.style.animation = 'none';
      void this.el.offsetWidth;
      this.el.style.animation = '';
      this.setMood('happy', 1500);
    }

    /** Its mouth: hidden at 0, wide open at 1 (food coming near). */
    mouth(open) {
      this.el.style.setProperty('--open', open.toFixed(2));
      this.el.classList.toggle('mouthy', open > 0.02);
    }

    /** Eating: the mouth chomps a few times, crumbs falling. */
    chew() {
      this.mouth(0);
      this.el.style.setProperty('--side', Math.random() < 0.5 ? -1 : 1); // chews on one side or the other
      this.el.classList.remove('chewing');
      void this.el.offsetWidth;
      this.el.classList.add('chewing');
      for (let i = 0; i < 3; i++) {
        setTimeout(() => {
          const c = document.createElement('span');
          c.className = 'kys-crumb';
          c.style.left = `${this.pos.x + rand(-5, 5)}px`;
          c.style.top = `${this.pos.y + 15}px`;
          c.style.setProperty('--cx', `${rand(-10, 10).toFixed(1)}px`);
          c.addEventListener('animationend', () => c.remove());
          document.body.appendChild(c);
        }, 120 + i * 260);
      }
      clearTimeout(this.chewT);
      this.chewT = setTimeout(() => this.el.classList.remove('chewing'), 1250);
    }

    clampX(x) { return Math.max(52, Math.min(innerWidth - 52, x)); }
    clampY(y) { return Math.max(STICK, Math.min(innerHeight - 40, y)); }

    aim(x, y) {
      const dx = x - this.pos.x, dy = y - this.pos.y;
      const len = Math.hypot(dx, dy) || 1;
      const k = Math.min(1, len / 90);
      const gx = (dx / len) * k, gy = (dy / len) * k;
      const s = this.eyes.style;
      s.setProperty('--gx', `${(gx * 5).toFixed(2)}px`);
      s.setProperty('--gy', `${(gy * 3.5).toFixed(2)}px`);
      s.setProperty('--sl', (1 - Math.max(0, gx) * 0.18).toFixed(3));
      s.setProperty('--sr', (1 + Math.min(0, gx) * 0.18).toFixed(3));
    }

    /** Kys's state (kys.rs): what it wears, whether it's hungry or down. */
    setKys(k) {
      this.el.dataset.wear = k.wearing || '';
      this.el.classList.toggle('hungry', k.food < 30);
      const sad = k.food < 10 || k.joy < 15;
      if (sad === this.sad) return;
      this.sad = sad;
      if (['neutral', 'sad'].includes(this.eyes.dataset.mood || 'neutral')) this.setMood('neutral');
    }

    /** Fed: it chews (the food drops into its open mouth first when it wasn't given by hand), a heart. */
    eat(item) {
      if (this.away) return; // Kys running free on the screen eats it there
      const chew = () => {
        this.chew();
        this.eatingUntil = 0;
        this.setMood('happy');
        this.eatingUntil = performance.now() + 1300;
        this.afterMeal = ['happy', 900]; // a bit more, unless something else came up meanwhile
        setTimeout(() => {
          this.eatingUntil = 0;
          this.setMood(...this.afterMeal);
        }, 1300);
        floatAt({ x: this.pos.x + 32, y: this.pos.y }, '❤', 'heart'); // beside the mouth, not over it
      };
      if (performance.now() - (this.handFedAt || 0) < 1500) return chew(); // already in its mouth
      const at = this.mouthAt();
      this.mouth(1);
      this.setMood('surprised');
      const food = document.createElement('div');
      food.className = 'kys-food';
      food.textContent = { cookie: '🍪', apple: '🍎', candy: '🍬', cake: '🍰' }[item] || '🍪';
      food.style.left = `${at.x}px`;
      food.style.top = `${at.y}px`;
      document.body.appendChild(food);
      setTimeout(() => {
        food.remove();
        chew();
      }, 480);
    }

    /** Playing ball: a ball bouncing around it, its eyes following it. */
    play() {
      if (this.away) return; // played with out on the screen
      const ball = document.createElement('div');
      ball.className = 'kys-ball';
      ball.textContent = '⚽';
      document.body.appendChild(ball);
      this.busy = true;
      this.setMood('happy');
      const t0 = performance.now(), duration = 3600;
      const step = (t) => {
        const u = (t - t0) / duration;
        if (u >= 1) {
          ball.remove();
          this.busy = false;
          this.setMood('happy', 1500);
          return;
        }
        const x = this.pos.x + Math.sin(u * Math.PI * 4) * 120;
        const y = this.pos.y + 52 - Math.abs(Math.sin(u * Math.PI * 9)) * 30;
        ball.style.left = `${x}px`;
        ball.style.top = `${y}px`;
        ball.style.rotate = `${Math.round(u * 1080)}deg`;
        this.aim(x, y);
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }

    eating() { return performance.now() < (this.eatingUntil || 0); }

    /** A mood for a while. While it eats, it stays happy: the last mood asked for waits until it's done. */
    setMood(mood, ms = 0, then = null) {
      if (this.eating()) {
        this.afterMeal = [mood, ms, then];
        return;
      }
      clearTimeout(this.moodT);
      if (mood === 'neutral' && this.sad) mood = 'sad'; // Kys starving or miserable
      this.eyes.dataset.mood = mood;
      if (ms) this.moodT = setTimeout(() => (then ? this.setMood(...then) : this.setMood('neutral')), ms);
    }

    setMove(move) {
      this.move?.end?.();
      this.move = move;
    }

    nextMove(now) {
      const c = this.cursor;
      if (now - this.cursorAt > 12000) return this.doze(now);
      if (this.mode === 'home') return Math.random() < 0.01 ? this.sixSeven(now) : this.rest(now);
      const roll = Math.random();
      if (roll < 0.06) return this.sixSeven(now);
      if (c && roll < 0.3) return this.approach(now);
      if (roll < 0.7) return this.wander(now);
      return this.watch(now);
    }

    // The "6 7" (the meme): its eyes bob up and down in turn, like hands weighing something, a 6
    // over one and a 7 over the other.
    sixSeven(now) {
      if (!this.eyes.classList.contains('sixseven') && !this.eating()) {
        this.eyes.classList.add('sixseven');
        setTimeout(() => this.eyes.classList.remove('sixseven'), 2400);
        this.setMood('happy', 2400);
      }
      const base = this.mode === 'home' ? null : { ...this.pos };
      return { kind: 'sixseven', pull: 6, until: now + 2700, target: () => base || this.homeSpot() };
    }

    // At home: stays in its spot in the header.
    rest(now) {
      return { kind: 'rest', pull: 9, until: now + 2000, target: () => this.homeSpot() };
    }

    // The header just scrolled away: stays at the top of the window for a moment.
    stick(now) {
      const x = this.pos.x;
      return { kind: 'stick', pull: 16, until: now + 900, target: () => ({ x, y: STICK }) };
    }

    // Comes next to the cursor in two or three hops.
    approach(now) {
      let side = Math.sign(this.pos.x - this.cursor.x) || pick([-1, 1]);
      let spot = { ...this.pos }, hops = 0, hopAt = now;
      const total = pick([2, 3]);
      return {
        kind: 'approach', pull: 4, until: now + total * 850 + rand(1800, 3000),
        target: (t) => {
          const c = this.cursor;
          if (c && hops < total && t >= hopAt) {
            let gx = this.clampX(c.x + side * rand(66, 88));
            if (Math.abs(gx - c.x) < 52) { side = -side; gx = this.clampX(c.x + side * rand(66, 88)); }
            const gy = this.clampY(c.y + rand(-24, 16));
            const step = hops === total - 1 ? 1 : rand(0.4, 0.6);
            spot = { x: spot.x + (gx - spot.x) * step, y: spot.y + (gy - spot.y) * step };
            hops++;
            hopAt = t + rand(600, 1100);
            if (hops === total) this.setMood(pick(['happy', 'curious', 'neutral']), 2000);
          }
          return spot;
        },
      };
    }

    // Floats somewhere and sometimes looks around.
    wander(now) {
      const spot = { x: this.clampX(rand(0, innerWidth)), y: this.clampY(rand(0, innerHeight)) };
      const arrive = now + 1600;
      const around = Math.random() < 0.5 && [{ x: spot.x - 200, y: spot.y }, { x: spot.x + 200, y: spot.y + rand(-60, 60) }];
      if (Math.random() < 0.2) this.setMood('curious', 2000);
      return {
        kind: 'wander', pull: 1.8, until: now + rand(3000, 6000),
        target: () => spot,
        look: (t) => (around && t > arrive ? around[Math.floor((t - arrive) / 700) % 2] : null),
      };
    }

    // Stays put and watches the cursor.
    watch(now) {
      const base = { ...this.pos };
      if (Math.random() < 0.35) this.setMood('suspicious', 2000);
      return { kind: 'watch', pull: 3, until: now + rand(2000, 3500), target: () => base };
    }

    // Nothing moving for a while: falls asleep, z's floating up.
    doze(now) {
      this.setMood('sleepy');
      const base = { ...this.pos };
      let n = 0;
      const snore = () => {
        const z = document.createElement('span');
        z.className = 'zzz';
        z.textContent = ['z', 'Z', 'z'][n % 3];
        z.style.setProperty('--zs', ['10px', '13px', '11px'][n++ % 3]);
        z.style.setProperty('--zx', `${rand(12, 26).toFixed(0)}px`);
        z.addEventListener('animationend', () => z.remove());
        this.el.appendChild(z);
      };
      snore();
      const timer = setInterval(snore, 950);
      return {
        kind: 'doze', pull: 1, until: now + 60000,
        target: () => (this.mode === 'home' ? this.homeSpot() : base),
        look: () => (this.cracked ? null : { x: this.pos.x, y: this.pos.y + 100 }), // eyes down (one on the cursor, cracked)
        end: () => {
          clearInterval(timer);
          this.el.querySelectorAll('.zzz').forEach((z) => z.remove());
          this.eyes.classList.remove('peek-l', 'peek-r');
          this.cracked = null;
        },
      };
    }

    // Hops away from the cursor, startled, then a bit cross.
    flee(now, c) {
      const len = Math.hypot(this.pos.x - c.x, this.pos.y - c.y) || 1;
      const away = { x: this.clampX(this.pos.x + ((this.pos.x - c.x) / len) * 130), y: this.clampY(this.pos.y + ((this.pos.y - c.y) / len) * 90) };
      this.setMood('surprised', 600, ['grumpy', 1600]);
      return { kind: 'flee', pull: 9, until: now + 1200, target: () => away };
    }
  }

  const buddy = new Buddy($('.hero .home'), matchMedia('(prefers-reduced-motion: reduce)').matches);

  listen('settings-changed', load);
  listen('kys', (e) => onKys(e.payload.state, e.payload.gain));
  listen('kys-feed', (e) => buddy.eat(e.payload.item));
  listen('kys-play', () => buddy.play());
  listen('kys-brain', (e) => onBrain(e.payload));
  listen('kys-free', (e) => buddy.setAway(e.payload.on === true));
  listen('kys-mood', (e) => {
    if (e.payload.emote === '67') buddy.setMove(buddy.sixSeven(performance.now())); // 67 came up in the chat
    else buddy.setMood(e.payload.mood, 4000);
  });
  // The smart brain gets ready while you type.
  document.addEventListener('focusin', (e) => { if (e.target.matches('.talk input')) invoke('kys_warm'); });
  listen('settings-tab', (e) => {
    tab = e.payload;
    if (S) render();
  });
  load();
})();
