'use strict';
// "Dynamic Island" notch stuck to the screen edge: time + date at rest, expands on hover
// (music, system), stretches briefly for events.
(() => {
  const { t } = window.i18n;
  const icon = (n) => `<i class="icon icon-${n}"></i>`;
  const eq = (playing, morph = true) => `<span class="eq${playing ? '' : ' paused'}"${morph ? ' data-morph="eq"' : ''}><i></i><i></i><i></i><i></i></span>`;
  const appName = (app = '') => app.split('!').pop().replace(/\.exe$/i, '');

  // --- Changes that move rather than jump ------------------------------------------------------
  const SPRING_IN = 'cubic-bezier(.3, 1.35, .5, 1)';
  const stillMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const shown = (el) => el.isConnected && el.getClientRects().length > 0 && !document.hidden;

  /** An icon that changes (play ↔ pause, muted, the volume's level): the old one shrinks away,
   *  blurring, and the new one springs in. Asked again meanwhile, it lands on the latest. */
  function setIcon(el, name) {
    if (!el) return;
    const cls = `icon icon-${name}`;
    if (el.dataset.icon) { el.dataset.icon = cls; return; } // on its way out
    if (el.className === cls) return;
    if (!/\bicon-/.test(el.className) || !shown(el) || stillMotion()) { el.className = cls; return; } // first one, or not seen
    if (getComputedStyle(el).display === 'inline') el.style.display = 'inline-block'; // or it can't be scaled
    el.dataset.icon = cls;
    const out = el.animate([{ transform: 'none', opacity: 1, filter: 'none' }, { transform: 'scale(.45)', opacity: 0, filter: 'blur(2px)' }],
      { duration: 110, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards' });
    out.finished.then(() => {
      el.className = el.dataset.icon;
      delete el.dataset.icon;
      out.cancel();
      el.animate([{ transform: 'scale(.45)', opacity: 0, filter: 'blur(2px)' }, { transform: 'none', opacity: 1, filter: 'none' }],
        { duration: 340, easing: SPRING_IN });
    }, () => { el.className = el.dataset.icon || cls; delete el.dataset.icon; });
  }

  /** A value that switches to another kind (the RAM in % or GB, the network's download or
   *  upload): `before` rolls up and away while the new one (already in `el`) rolls up from below. */
  function rollText(el, before) {
    if (!el || before === el.textContent || !shown(el) || stillMotion()) return;
    const box = el.parentElement, b = box.getBoundingClientRect();
    const ghost = el.cloneNode(false);
    ghost.textContent = before;
    Object.assign(ghost.style, { position: 'absolute', left: `${el.dataset.rollX}px`, top: `${el.dataset.rollY}px`, margin: '0', pointerEvents: 'none' });
    box.appendChild(ghost);
    const d = b.height * 0.55;
    ghost.animate([{ transform: 'none', opacity: 1 }, { transform: `translateY(${-d}px)`, opacity: 0 }], { duration: 240, easing: 'cubic-bezier(.4, 0, .2, 1)', fill: 'forwards' })
      .finished.then(() => ghost.remove(), () => ghost.remove());
    el.animate([{ transform: `translateY(${d}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 460, easing: SPRING_IN });
  }
  /** Where `el` is in its (positioned) box, for rollText's copy of what it showed. */
  function rollFrom(el) {
    el.dataset.rollX = el.offsetLeft;
    el.dataset.rollY = el.offsetTop;
    return el.textContent;
  }

  /** The equalizer paused: its bars settle down from wherever they were (an animation can't be
   *  transitioned out of); playing again: they rise one after the other (notch.css, .resumed). */
  function setEq(eqEl, playing) {
    if (!eqEl || eqEl.classList.contains('paused') === !playing) return;
    if (playing || !shown(eqEl) || stillMotion()) {
      eqEl.classList.toggle('paused', !playing);
      eqEl.classList.toggle('resumed', playing);
      return;
    }
    const bars = [...eqEl.children], from = bars.map((i) => getComputedStyle(i).height);
    eqEl.classList.add('paused');
    eqEl.classList.remove('resumed');
    bars.forEach((i, n) => i.animate([{ height: from[n], opacity: 1 }, { height: '22%', opacity: 0.6 }], { duration: 420, easing: SPRING_IN }));
  }

  function fmtDuration(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
  }

  function cover(m, size) {
    return m?.thumb
      ? `<img class="n-cover ${size}" src="${m.thumb}" data-morph="cover">`
      : `<span class="n-cover ${size} placeholder" data-morph="cover">${icon('music')}</span>`;
  }

  // Dominant (saturated) color of the album art → tint of the equalizer and the progress bar.
  function tintFrom(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = c.height = 24;
        const g = c.getContext('2d');
        g.drawImage(img, 0, 0, 24, 24);
        const px = g.getImageData(0, 0, 24, 24).data;
        let r = 0, gr = 0, b = 0, wsum = 0;
        for (let i = 0; i < px.length; i += 4) {
          const R = px[i] / 255, G = px[i + 1] / 255, B = px[i + 2] / 255;
          const max = Math.max(R, G, B), min = Math.min(R, G, B), l = (max + min) / 2;
          if (l < 0.12 || l > 0.92) continue;
          const s = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
          const w = s * s + 0.02;
          r += px[i] * w; gr += px[i + 1] * w; b += px[i + 2] * w; wsum += w;
        }
        if (!wsum) return resolve(null);
        const [h, s] = rgbToHsl(r / wsum, gr / wsum, b / wsum);
        resolve(`hsl(${Math.round(h)} ${Math.round(Math.max(s, 0.55) * 100)}% 66%)`);
      };
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min, s = d / (1 - Math.abs(2 * l - 1));
    const h = max === r ? ((g - b) / d + (g < b ? 6 : 0)) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h * 60, s, l];
  }

  // --- Morphing engine ---------------------------------------------------------------
  // Island sizes, smallest to largest: going to a smaller one is closing.
  const SIZE_RANK = { compact: 0, wide: 1, card: 2, expanded: 3 };
  // Same pace as the spring, without going past the target (no boing). Same as .notch.closing.
  const NO_BOUNCE = 'cubic-bezier(.3, 1, .5, 1)';

  class Notch {
    constructor() {
      this.el = document.createElement('div');
      this.el.className = 'notch';
      this.inner = document.createElement('div');
      this.inner.className = 'notch-inner';
      this.el.appendChild(this.inner);
      document.body.appendChild(this.el);
      // Layer for elements "in flight" during transitions (outside the notch, which clips its content).
      this.flyLayer = document.createElement('div');
      this.flyLayer.className = 'notch-fly';
      document.body.appendChild(this.flyLayer);
      this.flights = [];
      this.current = null;
      this.key = null;
      this.closeBounce = true; // option "close-bounce"
      this.closingT = 0;
      this.carried = false; // being moved: no shared elements in flight (they'd stay behind, it goes on moving)
    }

    // view: { key, size, html, mount(el), update(el) }
    show(view) {
      // Closing (the island gets smaller) with "close-bounce" off: no overshoot, so no boing.
      const smooth = !this.closeBounce && (SIZE_RANK[view.size] ?? 0) < (SIZE_RANK[this.el.dataset.size] ?? 0);
      if (smooth) {
        this.el.classList.add('closing');
        clearTimeout(this.closingT);
        this.closingT = setTimeout(() => this.el.classList.remove('closing'), 700);
      } else if (view.size !== this.el.dataset.size) {
        clearTimeout(this.closingT);
        this.el.classList.remove('closing'); // opening again: the spring is back
      }
      if (view.key === this.key && this.current) {
        view.update?.(this.current);
      } else {
        this.finishFlights();
        const old = this.current;
        // Start positions of the shared elements, before the old view fades out.
        const from = new Map();
        old?.querySelectorAll('[data-morph]').forEach((el) => from.set(el.dataset.morph, el));
        const fromRects = new Map([...from].map(([k, el]) => [k, el.getBoundingClientRect()]));

        const next = document.createElement('div');
        next.className = 'notch-view';
        next.innerHTML = view.html;
        const pairs = [...next.querySelectorAll('[data-morph]')]
          .filter((el) => !this.carried && from.has(el.dataset.morph))
          .map((el) => [from.get(el.dataset.morph), el]);
        // With shared elements, no zoom effect on the views: exact positions.
        if (pairs.length) { next.classList.add('morphing'); old.classList.add('morphing'); }
        this.inner.appendChild(next);
        view.mount?.(next);
        view.update?.(next);
        const stay = this.swell(this.swellNext, old, next, view); // a button opening its page, or back
        if (old) {
          old.classList.remove('shown');
          old.classList.add('leaving');
          setTimeout(() => old.remove(), stay || 320);
        }
        this.current = next;
        this.key = view.key;
        const to = pairs.length ? this.landing(next, view) : null;
        for (const [a, b] of pairs) this.fly(a, fromRects.get(a.dataset.morph), b, smooth, to.get(b.dataset.morph));
        requestAnimationFrame(() => next.classList.add('shown'));
      }
      this.swellNext = null; // asked for this view only (swell)
      this.el.dataset.size = view.size;
      this.el.dataset.shape = view.shape || ''; // at rest on a side: 'bubble' / 'vertical' (compactView)
      this.resize();
    }

    /** Where the shared elements of a new view will be once the island has reached its new size
     *  and shape: it's only starting to grow or shrink to it, and where its content sits depends on
     *  that (centered on its middle, which moves unless the island is halfway along its edge; a
     *  bubble floats off the edge...). Measured on an invisible copy of the island in that state. */
    landing(next, view) {
      return this.ahead(next, view, (ghost, copy) => new Map([...copy.querySelectorAll('[data-morph]')].map((el) => [el.dataset.morph, el.getBoundingClientRect()])));
    }

    /** measure(ghost, copy) on the island as it will be with the new view (see landing). */
    ahead(next, view, measure) {
      const ghost = this.el.cloneNode(false);
      ghost.classList.add('ghost');
      ghost.dataset.size = view.size;
      ghost.dataset.shape = view.shape || '';
      ghost.style.width = `${next.offsetWidth + (this.extra || 0)}px`;
      ghost.style.height = `${next.offsetHeight}px`;
      const inner = this.inner.cloneNode(false), copy = next.cloneNode(true);
      copy.classList.add('shown');
      inner.appendChild(copy);
      ghost.appendChild(inner);
      document.body.appendChild(ghost);
      const result = measure(ghost, copy);
      ghost.remove();
      return result;
    }

    /**
     * A button opening its page as an app opens from its icon (Kys's, in the open island): a bubble
     * with the button's look swells from it to the whole island while the page shows through a
     * hole that grows with it, then the bubble melts away. Back (`to`: the button's selector in the
     * view coming), the other way: the page shrinks into a bubble that lands on the button. Returns
     * how long the view leaving must stay (ms), 0 when nothing swells.
     */
    swell(s, old, next, view) {
      if (!s || !old || this.carried || stillMotion()) return 0;
      const radii = (el) => { const cs = getComputedStyle(el); return [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].join(' '); };
      const end = this.ahead(next, view, (ghost, copy) => ({
        island: ghost.getBoundingClientRect(), radius: radii(ghost),
        btn: s.to ? copy.querySelector(s.to)?.getBoundingClientRect() : null,
      }));
      const btnEl = s.from || next.querySelector(s.to);
      const btn = s.from ? s.from.getBoundingClientRect() : end.btn;
      if (!btnEl || !btn?.width) return 0;
      const opening = !!s.from, page = opening ? next : old;
      next.classList.add('morphing'); // no zoom on the views: the hole is cut in their own pixels
      old.classList.add('morphing');
      const box = (r, radius) => ({ left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, borderRadius: radius });
      const small = box(btn, `${btn.height / 2}px`);
      const big = opening ? box(end.island, end.radius) : box(this.el.getBoundingClientRect(), radii(this.el));
      const blob = document.createElement('div');
      blob.className = 'swell';
      this.flyLayer.appendChild(blob);
      // The page, shrunk to the button's width and cut to its round shape, grows with the bubble
      // to its own place (or the other way). Its size and its cut don't change at the same pace:
      // worked out every 1/12 of the way, so it fills the bubble all along.
      const v = page.getBoundingClientRect();
      const lerp = (a, b, u) => a + (b - a) * u;
      const [p0, p1, r0, r1] = opening ? [btn, v, btn.height / 2, 0] : [v, btn, 0, btn.height / 2];
      const frames = Array.from({ length: 13 }, (_, k) => {
        const u = k / 12, s = lerp(p0.width, p1.width, u) / v.width;
        const left = lerp(p0.left, p1.left, u), top = lerp(p0.top, p1.top, u), height = lerp(p0.height, p1.height, u);
        return {
          offset: u,
          transform: `translate(${left - v.left}px, ${top - v.top}px) scale(${s})`,
          clipPath: `inset(0px 0px ${Math.max(0, v.height - height / s)}px 0px round ${lerp(r0, r1, u) / s}px)`,
        };
      });
      page.style.transformOrigin = '0 0';
      const timing = { duration: 520, easing: 'cubic-bezier(.3, 1.2, .5, 1)', fill: 'both' }; // as the island's spring (fly)
      const anims = [
        blob.animate(opening ? [small, big] : [big, small], timing),
        blob.animate(opening ? [{ opacity: 1 }, { opacity: 1, offset: 0.5 }, { opacity: 0 }] : [{ opacity: 0 }, { opacity: 1, offset: 0.4 }, { opacity: 1 }], { duration: 520, fill: 'both' }),
        page.animate(frames, timing),
      ];
      btnEl.style.visibility = 'hidden'; // the bubble leaves from it, or lands on it
      if (!opening) old.classList.add('shrinking'); // the page stays a little longer (notch.css)
      const flight = { anims, done: () => { blob.remove(); btnEl.style.visibility = ''; page.style.transformOrigin = ''; } };
      this.flights.push(flight);
      anims[0].finished.then(() => {
        flight.done();
        this.flights = this.flights.filter((x) => x !== flight);
      }).catch(() => {});
      return opening ? 0 : 560;
    }

    // Shared-element transition: a copy of the old element and one of the new one travel
    // together while cross-fading; the originals stay hidden during the flight.
    fly(oldEl, from, newEl, smooth = false, to = newEl.getBoundingClientRect()) {
      if (!from.width || !to.width) return;
      this.flyLayer.style.setProperty('--tint', getComputedStyle(this.el).getPropertyValue('--tint'));
      const clone = (el, r) => {
        const c = el.cloneNode(true), cs = getComputedStyle(el);
        c.removeAttribute('data-morph');
        Object.assign(c.style, {
          position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`,
          margin: '0', transformOrigin: '0 0', boxSizing: 'border-box', visibility: 'visible',
          // Out of its view, it would lose what depends on it (the bubble's smaller time...).
          fontSize: cs.fontSize, fontWeight: cs.fontWeight, lineHeight: cs.lineHeight, letterSpacing: cs.letterSpacing, color: cs.color,
        });
        this.flyLayer.appendChild(c);
        return c;
      };
      const a = clone(oldEl, from);
      const b = clone(newEl, to);
      oldEl.style.visibility = 'hidden';
      newEl.style.visibility = 'hidden';
      const dx = from.left - to.left, dy = from.top - to.top;
      const s = from.height / to.height; // uniform scale: text isn't distorted
      const timing = { duration: 520, easing: smooth ? NO_BOUNCE : 'cubic-bezier(.3, 1.2, .5, 1)', fill: 'both' };
      const anims = [
        b.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${s})` }, { transform: 'none' }], timing),
        a.animate([{ transform: 'none' }, { transform: `translate(${-dx}px, ${-dy}px) scale(${1 / s})` }], timing),
        b.animate([{ opacity: 0 }, { opacity: 1, offset: 0.45 }, { opacity: 1 }], { duration: 520, fill: 'both' }),
        a.animate([{ opacity: 1 }, { opacity: 0, offset: 0.45 }, { opacity: 0 }], { duration: 520, fill: 'both' }),
      ];
      const flight = { anims, done: () => { a.remove(); b.remove(); newEl.style.visibility = ''; } };
      this.flights.push(flight);
      anims[0].finished.then(() => {
        flight.done();
        this.flights = this.flights.filter((x) => x !== flight);
      }).catch(() => {});
    }

    // New transition before the previous one ended: finish the old one instantly.
    finishFlights() {
      for (const f of this.flights) { f.anims.forEach((an) => an.cancel()); f.done(); }
      this.flights = [];
    }

    resize() {
      if (!this.current) return;
      const w = this.current.offsetWidth + (this.extra || 0), h = this.current.offsetHeight; // extra: room for peeking eyes
      const changed = this.el.style.width !== `${w}px` || this.el.style.height !== `${h}px`;
      this.el.style.width = `${w}px`;
      this.el.style.height = `${h}px`;
      this.onResize?.(w, h, this.el.dataset.size); // theme glass: the maps for that shape
      if (changed) requestAnimationFrame(() => window.reportHitRects?.()); // the engine copies the screen where it's going (bar.js), told next frame: no extra layout now
    }
  }

  // --- Liquid Glass (theme "glass") -------------------------------------------------------------
  // The engine copies what's under the island (its own window left out of screen captures) and
  // sends it here ("glass"). Drawn in .notch-glass, it goes through #kys-glass: blurred, bent at
  // the rim, saturated (notch.css). The bend is a displacement map computed for the island's
  // shape: its rim is a bezel of glass (squircle profile, flat in the middle) and each point shows
  // what's under it after refraction (Snell's law, index 1.5), so the screen seems to curve
  // around the edge as through a real piece of glass. The same normals give the rim light.
  // Where the island sits: its screen edge (body class, from "position" or while it's being moved)
  // and how far along it, 0 to 1 (--along, notch.css).
  const place = { along: 0.5 };
  const islandEdge = () => ['bottom', 'left', 'right'].find((e) => document.body.classList.contains(`pos-${e}`)) || 'top';
  const islandAlong = () => place.along;
  const isSide = () => ['left', 'right'].includes(islandEdge());
  /** Unit vector from the island's screen edge into the screen. */
  const inward = () => ({ top: [0, 1], bottom: [0, -1], left: [1, 0], right: [-1, 0] })[islandEdge()];
  const clamp01 = (v) => (Number.isFinite(+v) ? Math.min(1, Math.max(0, +v)) : 0.5);
  function setPlace(edge, along) {
    for (const e of ['top', 'bottom', 'left', 'right']) document.body.classList.toggle(`pos-${e}`, e === edge);
    place.along = along;
    document.documentElement.style.setProperty('--along', along.toFixed(4));
  }

  const { GLASS_PAD, GLASS_LEVELS, bezelShift, glassBezel, glassMaps, glassFilter, Lens } = window.GlassKit; // glass-kit.js
  const FIT = 1.15; // how far maps can be stretched over a bigger island before their rim shows inside it
  const glassRadius = (size, h) => (size === 'expanded' ? 34 : size === 'card' ? 28 : Math.min(20, h / 2)); // notch.css

  // The maps are drawn in a worker: a new shape's take a few ms each, and the island asks for a
  // dozen of them as it starts opening (glassPath): that would stall its animation.
  const GLASS_WORKER = `'use strict';\nconst GLASS_PAD = ${GLASS_PAD};\nconst glassBezel = ${glassBezel};\n${bezelShift}\n${glassMaps}\n`
    + `onmessage = async ({ data: s }) => {
      const m = glassMaps(s.w, s.h, s.radii, s.attached, s.L, (w, h) => new OffscreenCanvas(w, h));
      postMessage({ key: s.key, disp: await m.disp.convertToBlob(), scale: m.scale });
    };`;

  /** Glass maps by shape, ready to use: drawn in GLASS_WORKER (or here, later, without a worker)
   *  and decoded before they're handed out. A map that isn't decoded yet makes the filter draw
   *  nothing: the glass would vanish for a few frames. The last 128 are kept (the island keeps
   *  going the same ways: the same few shapes and those in between), except those in use (`keep`). */
  class GlassMaps {
    constructor(L) {
      this.L = L;
      this.ready = new Map(); // key → { key, w, h, disp, scale }, least recently used first
      this.waiting = new Map(); // key → { promise, done, shape }
      this.keep = new Set();
      try {
        this.worker = new Worker(URL.createObjectURL(new Blob([GLASS_WORKER], { type: 'text/javascript' })));
        this.worker.onmessage = ({ data }) => this.waiting.get(data.key)?.done(data);
        this.worker.onerror = () => { this.worker = null; this.waiting.forEach((w, key) => this.draw(key, w.shape)); };
      } catch { this.worker = null; }
    }

    static key(s) { return `${s.w}x${s.h}:${s.radii.map(Math.round)}:${s.attached}`; }

    get(s) {
      const e = this.ready.get(GlassMaps.key(s));
      if (e) { this.ready.delete(e.key); this.ready.set(e.key, e); }
      return e;
    }

    request(s) {
      const key = GlassMaps.key(s);
      const have = this.get(s);
      if (have) return Promise.resolve(have);
      if (this.waiting.has(key)) return this.waiting.get(key).promise;
      let done;
      const promise = new Promise((resolve) => { done = resolve; }).then(async (m) => {
        const disp = URL.createObjectURL(m.disp);
        const img = new Image();
        img.src = disp;
        await img.decode().catch(() => {});
        const e = { key, w: s.w, h: s.h, disp, scale: m.scale };
        this.waiting.delete(key);
        this.ready.set(key, e);
        for (const old of this.ready.values()) {
          if (this.ready.size <= 128) break;
          if (this.keep.has(old.key)) continue;
          this.ready.delete(old.key);
          URL.revokeObjectURL(old.disp);
        }
        return e;
      });
      this.waiting.set(key, { promise, done, shape: s });
      if (this.worker) this.worker.postMessage({ key, ...s, L: this.L });
      else this.draw(key, s);
      return promise;
    }

    /** Without a worker: drawn here, on a later turn. */
    draw(key, s) {
      setTimeout(() => {
        const m = glassMaps(s.w, s.h, s.radii, s.attached, this.L, (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h }));
        m.disp.toBlob((disp) => this.waiting.get(key)?.done({ disp, scale: m.scale }));
      });
    }
  }

  const STEP = 1.25; // size ratio between two shapes on the island's way (glassPath)

  /** Shapes on the way from a to b (opening, closing, a notification...): its size and its corners
   *  move together (the same spring, notch.css), so these are points of a straight line, each
   *  within STEP of the next. Wherever the island is on its way, one of them nearly fits it: the
   *  glass bends right at its rim all along, rather than through maps stretched far. Laid out from
   *  the smaller end whichever way it goes: closing reuses the maps of opening. */
  function glassPath(a, b) {
    if (a.w * a.h > b.w * b.h) return glassPath(b, a).reverse();
    const lerp = (x, y, t) => x + (y - x) * t;
    const at = (t) => ({ w: Math.round(lerp(a.w, b.w, t)), h: Math.round(lerp(a.h, b.h, t)), radii: a.radii.map((r, i) => lerp(r, b.radii[i], t)), attached: null });
    const far = (p, q) => Math.max(p.w / q.w, q.w / p.w, p.h / q.h, q.h / p.h) > STEP;
    const path = [a];
    let prev = a;
    for (let i = 1; i <= 200; i++) {
      const s = at(i / 200);
      if (far(s, path[path.length - 1]) && prev !== path[path.length - 1]) path.push(prev);
      prev = s;
    }
    path.push(b);
    return path;
  }

  /** A copy of the screen sent by the engine (base64 RGBA, pw×ph) drawn into a canvas; false if
   *  it's broken. */
  function drawCopy(c, ctx, f) {
    const bin = atob(f.data);
    if (bin.length !== f.pw * f.ph * 4) return false;
    const px = new Uint8ClampedArray(bin.length);
    for (let i = 0; i < bin.length; i++) px[i] = bin.charCodeAt(i);
    if (c.width !== f.pw || c.height !== f.ph) { c.width = f.pw; c.height = f.ph; }
    ctx.putImageData(new ImageData(px, f.pw, f.ph), 0, 0);
    return true;
  }

  class Glass {
    constructor(notch, level) {
      this.notch = notch;
      this.L = GLASS_LEVELS[level] || GLASS_LEVELS.frosted;
      this.layer = document.createElement('div');
      this.layer.className = 'notch-glass';
      this.canvas = document.createElement('canvas');
      this.ctx = this.canvas.getContext('2d');
      this.layer.appendChild(this.canvas);
      this.light = document.createElement('div');
      this.light.className = 'notch-light';
      notch.inner.prepend(this.layer, this.light);
      document.body.insertAdjacentHTML('beforeend', glassFilter(this.L));
      this.map = document.getElementById('kys-glass-map');
      this.bends = ['r', 'g', 'b'].map((c) => document.getElementById(`kys-glass-${c}`)).filter(Boolean);
      // The light on its rim, drawn by CSS at any size (notch.css): how bright for this level.
      const s = notch.el.style;
      s.setProperty('--glass-rim', this.L.rim);
      s.setProperty('--glass-fresnel', this.L.fresnel);
      s.setProperty('--glass-sheen', this.L.sheen);
      this.store = new GlassMaps(this.L);
      this.level = level || 'frosted';
      this.path = []; // the shapes on the island's way (glassPath), or the one it settled in
      this.shown = null; // the maps in the filter
      this.k = 1; // how much the glass bends (0: flat, while no maps fit)
      this.kTo = 1;
      this.tween = 0;
      this.settleT = 0;
      new ResizeObserver(() => this.follow()).observe(this.layer);
      setTimeout(() => this.prewarm(), 1500);
    }

    /** A shape the maps can be drawn for (radii no bigger than its sides allow), or null. */
    shape(w, h, radii, attached) {
      w = Math.round(w); h = Math.round(h);
      if (w < 2 || h < 2) return null;
      return { w, h, radii: radii.map((r) => Math.min(r, w / 2, h / 2)), attached };
    }

    /** The island's shape right now (its corners as notch.css has them at this point). */
    now(attached = null) {
      const el = this.notch.el, cs = getComputedStyle(el);
      const radii = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].map((r) => parseFloat(r) || 0);
      return this.shape(el.offsetWidth, el.offsetHeight, radii, attached);
    }

    /** The island is going to w×h (Notch.resize): maps for the shapes on its way, the first ones
     *  first (the worker takes them in order), each shown as the island gets there (follow). */
    target(w, h, size) {
      const el = this.notch.el;
      // A bubble is round; otherwise the radii of notch.css, half the thinner side at most (standing up).
      const r = el.dataset.shape === 'bubble' ? Math.min(w, h) / 2 : glassRadius(size, Math.min(w, h));
      const to = this.shape(w, h, [r, r, r, r], null);
      if (!to) return;
      const from = this.now(); // still where it was: its transition only starts
      const near = !from || Math.max(from.w / to.w, to.w / from.w, from.h / to.h, to.h / from.h) <= STEP;
      this.path = near ? [to] : glassPath(from, to);
      this.keepPath();
      for (const s of this.path) this.store.request(s).then(() => this.follow());
      if (!near) this.remember(from, to); // not a nudge (a few px, the end of a bounce): those would push the real ways out
      this.follow();
    }

    keepPath() { this.store.keep = new Set([...this.path.map(GlassMaps.key), this.shown?.key]); }

    /** Each step of an animation: the maps of the shape on its way nearest to where the island is,
     *  stretched to it. If none is ready that fits it (a way it never went), the glass goes flat
     *  for that moment rather than bending through maps stretched far (their rim would show inside
     *  it); the light on its rim stays (CSS). Once the island stops, maps drawn for the shape it
     *  ended in (hiding from the cursor: against the edge, other corners). */
    follow() {
      const el = this.notch.el, w = el.offsetWidth, h = el.offsetHeight;
      if (!w || !h) return;
      this.map.setAttribute('width', this.layer.offsetWidth);
      this.map.setAttribute('height', this.layer.offsetHeight);
      el.style.setProperty('--glass-band', `${(glassBezel(w, h, this.L) * 0.32).toFixed(1)}px`); // the reflection along the bezel (notch.css)
      const off = (m) => Math.max(Math.abs(Math.log(w / m.w)), Math.abs(Math.log(h / m.h)));
      let best = this.shown && off(this.shown) < 0.02 ? this.shown : null; // still the one: no swap
      if (!best) {
        for (const s of this.path) {
          const m = this.store.ready.get(GlassMaps.key(s));
          if (m && (!best || off(m) < off(best))) best = m;
        }
        if (this.shown && (!best || off(this.shown) < off(best))) best = this.shown;
      }
      const fits = best && w <= best.w * FIT && h <= best.h * FIT;
      if (fits && best !== this.shown) this.show(best);
      this.bendTo(fits ? 1 : 0, fits ? 180 : 0); // maps that don't fit bend it wrong: flat at once
      clearTimeout(this.settleT);
      this.settleT = setTimeout(() => this.settle(), 160);
    }

    settle() {
      const el = this.notch.el;
      const shape = this.now(el.classList.contains('dodged') ? islandEdge() : null);
      if (!shape) return;
      this.path = [shape];
      this.keepPath();
      this.store.request(shape).then((maps) => { if (this.path[0] === shape) this.show(maps); });
    }

    /** Puts maps in the filter (decoded: no gap), bent as far as it is now. */
    show(maps) {
      if (maps === this.shown) return;
      this.shown = maps;
      this.store.keep.add(maps.key);
      this.map.setAttribute('href', maps.disp);
      this.bend();
    }

    bend() {
      const s = (this.shown?.scale || 0) * this.k;
      this.bends.forEach((b, i) => b.setAttribute('scale', (s * (1 + i * this.L.dispersion)).toFixed(1)));
    }

    /** Eases the bend to k: going flat while no maps fit, back once some do. */
    bendTo(k, ms = 180) {
      if (this.kTo === k) return; // on its way already
      this.kTo = k;
      cancelAnimationFrame(this.tween);
      if (!ms) { this.k = k; return this.bend(); }
      const k0 = this.k, t0 = performance.now();
      const step = (now) => {
        const u = Math.min(1, (now - t0) / ms);
        this.k = k0 + (k - k0) * (1 - (1 - u) ** 3);
        this.bend();
        if (u < 1) this.tween = requestAnimationFrame(step);
      };
      this.tween = requestAnimationFrame(step);
    }

    // The ways the island goes (from a shape to another) are remembered, per kind of glass, and the
    // maps for them drawn again a little after it starts: from then on, it bends right all along.
    remember(a, b) {
      if (a.w * a.h > b.w * b.h) [a, b] = [b, a]; // either way, the same shapes (glassPath)
      try {
        const name = `glass-ways-${this.level}`, key = `${GlassMaps.key(a)}>${GlassMaps.key(b)}`;
        const list = (JSON.parse(localStorage.getItem(name)) || []).filter((x) => `${GlassMaps.key(x[0])}>${GlassMaps.key(x[1])}` !== key);
        list.unshift([a, b]);
        localStorage.setItem(name, JSON.stringify(list.slice(0, 6)));
      } catch { /* no storage: nothing remembered */ }
    }

    async prewarm() {
      let list = [];
      try { list = JSON.parse(localStorage.getItem(`glass-ways-${this.level}`)) || []; } catch { /* nothing remembered */ }
      for (const [a, b] of list) {
        for (const s of glassPath(a, b)) await this.store.request(s); // one at a time: what the island asks for meanwhile waits for one at most
      }
    }

    /** What's under the island (engine): RGBA, pw×ph pixels for x, y, w, h (CSS pixels of the window),
     *  and its average lightness. */
    frame(f) {
      const c = this.canvas;
      if (!drawCopy(c, this.ctx, f)) return;
      // Placed from the island's fixed point: its edge on one axis; along the edge, the point at
      // "along" of its length, which stays put while it changes size (notch.css). So the copy stays
      // in place between two copies while the island grows or shrinks.
      const r = this.notch.el.getBoundingClientRect();
      const edge = islandEdge(), a = islandAlong(), P = GLASS_PAD;
      const across = (pos, anchor) => `calc(${pos - anchor + P}px + ${a} * (100% - ${2 * P}px))`;
      const side = edge === 'left' || edge === 'right';
      Object.assign(c.style, {
        width: `${f.w}px`,
        height: `${f.h}px`,
        left: side ? (edge === 'left' ? `${f.x - (r.left - P)}px` : '') : across(f.x, a * innerWidth),
        right: edge === 'right' ? `${r.right + P - (f.x + f.w)}px` : '',
        top: side ? across(f.y, a * innerHeight) : edge === 'top' ? `${f.y - (r.top - P)}px` : '',
        bottom: edge === 'bottom' ? `${r.bottom + P - (f.y + f.h)}px` : '',
      });
      // A darker tint over light backgrounds: the white text stays readable.
      const t = Math.min(1, Math.max(0, (f.luma - 0.3) / 0.55));
      this.layer.style.setProperty('--glass-dim', (this.L.dim[0] + this.L.dim[1] * t * t * (3 - 2 * t)).toFixed(3));
    }
  }

  // --- Eyes of the hidden island ----------------------------------------------------------
  // While the island hides from a slow cursor, two small eyes in what's left of it keep watch:
  // quick glances at the cursor, a blink now and then, a look elsewhere before checking back.
  // If the cursor stays close long enough, the island grows tall and the eyes come alive: they
  // look around as if wondering where they are, circle, sneak up next to the cursor a few hops at
  // a time (never right under it), stare at it, doze off when nothing happens (Zzz; a slow cursor
  // doesn't wake them, a click does), jump away when it gets too close, and show moods with their
  // brows. The grown island catches the mouse, so it can be clicked (poked).
  const rand = (min, max) => min + Math.random() * (max - min);
  const pick = (list) => list[Math.floor(Math.random() * list.length)];
  const clamp = (v, max) => Math.max(-max, Math.min(max, v));

  class Eyes {
    constructor(notch) {
      this.el = document.createElement('div');
      this.el.className = 'notch-eyes';
      this.el.innerHTML = '<span class="eye l"><b></b><i></i></span><span class="eye r"><b></b><i></i></span><span class="mouth"></span>'
        + '<div class="stars"><span>✦</span><span>✧</span><span>✦</span></div>' // circle while dizzy
        + '<span class="hat"></span><span class="ask">🍪</span>'; // Kys's accessory; asking for food
      this.stars = this.el.querySelector('.stars');
      notch.appendChild(this.el);
      this.notch = notch;
      // Thrown out of the grown island, these same eyes fly in a drop of island: they move to a
      // flyer above everything, and the drop is drawn in a gooey layer below the island, next to a
      // copy of the island's shape, so it stretches out of the island and merges back into it.
      this.flyer = document.createElement('div');
      this.flyer.className = 'eye-flyer';
      this.goo = document.createElement('div');
      this.goo.className = 'eye-goo';
      this.goo.innerHTML = '<div class="goo-island"></div><div class="goo-drop"></div>';
      document.body.append(this.goo, this.flyer);
      [this.gooIsland, this.gooDrop] = this.goo.children;
      if (!document.getElementById('kysland-goo')) {
        document.body.insertAdjacentHTML('beforeend', '<svg width="0" height="0" style="position:absolute" aria-hidden="true">'
          + '<filter id="kysland-goo"><feGaussianBlur in="SourceGraphic" stdDeviation="6"/>'
          + '<feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 20 -8"/></filter></svg>');
      }
      this.flight = null;
      this.cursor = null;
      this.cursorAt = 0; // last time the cursor moved
      this.trail = []; // recent cursor positions, to tell a slow sneak from a real move
      this.pokes = [];
      this.elsewhere = false;
      this.roaming = false;
    }

    /** `roamAfter`: seconds before the eyes start roaming (0: never). */
    start(roamAfter = 0) {
      this.stop();
      this.openT = setTimeout(() => this.el.classList.add('opened'), 700); // don't open again when coming back in
      if (roamAfter > 0) this.roamT = setTimeout(() => this.roam(), roamAfter * 1000);
      const blink = () => {
        if (!this.asleep() && !this.eating()) {
          this.el.classList.add('blink');
          setTimeout(() => this.el.classList.remove('blink'), 110);
        }
        this.blinkT = setTimeout(blink, rand(2200, 5000));
      };
      const glance = () => {
        if (this.asleep()) {
          this.glanceT = setTimeout(glance, rand(3000, 7000));
          return;
        }
        const c = this.center();
        this.elsewhere = true;
        this.aim(c.x + (Math.random() < 0.5 ? -1 : 1) * rand(30, 70), c.y + rand(-10, 30));
        this.backT = setTimeout(() => {
          this.elsewhere = false;
          if (this.cursor && !this.roaming) this.aim(this.cursor.x, this.cursor.y);
        }, rand(260, 480));
        this.glanceT = setTimeout(glance, rand(3000, 7000));
      };
      this.blinkT = setTimeout(blink, rand(1200, 3000));
      this.glanceT = setTimeout(glance, rand(2500, 5000));
    }

    stop() {
      for (const timer of [this.blinkT, this.glanceT, this.backT, this.roamT, this.growT, this.moodT, this.shakeT, this.openT]) clearTimeout(timer);
      cancelAnimationFrame(this.raf);
      cancelAnimationFrame(this.wobbleRaf);
      this.dizzyUntil = 0;
      this.spin = 0;
      this.spinAngle = null;
      this.setMove(null);
      this.flight = null;
      if (this.free) {
        cancelAnimationFrame(this.freeRaf);
        this.free.move?.end?.();
        this.free = null;
        this.flyer.classList.remove('free', 'held', 'pill');
      }
      if (this.el.parentElement !== this.notch) this.notch.appendChild(this.el); // was flying
      this.goo.classList.remove('on');
      this.el.classList.remove('shake', 'opened', 'dizzy');
      this.elsewhere = false;
      this.roaming = false;
      this.notch.classList.remove('roaming');
      this.setMood('neutral');
      this.el.style.setProperty('--ex', '0px');
      this.el.style.setProperty('--ey', '0px');
    }

    asleep() { return (this.free ? this.free.move : this.move)?.kind === 'doze'; }

    eating() { return performance.now() < (this.eatingUntil || 0); }

    /**
     * Shows a mood (brows, lids); back to neutral after `ms`, or on to `then` = [mood, ms]. While it
     * eats, it stays happy: the last mood asked for waits until it's done.
     */
    setMood(mood, ms = 0, then = null) {
      if (this.eating()) {
        this.afterMeal = [mood, ms, then];
        return;
      }
      clearTimeout(this.moodT);
      if (mood === 'neutral' && this.sad) mood = 'sad'; // Kys starving or miserable
      this.el.dataset.mood = mood;
      if (ms) this.moodT = setTimeout(() => (then ? this.setMood(...then) : this.setMood('neutral')), ms);
    }

    /** Kys's state (kys.rs): what it wears, whether it's hungry or down. */
    setKys(k) {
      this.el.dataset.wear = k.wearing || '';
      this.el.classList.toggle('hungry', k.food < 30);
      const sad = k.food < 10 || k.joy < 15;
      if (sad === this.sad) return;
      this.sad = sad;
      if (['neutral', 'sad'].includes(this.el.dataset.mood)) this.setMood('neutral');
    }

    /** Eating: a few chomps, then happy. */
    munch() {
      mouthChew(this.el, false);
      this.eatingUntil = 0;
      this.setMood('happy');
      this.eatingUntil = performance.now() + MEAL;
      this.afterMeal = ['happy', 900]; // a bit more, unless something else came up meanwhile
      clearTimeout(this.mealT);
      this.mealT = setTimeout(() => {
        this.eatingUntil = 0;
        this.setMood(...this.afterMeal);
      }, MEAL);
    }

    look(x, y) {
      const now = performance.now();
      if (!this.cursor || Math.hypot(x - this.cursor.x, y - this.cursor.y) > 1) this.cursorAt = now;
      this.cursor = { x, y };
      this.trail.push({ t: now, x, y });
      while (this.trail.length && now - this.trail[0].t > 400) this.trail.shift();
      if (!this.flight) this.spinCheck(x, y, now);
      // While roaming, the animation loop decides where to look; dizzy, the eyes roll.
      if (!this.elsewhere && !this.busy && !this.roaming && !this.free && !this.isDizzy(now)) this.aim(x, y); // busy: watching the ball
    }

    // --- Dizzy: the cursor circling around the eyes -------------------------------------------
    /** Sums how far the cursor turns around the eyes, fading over ~1.6 s: about a turn per second
     *  for two seconds makes them dizzy. Too close (on them) or too far doesn't count. */
    spinCheck(x, y, now) {
      const c = this.center();
      const dx = x - c.x, dy = y - c.y, r = Math.hypot(dx, dy);
      const dt = this.spinAt ? (now - this.spinAt) / 1000 : 0;
      this.spinAt = now;
      this.spin = (this.spin || 0) * Math.exp(-dt / 1.6);
      if (r < 16 || r > 260) { this.spinAngle = null; return; }
      const a = Math.atan2(dy, dx);
      if (this.spinAngle != null) {
        let d = a - this.spinAngle;
        if (d > Math.PI) d -= 2 * Math.PI;
        else if (d < -Math.PI) d += 2 * Math.PI;
        this.spin += d;
      }
      this.spinAngle = a;
      if (Math.abs(this.spin) > 8) this.dizzy(now);
    }

    isDizzy(now) { return now < (this.dizzyUntil || 0); }

    dizzy(now) {
      const already = this.isDizzy(now);
      this.dizzyUntil = now + 2200; // as long as the circling goes on
      if (already) return;
      api.kys.earn('dizzy');
      this.spinDir = Math.sign(this.spin) || 1;
      this.setMood('dizzy');
      this.el.classList.add('dizzy');
      if (this.free) {
        // Sways where it floats (its loop rolls the eyes).
        const base = { ...this.free.pos };
        this.free.move?.end?.();
        this.free.move = { kind: 'dizzy', pull: 3, until: Infinity, target: (t) => ({ x: base.x + Math.sin(t / 260) * 8, y: base.y + Math.sin(t / 370) * 4 }) };
        return;
      }
      if (this.roaming) {
        // Sways on the spot (the loop rolls the eyes).
        const base = { ...this.pos };
        this.setMove({ kind: 'dizzy', pull: 3, until: Infinity, target: (t) => ({ x: base.x + Math.sin(t / 260) * 8, y: base.y + Math.sin(t / 370) * 4 }) });
        return;
      }
      const step = (t) => {
        if (this.roaming || !this.dizzyUntil) return; // the roaming loop took over, or stopped
        if (!this.isDizzy(t)) return this.recover();
        this.roll(t);
        this.wobbleRaf = requestAnimationFrame(step);
      };
      this.wobbleRaf = requestAnimationFrame(step);
    }

    /** Rolling eyes, turning the way the cursor went round. */
    roll(t) {
      const big = this.roaming || this.free; // the big eyes
      const standing = !big && isSide(); // the thin strip stands up on a side of the screen
      const [gx, gy] = big ? [5, 4] : standing ? [1.5, 3] : [3, 1.5];
      const a = (t / 90) * this.spinDir;
      this.el.style.setProperty('--gx', `${(Math.cos(a) * gx).toFixed(2)}px`);
      this.el.style.setProperty('--gy', `${(Math.sin(a) * gy).toFixed(2)}px`);
      // Stars circling: off the thin strip on the screen's side (past it is the screen edge), above
      // the eyes on the grown island, or below them when they're up against its top.
      const [rx, ry] = big ? [30, 7] : standing ? [5, 34] : [34, 5];
      const [ix, iy] = inward();
      const cx = big ? 0 : ix * 13;
      const cy = this.free ? -26 : !this.roaming ? iy * 13 : this.pos.y < -20 ? 26 : -26;
      [...this.stars.children].forEach((star, i) => {
        const b = (t / 240) * this.spinDir + (i * 2 * Math.PI) / 3;
        const depth = (Math.sin(b) + 1) / 2; // 1: in front, 0: behind
        star.style.setProperty('--sx', `${(cx + Math.cos(b) * rx).toFixed(1)}px`);
        star.style.setProperty('--sy', `${(cy + Math.sin(b) * ry).toFixed(1)}px`);
        star.style.setProperty('--ss', (0.6 + depth * 0.5).toFixed(2));
        star.style.setProperty('--so', (0.45 + depth * 0.55).toFixed(2));
      });
    }

    /** The circling stopped: eyes shut, shaking its head, a bit cross. */
    recover() {
      this.dizzyUntil = 0;
      this.el.classList.remove('dizzy');
      this.spin = 0;
      if (this.move?.kind === 'dizzy') this.setMove(null);
      if (this.free?.move?.kind === 'dizzy') this.free.move = null;
      this.el.classList.remove('shake');
      void this.el.offsetWidth;
      this.el.classList.add('shake');
      clearTimeout(this.shakeT);
      this.shakeT = setTimeout(() => this.el.classList.remove('shake'), 950);
      this.setMood('dazed', 900, ['grumpy', 1400]);
    }

    center() {
      const r = this.el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }

    aim(x, y) {
      const c = this.center();
      const dx = x - c.x, dy = y - c.y;
      const len = Math.hypot(dx, dy) || 1;
      const k = Math.min(1, len / 40); // a close cursor doesn't pull the eyes all the way
      const gx = (dx / len) * k, gy = (dy / len) * k;
      const big = this.roaming || this.free;
      // Bigger eyes, more room; on a side, the thin strip stands up (its eyes one above the other).
      const standing = !big && isSide();
      const [rx, ry] = big ? [6, 5] : standing ? [2, 4] : [4, 2];
      const s = this.el.style;
      s.setProperty('--gx', `${(gx * rx).toFixed(2)}px`);
      s.setProperty('--gy', `${(gy * ry).toFixed(2)}px`);
      // The eye on the far side looks a bit smaller, as if the head turned.
      const turn = standing ? gy : gx;
      s.setProperty('--sl', (1 - Math.max(0, turn) * 0.18).toFixed(3));
      s.setProperty('--sr', (1 + Math.min(0, turn) * 0.18).toFixed(3));
    }

    // --- Roaming: positions are offsets from the island's center, in CSS pixels. ---
    roam() {
      this.roaming = true;
      this.notch.classList.add('roaming');
      this.pos = { x: 0, y: 0 };
      this.move = null;
      this.fledAt = 0;
      this.setMood('surprised', 900, ['curious', 1600]); // "oh? where am I?"
      let last = 0;
      const tick = (now) => {
        const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
        last = now;
        const r = this.notch.getBoundingClientRect();
        const mid = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        const box = { x: Math.max(0, r.width / 2 - 30), y: Math.max(0, r.height / 2 - 20) }; // room for the pair
        const c = this.cursor && { x: this.cursor.x - mid.x, y: this.cursor.y - mid.y };
        const fresh = now - this.cursorAt < 400;
        this.lastBox = box;
        this.lastC = c;
        if (this.flight) {
          this.fly(now, dt, r, mid, box);
          this.raf = requestAnimationFrame(tick);
          return;
        }
        const asleep = this.move?.kind === 'doze';
        // Cursor right on the eyes: they jump away (not too often, and not in their sleep). Too close
        // to the edge in that direction, the jump throws them out of the island.
        if (this.dizzyUntil && !this.isDizzy(now)) this.recover();
        const dizzy = this.isDizzy(now);
        if (c && fresh && !asleep && !dizzy && now - this.fledAt > 1800 && Math.hypot(c.x - this.pos.x, c.y - this.pos.y) < 28) {
          this.fledAt = now;
          const len = Math.hypot(this.pos.x - c.x, this.pos.y - c.y) || 1;
          const dir = { x: (this.pos.x - c.x) / len, y: (this.pos.y - c.y) / len };
          const reach = { x: this.pos.x + dir.x * box.x, y: this.pos.y + dir.y * box.y };
          // Out along the edge or into the screen, not toward the screen edge (the island hangs from it).
          const [ix, iy] = inward();
          const out = ix
            ? Math.abs(reach.y) > box.y * 1.25 || reach.x * ix > box.x * 1.25
            : Math.abs(reach.x) > box.x * 1.25 || reach.y * iy > box.y * 1.25;
          if (out && now - (this.ejectedAt || 0) > 6000) this.eject(now, dir);
          else this.setMove(this.flee(now, c, box));
        }
        if (this.flight) {
          this.raf = requestAnimationFrame(tick);
          return;
        }
        // Asleep, a cursor sneaking right up to it (10 to 20 px from the eyes): the eye on that side
        // opens a crack, and watches it.
        const side = asleep && c && Math.hypot(Math.max(0, Math.abs(c.x - this.pos.x) - 20), Math.max(0, Math.abs(c.y - this.pos.y) - 9)) < 18
          ? (c.x < this.pos.x ? 'l' : 'r') : null;
        this.el.classList.toggle('peek-l', side === 'l');
        this.el.classList.toggle('peek-r', side === 'r');
        this.cracked = side;
        // Woken up by a real move (sneaking up slowly doesn't wake them).
        if (asleep && this.travel() > 45) {
          this.setMood('surprised', 700, ['grumpy', 1400]);
          this.setMove(null);
        }
        if (!this.move || now > this.move.until) this.setMove(this.nextMove(now, c, box));
        const target = this.move.target(now, c, box);
        const k = 1 - Math.exp(-dt * this.move.pull); // eased chase of the target
        this.pos.x = clamp(this.pos.x + (target.x - this.pos.x) * k, box.x);
        this.pos.y = clamp(this.pos.y + (target.y - this.pos.y) * k, box.y);
        const breath = Math.sin(now / 700) * 1.2;
        this.el.style.setProperty('--ex', `${this.pos.x.toFixed(1)}px`);
        this.el.style.setProperty('--ey', `${(this.pos.y + breath).toFixed(1)}px`);
        if (dizzy) {
          this.roll(now);
        } else if (!this.elsewhere && !this.busy) {
          const spot = this.move.look?.(now); // somewhere else than the cursor
          if (spot) this.aim(mid.x + spot.x, mid.y + spot.y);
          else if (this.cursor) this.aim(this.cursor.x, this.cursor.y);
        }
        this.raf = requestAnimationFrame(tick);
      };
      this.growT = setTimeout(() => { this.raf = requestAnimationFrame(tick); }, 450); // once the island has grown
    }

    /** Replaces the current behavior (letting the old one clean up). */
    setMove(move) {
      this.move?.end?.();
      this.move = move;
    }

    /** Distance the cursor covered in the last 400 ms. */
    travel() {
      let d = 0;
      for (let i = 1; i < this.trail.length; i++) d += Math.hypot(this.trail[i].x - this.trail[i - 1].x, this.trail[i].y - this.trail[i - 1].y);
      return d;
    }

    /** A click on the grown island. */
    poke() {
      if (!this.roaming || this.flight) return;
      const now = performance.now();
      this.jolt();
      api.kys.earn('poke');
      if (this.move?.kind === 'doze') {
        // Woken up by a click: jumps away, startled or cross (this mood replaces the flee's own).
        this.setMove(this.lastC ? this.flee(now, this.lastC, this.lastBox) : null);
        if (Math.random() < 0.5) this.setMood('grumpy', 2800);
        else this.setMood('surprised', 900, ['grumpy', 1800]);
        return;
      }
      this.pokes = this.pokes.filter((t) => now - t < 2500).concat(now);
      if (this.pokes.length >= 3) this.setMood('grumpy', 2200); // enough!
      else this.setMood('surprised', 450, ['happy', 1600]);
    }

    jolt() {
      this.el.classList.remove('jolt');
      void this.el.offsetWidth; // restart the animation
      this.el.classList.add('jolt');
    }

    // Thrown out of the island: a drop of island flying off, then pulled back like by a gravity well.
    // It circles around the island on the screen's side (never past the screen edge it hangs from),
    // a little closer as it goes, spinning, then gets sucked back in on the other side. Screen
    // positions, CSS px.
    eject(now, dir) {
      const r = this.notch.getBoundingClientRect();
      const mid = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      const from = this.center();
      // Angles worked out as if the island hung from the top (into the screen = down), then turned back.
      const [ix, iy] = inward();
      const turn = Math.atan2(iy, ix) - Math.PI / 2;
      let a0 = Math.atan2(from.y - mid.y + dir.y * 40, from.x - mid.x + dir.x * 40) - turn;
      a0 = Math.atan2(Math.sin(a0), Math.cos(a0));
      let end;
      if (Math.cos(a0) >= 0) {
        end = Math.PI + rand(0, 0.35); // out on the right: around the bottom to the left
      } else {
        if (a0 < 0) a0 += 2 * Math.PI;
        end = -rand(0, 0.35); // out on the left: around the bottom to the right
      }
      this.flight = { from, p: from, a0: a0 + turn, sweep: end - a0, orbit: rand(1.8, 2.4), since: now, spin: 0, spinDir: Math.sign(end - a0) || 1 };
      // Same eyes, same spot: they only change container.
      this.place(from, 0);
      this.shapeIsland(r);
      this.flyer.appendChild(this.el);
      this.goo.classList.add('on');
      this.splash();
      this.setMood('surprised');
    }

    /**
     * The eyes at a screen position, turned by `spin` degrees, and their drop there too, stretched
     * along its motion (`angle`, `stretch`) and jiggling (`jiggle`) like water.
     */
    place(p, spin, angle = 0, stretch = 0, jiggle = 0) {
      const x = `${p.x.toFixed(1)}px`, y = `${p.y.toFixed(1)}px`;
      const f = this.flyer.style, d = this.gooDrop.style;
      f.setProperty('--fx', x);
      f.setProperty('--fy', y);
      f.setProperty('--fspin', `${spin.toFixed(1)}deg`);
      d.setProperty('--fx', x);
      d.setProperty('--fy', y);
      d.setProperty('--dangle', `${angle.toFixed(1)}deg`);
      d.setProperty('--dsx', ((1 + stretch) * (1 + jiggle)).toFixed(3));
      d.setProperty('--dsy', ((1 - jiggle) / (1 + stretch)).toFixed(3));
    }

    /** Kys of glass running free (option "kys-skin", Liquid Glass theme): its pill bends the screen
     *  behind it. The engine copies the screen around it (lensFrame); the copy is laid where it was
     *  taken, in a scene that undoes the flyer's move and spin (notch.css), and seen through the
     *  pill's glass (Lens). */
    useLens(lens) {
      const holder = document.createElement('div');
      holder.className = 'kys-lens';
      holder.innerHTML = '<div class="kys-lens-scene"><canvas></canvas></div><div class="kys-lens-glass"></div>';
      this.flyer.prepend(holder);
      this.flyer.classList.add('has-lens');
      this.lensCanvas = holder.querySelector('canvas');
      this.lensCtx = this.lensCanvas.getContext('2d');
      lens.attach(holder.querySelector('.kys-lens-glass'));
    }

    /** The screen around Kys running free (engine): as Glass.frame, in CSS pixels of the window
     *  (which covers the screen meanwhile). null: forgotten (it's back home). */
    lensFrame(f) {
      const c = this.lensCanvas;
      if (!c) return;
      if (!f) { c.width = 0; return; }
      if (!drawCopy(c, this.lensCtx, f)) return;
      Object.assign(c.style, { left: `${f.x}px`, top: `${f.y}px`, width: `${f.w}px`, height: `${f.h}px` });
    }

    /** A ripple through the island (a drop leaving or coming back). */
    splash() {
      this.notch.classList.remove('splash');
      void this.notch.offsetWidth; // restart the animation
      this.notch.classList.add('splash');
    }

    /** The copy of the island the drop merges with. */
    shapeIsland(r) {
      Object.assign(this.gooIsland.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    }

    fly(now, dt, r, mid, box) {
      const f = this.flight;
      const t = (now - f.since) / 1000;
      const OUT = 0.45, BACK = 0.5;
      const ellipse = (a, k) => ({ x: mid.x + Math.cos(a) * (r.width / 2 + 46) * k, y: mid.y + Math.sin(a) * (r.height / 2 + 40) * k });
      let p, spin;
      if (t < OUT) {
        // Thrown out, slowing down.
        const u = 1 - (1 - t / OUT) ** 3;
        const to = ellipse(f.a0, 1.25);
        p = { x: f.from.x + (to.x - f.from.x) * u, y: f.from.y + (to.y - f.from.y) * u };
      } else if (t < OUT + f.orbit) {
        // Pulled around the island, a little closer as it goes.
        const u = (t - OUT) / f.orbit;
        const ease = u < 0.5 ? 2 * u * u : 1 - (-2 * u + 2) ** 2 / 2;
        p = ellipse(f.a0 + f.sweep * ease, 1.25 - 0.3 * u + Math.sin(u * Math.PI * 3) * 0.05);
      } else {
        // Sucked back in, straightening up on the way.
        const u = Math.min(1, (t - OUT - f.orbit) / BACK);
        f.spinFrom ??= f.spin;
        f.spinTo ??= Math.round(f.spin / 360) * 360;
        spin = f.spinFrom + (f.spinTo - f.spinFrom) * (1 - (1 - u) ** 2);
        const a = f.a0 + f.sweep;
        const start = ellipse(a, 0.95);
        const spot = { x: mid.x + Math.cos(a) * box.x * 0.6, y: mid.y + Math.sin(a) * box.y * 0.6 };
        p = { x: start.x + (spot.x - start.x) * u * u, y: start.y + (spot.y - start.y) * u * u };
        if (u >= 1) {
          f.p = p;
          this.place(p, 0);
          return this.land(now, mid, box);
        }
      }
      if (spin === undefined) {
        f.spin += dt * (900 - Math.min(1, t / (OUT + f.orbit)) * 650) * f.spinDir; // deg/s, slowing down
        spin = f.spin;
      }
      // Kept off the screen edge the island hangs from.
      const edge = islandEdge();
      if (edge === 'top') p.y = Math.max(22, p.y);
      else if (edge === 'bottom') p.y = Math.min(innerHeight - 22, p.y);
      else if (edge === 'left') p.x = Math.max(22, p.x);
      else p.x = Math.min(innerWidth - 22, p.x);
      // Like water: stretched along its motion, jiggling after it tears off and as it merges back.
      const vx = dt ? (p.x - f.p.x) / dt : 0, vy = dt ? (p.y - f.p.y) / dt : 0;
      const stretch = Math.min(0.4, Math.hypot(vx, vy) / 1500);
      const settle = Math.max(0, 1 - t / 0.9) + Math.max(0, 1 - (OUT + f.orbit + BACK - t) / 0.35);
      const jiggle = Math.sin(t * 24) * 0.08 * Math.min(1, settle);
      f.p = p;
      this.place(p, spin, (Math.atan2(vy, vx) * 180) / Math.PI, stretch, jiggle);
      this.shapeIsland(r);
      // Rolling eyes: completely lost.
      const e = this.el.style;
      e.setProperty('--gx', `${(Math.cos(now / 70) * 3).toFixed(2)}px`);
      e.setProperty('--gy', `${(Math.sin(now / 70) * 2.5).toFixed(2)}px`);
      if (t > 0.7 && this.el.dataset.mood === 'surprised') this.setMood('worried');
    }

    // Back in: blinks and frowns, squinting to see where it is, then curious again.
    land(now, mid, box) {
      const p = this.flight.p;
      this.flight = null;
      this.ejectedAt = now;
      // Back into the island at the very same spot (upright by now, breathing as the loop does).
      this.pos = { x: clamp(p.x - mid.x, box.x), y: clamp(p.y - mid.y, box.y) };
      this.el.style.setProperty('--ex', `${this.pos.x.toFixed(1)}px`);
      this.el.style.setProperty('--ey', `${(this.pos.y + Math.sin(now / 700) * 1.2).toFixed(1)}px`);
      this.notch.appendChild(this.el);
      this.goo.classList.remove('on');
      this.splash();
      api.kys.earn('flight');
      this.setMood('squint', 1600, ['curious', 1000]);
      for (const at of [180, 520]) {
        setTimeout(() => {
          this.el.classList.add('blink');
          setTimeout(() => this.el.classList.remove('blink'), 110);
        }, at);
      }
      const still = { ...this.pos };
      this.setMove({ kind: 'squint', pull: 3, until: now + 2600, target: () => still }); // stays put, peering at the cursor
    }

    // --- Free (option "kys-grab"): pulled out of the island by its eyes, Kys runs around the screen
    // in its drop, much like the settings' buddy, and the island is gone until it's caught (it
    // panics) and brought back to its spot. Screen positions, CSS px (the window covers the screen
    // meanwhile). Far from the island it's a plain pill; near it, the gooey drop again.

    /** Pulled out: the eyes leave the island in their drop, held by the pointer (see `hold`).
     *  `from`: the island's rect at that moment. */
    pullOut(from) {
      for (const timer of [this.glanceT, this.backT, this.roamT, this.growT]) clearTimeout(timer);
      cancelAnimationFrame(this.raf);
      cancelAnimationFrame(this.wobbleRaf);
      this.setMove(null);
      this.roaming = false;
      this.notch.classList.remove('roaming');
      this.flight = null;
      this.dizzyUntil = 0;
      this.el.classList.remove('dizzy');
      const at = this.center();
      // panic: held and panicking (pulled out, caught); caught: caught while free (credits once home).
      this.free = { pos: at, held: at, from, since: performance.now(), move: null, fledAt: 0, left: false, panic: true, caught: false };
      this.place(at, 0);
      this.shapeIsland(from);
      this.gooIsland.classList.remove('gone');
      this.flyer.appendChild(this.el);
      this.flyer.classList.add('free', 'held');
      this.goo.classList.add('on');
      this.splash();
      this.setMood('panic');
      let last = 0;
      const tick = (now) => {
        if (!this.free) return;
        const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
        last = now;
        this.freeStep(now, dt);
        this.freeRaf = requestAnimationFrame(tick);
      };
      this.freeRaf = requestAnimationFrame(tick);
    }

    /** Where the island goes back: its place, even while it's gone (see .kys-away). */
    homeSpot() {
      const r = this.notch.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, rect: r };
    }

    /** Held by the pointer at `p` (null: let go). */
    hold(p) { if (this.free) this.free.held = p; }

    /** Caught while free: it panics, wriggling in the pointer's grip. */
    grab(e) {
      const F = this.free;
      if (!F || F.homing || e.button !== 0) return;
      e.preventDefault();
      this.flyer.setPointerCapture(e.pointerId);
      F.held = { x: e.clientX, y: e.clientY };
      F.caught = true;
      F.panic = true;
      // Caught while dizzy: no time for that, it panics.
      this.dizzyUntil = 0;
      this.spin = 0;
      this.el.classList.remove('dizzy');
      F.move?.end?.();
      F.move = null;
      this.flyer.classList.add('held');
      this.setMood('panic');
      const move = (ev) => { if (this.free) this.free.held = { x: ev.clientX, y: ev.clientY }; };
      const up = (ev) => {
        this.flyer.removeEventListener('pointermove', move);
        this.flyer.removeEventListener('pointerup', up);
        this.flyer.removeEventListener('pointercancel', up);
        this.letGo({ x: ev.clientX, y: ev.clientY });
      };
      this.flyer.addEventListener('pointermove', move);
      this.flyer.addEventListener('pointerup', up);
      this.flyer.addEventListener('pointercancel', up);
    }

    /** Let go at `p`: brought back to its spot, in it goes (the island forms again); anywhere else,
     *  it runs off, cross. Let go before it even left the island: back in. */
    letGo(p) {
      const F = this.free;
      if (!F) return;
      F.held = null;
      F.panic = false;
      this.flyer.classList.remove('held');
      const home = this.homeSpot();
      if (!F.left || Math.hypot(p.x - home.x, p.y - home.y) < 150) {
        F.homing = true;
        this.setMood(F.left ? 'happy' : 'neutral');
        return;
      }
      F.move = this.freeFlee(performance.now(), p);
      this.setMood('surprised', 600, ['grumpy', 1800]);
    }

    freeStep(now, dt) {
      const F = this.free, c = this.cursor;
      const home = this.homeSpot();
      let target, pull;
      if (F.held) {
        target = F.held;
        pull = 16;
      } else if (F.homing) {
        target = home;
        pull = 8;
      } else if (this.offered && c) {
        // Something held out to it (from the settings): it comes over, stopping a little short
        // (the last bit is yours), and doesn't run off meanwhile.
        const d = Math.hypot(c.x - F.pos.x, c.y - F.pos.y);
        target = d > 80 ? { x: c.x + ((F.pos.x - c.x) / d) * 80, y: c.y + ((F.pos.y - c.y) / d) * 80 } : F.pos;
        pull = 4;
        if (this.offered === 'food') mouthOpen(this.el, Math.max(0, Math.min(1, 1 - (Math.hypot(c.x - F.pos.x, c.y - F.pos.y - 10) - 25) / 110)));
      } else {
        const asleep = F.move?.kind === 'doze';
        // A cursor rushing onto it scares it off; one coming slowly can catch it.
        if (c && now - this.cursorAt < 300 && !asleep && !this.isDizzy(now) && now - F.fledAt > 1500
            && Math.hypot(c.x - F.pos.x, c.y - F.pos.y) < 80 && this.travel() > 110) {
          F.fledAt = now;
          F.move?.end?.();
          F.move = this.freeFlee(now, c);
          this.setMood('surprised', 500, ['suspicious', 1600]);
        }
        if (asleep && this.travel() > 45) {
          F.move.end?.();
          F.move = null;
          this.setMood('surprised', 700, ['grumpy', 1400]);
        }
        if (!F.move || now > F.move.until) {
          F.move?.end?.();
          F.move = this.freeNext(now);
        }
        target = F.move.target(now);
        pull = F.move.pull;
      }
      const W = innerWidth, H = innerHeight;
      const k = 1 - Math.exp(-dt * pull);
      const edge = F.held || F.homing ? 0 : 1; // on its own, it keeps off the screen's edges
      const p = {
        x: Math.max(36 * edge, Math.min(W - 36 * edge, F.pos.x + (target.x - F.pos.x) * k)),
        y: Math.max(26 * edge, Math.min(H - 26 * edge, F.pos.y + (target.y - F.pos.y) * k)),
      };
      const vx = dt ? (p.x - F.pos.x) / dt : 0, vy = dt ? (p.y - F.pos.y) / dt : 0;
      F.pos = p;
      const toHome = Math.hypot(p.x - home.x, p.y - home.y);
      if (toHome > 110) F.left = true;
      // Home at last: in it goes.
      if (F.homing && toHome < 6) return this.freeDone();
      // The island shows where it goes back (from the start of the pull until it's away, then when
      // it's carried near, or on its way in): drawn in the goo, so the drop merges with it.
      const near = !F.left || F.homing || (F.held && toHome < 170);
      this.shapeIsland(F.left ? home.rect : F.from);
      this.gooIsland.classList.toggle('gone', !near);
      this.goo.classList.toggle('on', near || toHome < 260);
      this.flyer.classList.toggle('pill', !this.goo.classList.contains('on'));
      // Wriggling when held; a slow breath otherwise.
      const wriggle = F.held && F.panic ? Math.sin(now / 38) * 9 : 0;
      const breath = F.held || F.homing ? 0 : Math.sin(now / 800) * 1.5;
      const speed = Math.hypot(vx, vy);
      this.place({ x: p.x, y: p.y + breath }, wriggle, (Math.atan2(vy, vx) * 180) / Math.PI, Math.min(0.35, speed / 1800),
        F.held && F.panic ? Math.sin(now / 33) * 0.06 : 0);
      // Asleep, a cursor sneaking right up to it: the eye on that side opens a crack.
      const asleep = F.move?.kind === 'doze';
      const side = asleep && c && Math.hypot(Math.max(0, Math.abs(c.x - p.x) - 32), Math.max(0, Math.abs(c.y - p.y) - 20)) < 18
        ? (c.x < p.x ? 'l' : 'r') : null;
      this.el.classList.toggle('peek-l', side === 'l');
      this.el.classList.toggle('peek-r', side === 'r');
      F.cracked = side;
      if (this.dizzyUntil && !this.isDizzy(now)) this.recover(); // the circling stopped: stars gone, a shake of the head
      if (this.isDizzy(now)) return this.roll(now);
      if (F.held && F.panic) {
        // Panicking: eyes darting everywhere.
        if (!F.dartAt || now > F.dartAt) {
          F.dart = { x: p.x + rand(-80, 80), y: p.y + rand(-50, 50) };
          F.dartAt = now + rand(80, 200);
        }
        return this.aim(F.dart.x, F.dart.y);
      }
      if (this.elsewhere || this.busy) return;
      const spot = F.held || F.homing ? home : this.offered ? c : F.move?.look?.(now) ?? c;
      if (spot) this.aim(spot.x, spot.y);
    }

    /** Where its mouth is, running free. */
    mouthAt() { return this.free && { x: this.free.pos.x, y: this.free.pos.y + 10 }; }

    /** Back in the island: the same eyes, at its middle; the page puts the island back (onHome). */
    freeDone() {
      const F = this.free;
      cancelAnimationFrame(this.freeRaf);
      F.move?.end?.();
      this.free = null;
      this.flyer.classList.remove('free', 'held', 'pill');
      this.el.classList.remove('peek-l', 'peek-r');
      this.el.style.setProperty('--ex', '0px');
      this.el.style.setProperty('--ey', '0px');
      this.notch.appendChild(this.el);
      this.goo.classList.remove('on');
      this.gooIsland.classList.remove('gone');
      this.splash();
      this.onHome?.(F);
    }

    freeNext(now) {
      const c = this.cursor, F = this.free;
      // Left alone for a long while: it goes back on its own (sleepy by then).
      if (now - F.since > 240000 && now - this.cursorAt > 12000) {
        F.homing = true;
        this.setMood('sleepy');
        return { kind: 'home', pull: 0, until: Infinity, target: () => F.pos };
      }
      if (c && now - this.cursorAt > 12000) return this.freeDoze(now);
      const roll = Math.random();
      if (roll < 0.06) return this.freeSixSeven(now);
      if (c && roll < 0.36) return this.freeApproach(now, c);
      if (roll < 0.72) return this.freeWander(now);
      return this.freeWatch(now);
    }

    // Comes next to the cursor (beside it, never onto it), in two or three hops.
    freeApproach(now, c) {
      const F = this.free;
      const side = Math.sign(F.pos.x - c.x) || pick([-1, 1]);
      const hops = Math.round(rand(2, 3));
      const from = { ...F.pos }, hopMs = rand(420, 650), gap = rand(62, 76);
      this.setMood(pick(['curious', 'neutral', 'happy']), hops * hopMs + 600);
      return {
        kind: 'approach', pull: 7, until: now + hops * hopMs + rand(900, 1600),
        target: (t) => {
          const cur = this.cursor || c;
          const to = { x: cur.x + side * gap, y: cur.y + 8 };
          const u = Math.min(1, Math.ceil((t - now) / hopMs) / hops);
          return { x: from.x + (to.x - from.x) * u, y: from.y + (to.y - from.y) * u };
        },
      };
    }

    // Floats somewhere on the screen, sometimes looking around.
    freeWander(now) {
      const spot = { x: rand(90, innerWidth - 90), y: rand(90, innerHeight - 90) };
      const glance = Math.random() < 0.5 && { x: spot.x + pick([-1, 1]) * rand(80, 200), y: spot.y + rand(-60, 80) };
      if (Math.random() < 0.3) this.setMood('curious', 2000);
      return { kind: 'wander', pull: 1.6, until: now + rand(2600, 4600), target: () => spot, look: glance ? () => glance : null };
    }

    // Stays put and watches the cursor.
    freeWatch(now) {
      const base = { ...this.free.pos };
      if (Math.random() < 0.4) this.setMood(pick(['suspicious', 'curious']), 2200);
      return { kind: 'watch', pull: 3, until: now + rand(2000, 3500), target: () => base };
    }

    // Nothing moving for a while: falls asleep, z's floating up (until a real move).
    freeDoze(now) {
      this.setMood('sleepy');
      const base = { x: this.free.pos.x, y: this.free.pos.y + 8 };
      let n = 0;
      const snore = () => {
        const z = document.createElement('span');
        z.className = 'zzz';
        z.textContent = ['z', 'Z', 'z'][n % 3];
        z.style.setProperty('--zs', ['10px', '13px', '11px'][n++ % 3]);
        z.style.setProperty('--zx', `${rand(12, 28).toFixed(0)}px`);
        z.addEventListener('animationend', () => z.remove());
        this.el.appendChild(z);
      };
      snore();
      const timer = setInterval(snore, 900);
      return {
        kind: 'doze', pull: 1, until: now + 60000,
        target: () => base,
        look: () => (this.free?.cracked ? null : { x: this.free.pos.x, y: this.free.pos.y + 80 }), // eyes down
        end: () => {
          clearInterval(timer);
          this.el.querySelectorAll('.zzz').forEach((z) => z.remove());
          this.el.classList.remove('peek-l', 'peek-r');
        },
      };
    }

    // Hops away from `c`.
    freeFlee(now, c) {
      const F = this.free;
      const len = Math.hypot(F.pos.x - c.x, F.pos.y - c.y) || 1;
      const away = {
        x: Math.max(60, Math.min(innerWidth - 60, F.pos.x + ((F.pos.x - c.x) / len) * 200)),
        y: Math.max(50, Math.min(innerHeight - 50, F.pos.y + ((F.pos.y - c.y) / len) * 140)),
      };
      return { kind: 'flee', pull: 9, until: now + 1100, target: () => away };
    }

    /** The "6 7" asked for (the chat, the volume, the clock): where it floats, unless it's busy
     *  being carried or going home. */
    sixSevenFree() {
      const F = this.free;
      if (!F || F.held || F.homing) return;
      F.move?.end?.();
      F.move = this.freeSixSeven(performance.now());
    }

    // The "6 7", where it floats.
    freeSixSeven(now) {
      const base = { ...this.free.pos };
      this.setMood('happy', SIX_SEVEN);
      sixSeven(this.el);
      return { kind: 'sixseven', pull: 4, until: now + SIX_SEVEN + 300, target: () => base };
    }

    nextMove(now, c, box) {
      if (c && now - this.cursorAt > 9000) return this.doze(now);
      const roll = Math.random();
      if (c && roll < 0.35) return this.approach(now, c, box);
      if (roll < 0.6) return this.explore(now, box);
      if (roll < 0.74) return this.circle(now, box);
      if (roll < 0.8) return this.sixSevenMove(now);
      return this.watch(now);
    }

    // The "6 7" (the meme), where it stands.
    sixSevenMove(now) {
      const base = { ...this.pos };
      this.setMood('happy', SIX_SEVEN);
      sixSeven(this.el);
      return { kind: 'sixseven', pull: 4, until: now + SIX_SEVEN + 300, target: () => base };
    }

    // Sneaks up next to the cursor (beside it, never right under it), a few hops at a time.
    approach(now, c, box) {
      let side = Math.sign(this.pos.x - c.x) || pick([-1, 1]);
      let spot = { ...this.pos }, hops = 0, hopAt = now;
      const total = Math.round(rand(2, 4));
      this.setMood(pick(['curious', 'neutral', 'suspicious']));
      return {
        kind: 'approach', pull: 8, until: now + total * 650 + rand(1400, 2600),
        target: (t, cur) => {
          if (cur && hops < total && t >= hopAt) {
            let gx = clamp(cur.x + side * rand(36, 50), box.x);
            if (Math.abs(gx - cur.x) < 26) { side = -side; gx = clamp(cur.x + side * rand(36, 50), box.x); } // no room there
            const gy = clamp(cur.y + rand(-12, 6), box.y);
            const step = hops === total - 1 ? 1 : rand(0.35, 0.55);
            spot = { x: spot.x + (gx - spot.x) * step, y: spot.y + (gy - spot.y) * step };
            hops++;
            hopAt = t + rand(420, 850);
            if (hops === total) this.setMood(pick(['happy', 'curious', 'suspicious']), 2200);
          }
          return spot;
        },
      };
    }

    // Goes somewhere, then looks left, right and up, as if wondering where it is.
    explore(now, box) {
      const spot = { x: rand(-box.x, box.x), y: rand(-box.y, box.y) };
      const arrive = now + rand(600, 900);
      const around = [{ x: spot.x - 90, y: spot.y + rand(-20, 20) }, { x: spot.x + 90, y: spot.y + rand(-20, 20) }, { x: spot.x, y: spot.y - 70 }];
      if (Math.random() < 0.3) this.setMood(pick(['curious', 'worried']), 2400);
      return {
        kind: 'explore', pull: 6, until: now + rand(2200, 3600),
        target: () => spot,
        look: (t) => (t < arrive ? null : around[Math.floor((t - arrive) / 550) % around.length]),
      };
    }

    // One or more turns along an ellipse filling the island.
    circle(now, box) {
      const f = rand(0.55, 1);
      const speed = rand(2.2, 3.6) * pick([-1, 1]); // rad/s
      const start = Math.atan2(this.pos.y / (box.y || 1), this.pos.x / (box.x || 1));
      if (Math.random() < 0.3) this.setMood('happy', 2000);
      return {
        kind: 'circle', pull: 7, until: now + rand(2600, 4800),
        target: (t) => {
          const a = start + (speed * (t - now)) / 1000;
          return { x: Math.cos(a) * box.x * f, y: Math.sin(a) * box.y * f };
        },
      };
    }

    // Stays put and stares at the cursor, leaning toward it a little.
    watch(now) {
      const base = { ...this.pos };
      this.setMood(pick(['suspicious', 'neutral', 'curious']), 2200);
      return {
        kind: 'watch', pull: 4, until: now + rand(1600, 3000),
        target: (t, cur) => (cur ? { x: base.x + clamp((cur.x - base.x) * 0.08, 6), y: base.y + clamp((cur.y - base.y) * 0.08, 4) } : base),
      };
    }

    // Nothing happening: heavy eyelids, a slow drift down, Zzz floating up (until a real move).
    doze(now) {
      this.setMood('sleepy');
      let n = 0;
      const snore = () => {
        const z = document.createElement('span');
        z.className = 'zzz';
        z.textContent = ['z', 'Z', 'z'][n % 3];
        z.style.setProperty('--zs', ['10px', '13px', '11px'][n++ % 3]);
        z.style.setProperty('--zx', `${rand(12, 28).toFixed(0)}px`);
        z.addEventListener('animationend', () => z.remove());
        this.el.appendChild(z);
      };
      snore();
      const timer = setInterval(snore, 850);
      return {
        kind: 'doze', pull: 1.2, until: now + 60000,
        target: (t, cur, box) => ({ x: 0, y: box.y * 0.5 }),
        look: () => (this.cracked ? null : { x: this.pos.x, y: this.pos.y + 60 }), // eyes down (one on the cursor, cracked)
        end: () => {
          clearInterval(timer);
          this.el.querySelectorAll('.zzz').forEach((z) => z.remove());
          this.el.classList.remove('peek-l', 'peek-r');
          this.cracked = null;
        },
      };
    }

    // Jumps to the other side, startled, then sulks a little.
    flee(now, c, box) {
      const away = {
        x: clamp(this.pos.x + (Math.sign(this.pos.x - c.x) || pick([-1, 1])) * box.x, box.x),
        y: clamp(this.pos.y + (Math.sign(this.pos.y - c.y) || 1) * box.y * 0.6, box.y),
      };
      this.setMood('surprised', 600, ['grumpy', 1800]);
      return { kind: 'flee', pull: 14, until: now + 1100, target: () => away };
    }
  }

  // --- Module ----------------------------------------------------------------------------
  TYPES.island = {
    topics: ['media', 'audio', 'battery', 'network', 'cpu', 'memory', 'notification', 'claude'],
    defaults: {
      'time-format': 'HH:mm',
      'date-format': 'ddd D MMM',
      'date-long-format': 'dddd D MMMM',
      'expand-on-hover': true,
      'hover-delay': 120,
      'collapse-delay': 350,
      'media-linger': 15, // seconds shown after a pause
      'scroll-step': 5,
      outline: 'auto',               // 'auto' (on dark backgrounds) | true | false
      along: 0.5,                    // where along its edge ("position"): 0 one end, 0.5 the middle, 1 the other
      'side-shape': 'bubble',        // at rest on a side: 'bubble' (round: the time) | 'vertical' (standing up, its text turned)
      theme: 'classic',              // 'classic' (black) | 'glass' (Liquid Glass, see Glass)
      glass: 'frosted',              // with the glass theme: 'frosted' | 'balanced' | 'crystal' (GLASS_LEVELS)
      'visible-in-captures': false,  // with the glass theme: in screenshots and recordings (its glass then sees nothing behind it)
      'glass-light': true,           // with the glass theme: a light follows the cursor over the island
      'kys-skin': 'auto',            // Kys's body: 'auto' (like the island's theme) | 'classic' (black) | 'glass'
      dodge: true,                   // hides when the cursor approaches slowly (read by the engine)
      'dodge-eyes': true,            // two little eyes watch the cursor while it's hidden
      'dodge-roam': true,            // ...and roam around a grown island if the cursor stays close
      'dodge-roam-delay': 20,        // seconds
      'auto-hide': false,            // hides while the mouse is far away or on another screen (read by the engine)
      peek: true,                    // now and then, the eyes squeeze into the resting island to check on the cursor
      'close-bounce': true,          // the island springs back a little as it closes; false: closes smoothly
      'auto-hide-distance': 300,     // px around the island where it comes back
      notifications: true,           // Windows notifications in the island
      claude: false,                 // Claude plan usage (if Claude Code is installed)
      'kys-grab': false,             // the hidden island's eyes can be pulled out: Kys runs free on the screen
      'kys-brain': 'simple',         // what Kys understands: "simple" (rules), "light" or "smart" (a local model, brain.rs)
      spotlight: true,               // Win+Space opens the island as a search bar (read by the engine)
      'spotlight-pinch': true,       // ...and four fingers pinched on the touchpad (spread: it closes)
      'spotlight-search': 'https://www.google.com/search?q=%s', // the Spotlight's web search, %s: what's typed
      'notification-duration': 6,    // seconds
      transients: { volume: true, media: true, battery: true, network: true, workspace: true },
    },

    init(m) {
      m.el.remove(); // the island lives outside the bar, stuck to the edge
      if (m.conf.monitor === 'primary' && !state.monitor.primary) return;
      const S = (m.island = {
        notch: new Notch(), eyes: null, expanded: false, transient: null, transientTimer: 0,
        data: { ...state.data }, pausedAt: 0, tint: null, tintKey: null, workspace: null, dragging: false,
        queue: [], notif: null, notifTimer: 0, claudeOn: m.conf.claude === true, unread: 0, page: 'main', history: null,
      });
      S.notch.closeBounce = m.conf['close-bounce'] !== false;
      setPlace(islandEdge(), clamp01(m.conf.along));
      const notch = S.notch.el;
      // A long press on the island (not on a button, a slider or something to drag) moves it.
      let pressT = 0, pressAt = null;
      const unpress = () => { clearTimeout(pressT); pressAt = null; };
      notch.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || S.dodged || S.kysFree || S.moving
          || e.target.closest('button, input, a, select, textarea, .n-progress, .n-bar, .k-inv, .k-talk, .n-spot')) return;
        pressAt = [e.clientX, e.clientY];
        clearTimeout(pressT);
        pressT = setTimeout(() => { pressAt = null; startEdit(m, true); }, 550); // already held: it follows at once
      });
      notch.addEventListener('pointermove', (e) => {
        if (pressAt && Math.hypot(e.clientX - pressAt[0], e.clientY - pressAt[1]) > 6) unpress();
      });
      notch.addEventListener('pointerup', unpress);
      notch.addEventListener('pointercancel', unpress);
      // A notification swiped toward the screen edge it hangs from (up, at the top) closes, like its
      // ✕. It follows the cursor that way; the other way it barely gives. Let go before it went far
      // enough (or flicked), it springs back. Dragged (any way), letting go isn't a click: it doesn't
      // open the app (S.dragged, until the next press).
      let swipe = null;
      notch.addEventListener('pointerdown', (e) => {
        swipe = null;
        S.dragged = false;
        if (e.button !== 0 || !S.notif || S.moving || !String(S.notch.key).startsWith('notif|') || e.target.closest('button')) return;
        const [ix, iy] = inward();
        // How far the cursor can go before the screen edge stops it.
        const room = ix > 0 ? e.clientX : ix < 0 ? innerWidth - e.clientX : iy > 0 ? e.clientY : innerHeight - e.clientY;
        swipe = { id: e.pointerId, x: e.clientX, y: e.clientY, ix, iy, room, on: false, out: 0, v: 0, t: e.timeStamp };
      });
      notch.addEventListener('pointermove', (e) => {
        const s = swipe;
        if (!s || e.pointerId !== s.id) return;
        const dx = e.clientX - s.x, dy = e.clientY - s.y;
        const out = -(dx * s.ix + dy * s.iy); // px toward the edge
        if (!s.on) {
          if (out <= 6) {
            if (Math.hypot(dx, dy) > 10) {
              swipe = null; // dragged another way: not a swipe
              S.dragged = true;
            }
            return;
          }
          s.on = true;
          S.dragged = true;
          unpress();
          clearTimeout(S.notifTimer); // held: it stays
          notch.setPointerCapture(e.pointerId);
        }
        const dt = e.timeStamp - s.t;
        if (dt > 0) s.v = s.v * 0.4 + ((out - s.out) / dt) * 0.6; // px/ms toward the edge
        s.out = out;
        s.t = e.timeStamp;
        const shift = out >= 0 ? out : -10 * (1 - Math.exp(out / 40));
        notch.style.transform = `translate(${(-s.ix * shift).toFixed(1)}px, ${(-s.iy * shift).toFixed(1)}px)`;
      });
      const swipeEnd = (e) => {
        const s = swipe;
        if (!s || e.pointerId !== s.id) return;
        swipe = null;
        if (!s.on) return;
        const from = notch.style.transform;
        notch.style.transform = '';
        notch.animate([{ transform: from }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.3, 1.25, .5, 1)' });
        const flick = s.v > 0.35 && e.timeStamp - s.t < 120 && s.out > 8;
        if (e.type === 'pointerup' && S.notif && (s.out >= Math.min(30, s.room * 0.5) || flick)) return showNextNotif(m); // like its ✕
        if (S.notif && !(S.hover && m.conf['expand-on-hover'])) startNotifTimer(m, 2500);
      };
      notch.addEventListener('pointerup', swipeEnd);
      notch.addEventListener('pointercancel', swipeEnd);
      api.on('island-adjust', () => startEdit(m)); // the menu, the settings: waits to be grabbed, moved or resized
      // Win+Space, four fingers pinched (option "spotlight"); spread ("close"): only closes it.
      api.on('spotlight', (p) => (p?.close ? closeSpotlight(m) : toggleSpotlight(m)));
      api.on('spotlight-apps', (list) => spotApps(m, list)); // apps installed or removed meanwhile
      // Theme "glass" (notch.css, Glass): what's under the island seen through it, and a light
      // that follows the cursor over it.
      const glass = m.conf.theme === 'glass';
      document.body.classList.toggle('theme-glass', glass);
      // Kys's skin (option "kys-skin"): its body black, or of glass; "auto": like the island (notch.css).
      const skin = m.conf['kys-skin'];
      document.body.classList.toggle('kys-skin-glass', skin === 'glass' || (skin !== 'classic' && glass));
      document.body.dataset.kysGlass = m.conf.glass || 'frosted'; // its glass: the island's kind (kys-glass.css)
      if (glass) {
        S.glass = new Glass(S.notch, m.conf.glass);
        document.body.dataset.glass = m.conf.glass || 'frosted';
        S.notch.onResize = (w, h, size) => S.glass.target(w, h, size);
        // The screen under the island, or around Kys running free (its pill's glass, Eyes.lensFrame).
        api.on('glass', (f) => (f.kys ? S.eyes.lensFrame(f) : S.glass.frame(f)));
        // The light that follows the cursor over it (option "glass-light"; notch.css hides it without).
        const light = m.conf['glass-light'] !== false;
        document.body.classList.toggle('glass-light-off', !light);
        if (light) {
          notch.addEventListener('pointermove', (e) => {
            const r = notch.getBoundingClientRect();
            notch.style.setProperty('--glass-x', `${Math.round(e.clientX - r.left)}px`);
            notch.style.setProperty('--glass-y', `${Math.round(e.clientY - r.top)}px`);
          });
        }
      }
      // Whether the cursor is over the island (the engine reports the exits the page misses).
      notch.addEventListener('mouseenter', () => { S.hover = true; });
      notch.addEventListener('mouseleave', () => { S.hover = false; });
      S.eyes = new Eyes(notch);
      // Kys of glass bends what's behind it, as the island does (glass-kit.js, Lens): its face on its
      // page (kysView); running free, its pill, through the copy of the screen around it that the
      // engine sends with the island's glass (none without: just its CSS glass).
      if (document.body.classList.contains('kys-skin-glass')) {
        S.kysLens = { face: new Lens('kys-lens-face', m.conf.glass) };
        if (glass) S.eyes.useLens(new Lens('kys-lens-pill', m.conf.glass));
      }
      notch.classList.toggle('eyes', m.conf['dodge-eyes'] !== false);
      applyWidth(m, confWidth(m));
      S.near = state.near !== false;
      applyOutline(m, state.backdropDark);
      api.kys.state().then((k) => onKysState(m, k));
      schedulePeek(m, 15, 40);
      let enterT = 0, leaveT = 0;
      if (m.conf['expand-on-hover']) {
        notch.addEventListener('mouseenter', () => {
          if (S.dodged || S.peeking || S.kysFree) return; // hidden island, Kys peeking (to be caught) or gone with it: no expanding
          clearTimeout(leaveT);
          if (S.notif) return clearTimeout(S.notifTimer); // reading the notification: pause
          enterT = setTimeout(() => setExpanded(m, true), m.conf['hover-delay']);
        });
        notch.addEventListener('mouseleave', () => {
          S.dragging = false; // a drag can't go on without the mouse
          if (S.dodged || S.typing || S.kysDragging || S.kysFree) return; // typing to Kys, giving it something: stays open
          clearTimeout(enterT);
          if (S.notif) return startNotifTimer(m, 2500);
          leaveT = setTimeout(() => setExpanded(m, false), m.conf['collapse-delay']);
        });
      }
      // Option "kys-grab": the hidden island's eyes can be pulled out (see kysGrab), and caught back.
      notch.addEventListener('pointerdown', (e) => kysGrab(m, e));
      S.eyes.flyer.addEventListener('pointerdown', (e) => { if (S.kysFree) S.eyes.grab(e); });
      S.eyes.flyer.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (S.kysFree) api.action('menu'); // the island's menu: settings, Kys's page...
      });
      S.eyes.onHome = (F) => kysHome(m, F);
      api.kys.free(false); // a page loaded again while Kys was out: the window back to its strip
      notch.addEventListener('click', (e) => {
        if (S.kysFree || S.dragged) return; // a notification swiped or dragged: not a click
        if (S.dodged) return S.eyes.poke();
        if (S.peeking && nearEyes(S, e)) return catchKys(m);
        if (S.notif) {
          // Click: opens the app (and removes the notification); ✕: just closes.
          if (!e.target.closest('.n-close')) openNotif(S.notif.data);
          return showNextNotif(m);
        }
        // Click on the date (compact notch): straight to the calendar.
        if (e.target.closest('.n-date')) return openCalendar(m);
        if (!S.expanded && !e.target.closest('button, input')) setExpanded(m, true);
      });
      notch.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (S.notif) { S.queue = []; return showNextNotif(m); } // right click: clear all
        setExpanded(m, false);
        api.action('menu');
      });
      notch.addEventListener('wheel', (e) => {
        if (S.dodged || e.target.closest('input, .n-history, .n-kys-body, .n-spot')) return; // lists scroll, not the volume
        api.action('audio', e.deltaY < 0 ? 'up' : 'down', m.conf['scroll-step']);
      }, { passive: true });
      setInterval(() => render(m), 500);
      setInterval(() => {
        const now = dayjs(), hm = now.format('HH:mm');
        if ((hm === '06:07' || hm === '18:07') && S.last67 !== now.format('YYYY-MM-DD HH:mm')) {
          S.last67 = now.format('YYYY-MM-DD HH:mm');
          kys67(m);
        }
      }, 15000);
      if (S.data.media?.thumb) updateTint(m, S.data.media);
      render(m);
    },

    onData(m, topic, data) {
      const S = m.island;
      if (!S) return;
      if (topic === 'claude') stopClaudeSpin(S);
      if (topic === 'notification') {
        if (m.conf.notifications === false) return;
        S.unread++;
        S.queue.push(data);
        if (!S.notif && !S.expanded && !S.dodged && !S.kysFree) showNextNotif(m); // hidden: shown when it comes back
        return;
      }
      const prev = S.data[topic];
      S.data[topic] = data;
      const t = m.conf.transients || {};
      if (topic === 'audio' && prev && prev.volume !== data.volume) {
        clearTimeout(S.volume67T);
        if (data.volume === 67) S.volume67T = setTimeout(() => S.data.audio?.volume === 67 && kys67(m), 2000);
      }
      if (topic === 'audio' && prev && t.volume && (prev.volume !== data.volume || prev.muted !== data.muted)) {
        pushTransient(m, volumeView(data), 1600);
      } else if (topic === 'media') {
        if (prev?.playing && !data.playing) S.pausedAt = Date.now();
        if (data.thumb && data.key !== S.tintKey) updateTint(m, data);
        if (t.media && data.has && data.playing && prev?.has && trackId(prev) !== trackId(data)) pushTransient(m, trackView(data), 3200);
      } else if (topic === 'battery' && prev && t.battery && data.present && prev.plugged !== data.plugged) {
        pushTransient(m, batteryView(data), 2600);
      } else if (topic === 'claude' && S.claudeOn && prev?.ok && data.ok) {
        // Alert on the 5 h session, or on the week when the plan has no session (Ultra).
        const key = data.session ? 'session' : 'week';
        if (data[key] && prev[key]) {
          const was = prev[key].percent, now = data[key].percent;
          if (was < 100 && now >= 100) pushTransient(m, claudeAlertView(data, key, true), 5000);
          else if (was < 80 && now >= 80) pushTransient(m, claudeAlertView(data, key, false), 4000);
        }
      } else if (topic === 'network' && prev && t.network && prev.connected !== data.connected) {
        pushTransient(m, networkView(data), 2600);
      }
      render(m);
    },

    onGlaze(m, g) {
      const S = m.island;
      if (!S || !g.connected || !(m.conf.transients || {}).workspace) return;
      const ws = myGlazeMonitor()?.workspaces.find((w) => w.focused);
      if (!ws) return;
      if (S.workspace && S.workspace !== ws.name) pushTransient(m, workspaceView(ws), 1300);
      S.workspace = ws.name;
    },

    onBackdrop(m, dark) {
      if (m.island) applyOutline(m, dark);
    },

    onDodge(m, on) {
      const S = m.island;
      if (!S || S.kysFree) return;
      if (on && S.peeking) endPeek(m);
      S.dodged = on;
      S.notch.el.classList.toggle('dodged', on);
      // Its eyes can be grabbed (option "kys-grab"): the hidden island takes the mouse.
      S.notch.el.dataset.grab = on && m.conf['kys-grab'] === true && m.conf['dodge-eyes'] !== false ? '1' : '0';
      if (on && m.conf['dodge-eyes'] !== false) S.eyes.start(m.conf['dodge-roam'] !== false ? m.conf['dodge-roam-delay'] : 0);
      else S.eyes.stop();
      if (on) {
        // Hidden: the view stays as it is (see render), without an event in progress or elements
        // in flight, which would show up outside the hidden island.
        S.notch.finishFlights();
        clearTimeout(S.transientTimer);
        S.transient = null;
      } else if (!S.notif && S.queue.length) {
        showNextNotif(m); // notifications that arrived meanwhile
      } else {
        render(m);
      }
    },

    onPresence(m, near) {
      if (!m.island) return;
      m.island.near = near;
      applyAway(m);
    },

    onKys(m, { state, gain }) {
      if (!m.island) return;
      onKysState(m, state);
      if (gain) showGain(m, gain);
    },

    onKysFeed(m, { item }) {
      if (m.island) kysEat(m, item);
    },

    onKysPlay(m) {
      if (m.island) kysPlay(m);
    },

    onKysMood(m, { mood, emote }) {
      if (!m.island) return;
      if (emote === '67') kys67(m);
      else kysFeel(m, mood);
    },

    onKysOffer(m, p) {
      if (m.island) kysOffer(m, p);
    },

    onGaze(m, x, y) {
      const S = m.island;
      if (!S) return;
      if (S.offerGhost && S.offer?.outside) moveGhost(S.offerGhost, x, y);
      if (S.peeking) watchPeek(m, x, y);
      S.eyes.look(x, y);
    },

    onMessage(m, msg) {
      if (!m.island) return;
      pushTransient(m, messageView(msg), 4500);
    },

    render() {},
    popup() { return null; },
  };

  // Thin outline so the black island stays visible over a black background.
  function applyOutline(m, dark) {
    const o = m.conf.outline;
    m.island.notch.el.classList.toggle('outlined', o === true || (o !== false && dark === true));
  }

  // Auto-hide: tucked away above the screen edge while the mouse is far, except to show something
  // (a notification, an event such as the volume), or while open or hiding from the cursor.
  function applyAway(m) {
    const S = m.island;
    const away = m.conf['auto-hide'] === true && !S.near && !S.expanded && !S.notif && !S.transient && !S.dodged && !S.moving;
    S.notch.el.classList.toggle('away', away);
  }

  /** The volume slider and its number back to the current volume. */
  function syncVolume(el, audio) {
    const input = el.querySelector('.n-vol input');
    if (!audio || !input) return;
    input.value = audio.volume;
    input.style.setProperty('--v', `${audio.volume}%`); // its fill, drawn by CSS (theme glass)
    el.querySelector('.n-vol b').textContent = audio.volume;
  }

  function setExpanded(m, v) {
    const S = m.island;
    if (v && S.kysFree) return; // gone with Kys: nothing to expand (and its spot keeps its resting size)
    if (S.expanded === v) return;
    S.expanded = v;
    S.dragging = false;
    if (!v) { S.page = 'main'; stopTyping(m); }
    if (!v && !S.notif && S.queue.length && !S.kysFree) return showNextNotif(m); // notifications that arrived while expanded
    render(m);
  }

  // --- Placing and sizing the island ------------------------------------------------------------
  // One mode for both: the menu's "Adjust the island" or the settings' "Adjust". The window covers
  // the whole screen meanwhile (engine) and the island, outlined, waits to be grabbed:
  // - by itself, it follows the cursor along the nearest edge of the screen (drawn to the middle as
  //   it passes it) and, let go, stays there against that edge;
  // - by a handle (its corners away from its edge), it grows or shrinks around the point that stays
  //   put when its size changes (on its edge, at "along" of it), 50 to 200 %, drawn to its normal
  //   size as it passes it.
  // As many times as wanted, then a click beside it (Enter, "Done") keeps it all, written at once
  // ("position", "along", "size": the engine lays its windows out again or zooms them), and a right
  // click (Escape, "Cancel") puts it back as it was. A long press on it moves it at once: let go,
  // it's kept.
  const SIZE_MIN = 50, SIZE_MAX = 200; // % (the engine's range)
  function startEdit(m, quick = false) {
    const S = m.island;
    if (!S || S.moving || S.kysFree) return;
    if (S.peeking) endPeek(m);
    setExpanded(m, false);
    const notch = S.notch.el, body = document.body;
    const was = { edge: islandEdge(), along: place.along, size: Math.round(Number(m.conf.size) || 100), width: confWidth(m) };
    // drag: 'move', { at, d0, base } resizing, or { side, fixed, min } changing its length
    let size = was.size, width = was.width, drag = null, live = true;
    S.moving = {}; // meanwhile: no hiding, peeking, nor another move
    applyAway(m);
    const veil = document.createElement('div');
    veil.className = 'move-veil';
    veil.dataset.edge = was.edge;
    veil.innerHTML = `<div class="move-hint"><span class="edit-text"></span>${quick ? '' : `<span class="edit-keys">${esc(t('island.edit_keys'))}</span>`
      + `<span class="edit-actions"><button data-edit="reset">${esc(t('island.edit_reset'))}</button>`
      + `<button data-edit="done">${esc(t('island.edit_done'))}</button><button data-edit="cancel">${esc(t('island.edit_cancel'))}</button></span>`}</div>`;
    const grips = document.createElement('div');
    grips.className = 'edit-grips';
    grips.innerHTML = quick ? '' : '<i></i><i></i><i class="end"></i><i class="end"></i>';
    const hint = () => {
      veil.querySelector('.edit-text').textContent = quick ? t('island.move_hint') : drag?.at ? `${size} %` : drag?.side ? `${width ?? drag.len} px`
        : t('island.edit_hint', { size });
      const reset = veil.querySelector('[data-edit=reset]');
      if (reset) reset.hidden = size === 100 && width == null;
    };
    const preview = () => notch.style.setProperty('--resize-k', (size / was.size).toFixed(4)); // notch.css
    /** The point of the island that stays put as its size changes (its zoom keeps it there too). */
    const anchor = () => {
      const r = notch.getBoundingClientRect(), a = place.along;
      return { top: [r.left + a * r.width, r.top], bottom: [r.left + a * r.width, r.bottom], left: [r.left, r.top + a * r.height],
        right: [r.right, r.top + a * r.height] }[islandEdge()];
    };
    /** Its handles: the corners away from its edge, just outside its outline. */
    const corners = () => {
      const r = notch.getBoundingClientRect(), o = 5, [x0, x1, y0, y1] = [r.left - o, r.right + o, r.top - o, r.bottom + o];
      return { top: [[x0, y1], [x1, y1]], bottom: [[x0, y0], [x1, y0]], left: [[x1, y0], [x1, y1]], right: [[x0, y0], [x0, y1]] }[islandEdge()];
    };
    const flat = () => ['top', 'bottom'].includes(islandEdge()); // lying along the top or the bottom: its length runs across
    /** Its two ends along its edge, where its length is changed (a bubble stays round: none). */
    const ends = () => {
      if (notch.dataset.shape === 'bubble') return null;
      const r = notch.getBoundingClientRect(), o = 5;
      return flat() ? [[r.left - o, (r.top + r.bottom) / 2], [r.right + o, (r.top + r.bottom) / 2]]
        : [[(r.left + r.right) / 2, r.top - o], [(r.left + r.right) / 2, r.bottom + o]];
    };
    /** The handle under the cursor: 'size' (a corner), 'start' or 'end' (its ends), or null. */
    const gripAt = (e) => {
      if (quick) return null;
      const near = [...corners().map((p) => ['size', p]), ...(ends() || []).map((p, i) => [i ? 'end' : 'start', p])]
        .map(([kind, [x, y]]) => [kind, Math.hypot(e.clientX - x, e.clientY - y)])
        .filter(([, d]) => d < 16)
        .sort((a, b) => a[1] - b[1]);
      return near[0]?.[0] ?? null;
    };
    const onGrip = (e) => gripAt(e) != null;
    const onIsland = (e) => {
      const r = notch.getBoundingClientRect(), pad = 8;
      return e.clientX >= r.left - pad && e.clientX <= r.right + pad && e.clientY >= r.top - pad && e.clientY <= r.bottom + pad;
    };
    /** The resize arrows pointing away from where it grows from. */
    const arrows = (e, [ax, ay]) => {
      const d = (((Math.atan2(e.clientY - ay, e.clientX - ax) * 180) / Math.PI) % 180 + 180) % 180;
      return d < 22.5 || d >= 157.5 ? 'ew-resize' : d < 67.5 ? 'nwse-resize' : d < 112.5 ? 'ns-resize' : 'nesw-resize';
    };
    // The handles follow it (it springs to new shapes, beckons...).
    const track = () => {
      if (!live) return;
      const [c0, c1, e0, e1] = grips.children, en = ends();
      [[c0, corners()[0]], [c1, corners()[1]], [e0, en?.[0]], [e1, en?.[1]]].forEach(([el, p]) => {
        if (!el) return;
        el.hidden = !p;
        if (p) el.style.setProperty('translate', `${p[0]}px ${p[1]}px`);
        el.classList.toggle('across', el.classList.contains('end') && !flat());
      });
      requestAnimationFrame(track);
    };
    /** The cursor for a handle: resize arrows (for its size, away from where it grows from). */
    const gripCursor = (e, kind) => (kind === 'size' ? arrows(e, anchor()) : flat() ? 'ew-resize' : 'ns-resize');
    const follow = (e) => {
      S.notch.finishFlights(); // closing when it was picked up: what's still flying lands at once, in the island
      const W = innerWidth, H = innerHeight, x = e.clientX, y = e.clientY;
      const d = { top: y, bottom: H - y, left: x, right: W - x };
      const edge = Object.keys(d).reduce((a, b) => (d[b] < d[a] ? b : a));
      let along = clamp01(edge === 'top' || edge === 'bottom' ? x / W : y / H);
      if (Math.abs(along - 0.5) < 0.025) along = 0.5;
      veil.dataset.edge = edge;
      setPlace(edge, along);
      render(m);
    };
    const grab = (e) => {
      body.classList.remove('edit-wait'); // no more beckoning: measured as it is
      const kind = gripAt(e);
      if (kind === 'size') {
        const at = anchor();
        drag = { at, d0: Math.max(24, Math.hypot(e.clientX - at[0], e.clientY - at[1])), base: size };
        veil.style.cursor = arrows(e, at);
      } else if (kind) {
        // Its other end stays put (its "along" follows), as when resizing a window.
        const r = notch.getBoundingClientRect(), [lo, hi] = flat() ? [r.left, r.right] : [r.top, r.bottom];
        drag = { side: kind, fixed: kind === 'start' ? hi : lo, min: minWidth(S.notch.current), len: Math.round((hi - lo) / (size / was.size)) };
        body.classList.add('edit-length');
        veil.style.cursor = gripCursor(e, kind);
      } else {
        drag = 'move';
        body.classList.add('edit-move');
        veil.style.cursor = 'grabbing';
        follow(e);
      }
      hint();
    };
    const events = {
      pointerdown: (e) => {
        if (e.button !== 0 || drag) return;
        const b = e.target.closest?.('[data-edit]');
        if (b?.dataset.edit === 'reset') {
          // Back to its normal size and length (the length: as long as what it shows).
          size = 100;
          width = null;
          applyWidth(m, null);
          preview();
          return hint();
        }
        if (b) return done(b.dataset.edit === 'done');
        if (onGrip(e) || onIsland(e)) return grab(e);
        done(true); // a click beside it: kept
      },
      pointermove: (e) => {
        if (drag === 'move') return follow(e);
        if (drag?.side) {
          const k = size / was.size, p = flat() ? e.clientX : e.clientY, V = flat() ? innerWidth : innerHeight;
          const len = Math.min(V - 1, Math.max(drag.min * k, drag.side === 'end' ? p - drag.fixed : drag.fixed - p));
          width = Math.round(len / k);
          applyWidth(m, width);
          setPlace(islandEdge(), clamp01((drag.side === 'end' ? drag.fixed : drag.fixed - len) / (V - len)));
          return hint();
        }
        if (drag) {
          const d = Math.hypot(e.clientX - drag.at[0], e.clientY - drag.at[1]);
          size = Math.round(Math.min(SIZE_MAX, Math.max(SIZE_MIN, (drag.base * d) / drag.d0)));
          if (Math.abs(size - 100) <= 3) size = 100; // drawn to its normal size as it passes it
          veil.style.cursor = arrows(e, drag.at);
          preview();
          return hint();
        }
        if (e.target.closest?.('[data-edit]')) return void (veil.style.cursor = '');
        const kind = gripAt(e);
        veil.style.cursor = kind ? gripCursor(e, kind) : onIsland(e) ? 'grab' : 'default';
      },
      pointerup: (e) => {
        if (e.button !== 0 || !drag) return;
        if (quick) return done(true);
        drag = null; // stays there, at that size: more to do, or a click beside it
        body.classList.remove('edit-move', 'edit-length');
        const kind = gripAt(e);
        veil.style.cursor = kind ? gripCursor(e, kind) : 'grab';
        hint();
      },
      contextmenu: (e) => { e.preventDefault(); done(false); },
      keydown: (e) => { if (e.key === 'Escape') done(false); else if (e.key === 'Enter') done(true); },
    };
    const clear = () => {
      body.classList.remove('editing', 'edit-wait', 'edit-move', 'edit-length');
      notch.style.removeProperty('--resize-k');
    };
    const done = (keep) => {
      live = false;
      for (const [type, fn] of Object.entries(events)) document.removeEventListener(type, fn, true);
      veil.remove();
      grips.remove();
      S.moving = null;
      applyAway(m);
      const to = { edge: islandEdge(), along: place.along };
      const moved = to.edge !== was.edge || to.along !== was.along, resized = size !== was.size, stretched = width !== was.width;
      if (keep && (moved || resized || stretched)) {
        S.notch.carried = false;
        if (!resized) clear();
        else {
          // Shown at that size until its window has the new zoom (then the page reloads with it).
          const zoom = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
          const end = () => { clearTimeout(late); zoom.removeEventListener('change', end); clear(); };
          const late = setTimeout(end, 4000);
          zoom.addEventListener('change', end);
        }
        return api.placeIsland(to.edge, to.along, resized ? size : null, stretched ? width ?? 0 : null).catch(clear);
      }
      // Put back at once, still carried (no detour, nothing flying across the screen), then as usual.
      setPlace(was.edge, was.along);
      notch.style.removeProperty('--resize-k');
      applyWidth(m, was.width);
      render(m);
      getComputedStyle(notch).translate; // its place applied before its springs come back
      S.notch.carried = false;
      clear();
      api.moveIsland(false);
    };
    S.notch.carried = true; // nothing flying from one view to another meanwhile: it may go on moving
    hint();
    body.append(veil, grips);
    body.classList.add('editing');
    if (quick) { drag = 'move'; body.classList.add('edit-move'); } // already held: it follows at once
    else body.classList.add('edit-wait'); // it beckons (notch.css)
    for (const [type, fn] of Object.entries(events)) document.addEventListener(type, fn, true);
    track();
    api.moveIsland(true);
  }

  // --- Notification queue: one at a time, takes priority over other events ---
  function showNextNotif(m) {
    const S = m.island;
    clearTimeout(S.notifTimer);
    const n = S.queue.shift();
    S.notif = n ? notificationView(n) : null;
    if (n) startNotifTimer(m, m.conf['notification-duration'] * 1000);
    render(m);
  }

  function startNotifTimer(m, ms) {
    const S = m.island;
    clearTimeout(S.notifTimer);
    // Notifications are waiting: go through them a bit faster.
    S.notifTimer = setTimeout(() => showNextNotif(m), S.queue.length ? Math.min(ms, 3500) : ms);
  }

  function pushTransient(m, view, ms) {
    const S = m.island;
    if (S.expanded || S.dodged || S.kysFree) return; // the expanded view already shows everything; hidden or gone with Kys: skipped
    S.transient = view;
    clearTimeout(S.transientTimer);
    S.transientTimer = setTimeout(() => { S.transient = null; render(m); }, ms);
    render(m);
  }

  async function updateTint(m, media) {
    const S = m.island;
    S.tintKey = media.key;
    const tint = await tintFrom(media.thumb);
    if (S.tintKey !== media.key) return;
    S.tint = tint;
    S.notch.el.style.setProperty('--tint', tint || 'var(--accent)');
  }

  function activeMedia(m) {
    const md = m.island.data.media;
    if (!md?.has) return null;
    if (md.playing) return md;
    return Date.now() - m.island.pausedAt < m.conf['media-linger'] * 1000 ? md : null;
  }

  function mediaPosition(md) {
    const pos = md.position + (md.playing ? (Date.now() - md.at) / 1000 : 0);
    return md.duration ? Math.min(pos, md.duration) : pos;
  }

  function render(m) {
    const S = m.island;
    if (!S || S.dodged) return; // hidden: nothing changes until it comes back
    applyAway(m);
    // Only a resting island hides from the cursor (not while open or showing a notification).
    updateDodgeable(S);
    if (S.peeking && (S.expanded || S.notif || S.transient)) endPeek(m);
    S.notch.show(S.expanded ? expandedView(m) : S.notif || S.transient || compactView(m));
    if (S.peeking) placePeekEyes(S); // the view may have changed width
  }

  // --- Peeking eyes -----------------------------------------------------------------------------
  // Now and then the eyes drop in from the top (the screen edge) right into the middle of the
  // resting island, landing on its content: the time and the date get knocked down and askew (a
  // little differently each time) and stay that way under them, while the island widens a touch.
  // They keep an eye on the cursor for a few seconds, then go back up and everything springs back.
  // Coming at them fast scares them off: they shoot back up and stay away for a while.
  const PEEK_ROOM = 12; // px the island widens by

  function schedulePeek(m, min = 25, max = 70) {
    const S = m.island;
    clearTimeout(S.peekT);
    if (m.conf.peek === false || isSide()) return; // the eyes drop in from the top or bottom edge
    const hurry = S.kys && S.kys.food < 30 ? 0.5 : 1; // hungry: comes asking more often
    S.peekT = setTimeout(() => startPeek(m), rand(min, max) * hurry * 1000);
  }

  /** `force`: to eat or play, even with peeking turned off. Never while it's being moved, nor on a
   *  side (one planned at the top could come due after it was moved there). */
  function canPeek(m, S, force = false) {
    return (force || m.conf.peek !== false) && !S.expanded && !S.notif && !S.transient && !S.dodged && !S.kysFree && !S.moving && !isSide()
      && S.near !== false && !document.hidden && String(S.notch.key).startsWith('compact');
  }

  /** `opts`: `duration` (ms), `quiet` (no credit: not on its own), `force` (see canPeek). */
  function startPeek(m, opts = {}) {
    const S = m.island;
    if (m.conf.peek === false && !opts.force) return;
    if (S.peeking || !canPeek(m, S, opts.force)) return opts.force ? undefined : schedulePeek(m, 8, 20); // busy: a bit later
    S.peeking = { v: 0, last: null, x: peekSpot(S) };
    S.eyes.start(0);
    // How hard what's on either side gets knocked: sideways, down, askew.
    const n = S.notch.el.style;
    n.setProperty('--knock-l-x', `${-rand(6, 10).toFixed(1)}px`);
    n.setProperty('--knock-l-y', `${rand(3, 5).toFixed(1)}px`);
    n.setProperty('--knock-l-r', `${rand(8, 16).toFixed(1)}deg`); // inner ends down: a V
    n.setProperty('--knock-r-x', `${rand(6, 10).toFixed(1)}px`);
    n.setProperty('--knock-r-y', `${rand(3, 5).toFixed(1)}px`);
    n.setProperty('--knock-r-r', `${-rand(7, 14).toFixed(1)}deg`);
    // Above the island first (off the screen), right over the spot they land on...
    const eyes = S.eyes.el;
    eyes.style.transition = 'none';
    eyes.style.setProperty('--ex', `${S.peeking.x.toFixed(1)}px`);
    eyes.style.setProperty('--ey', '-36px');
    void eyes.offsetWidth;
    eyes.style.transition = '';
    // ...then down they drop, knocking the time and the date as the island widens a touch.
    S.notch.extra = PEEK_ROOM;
    S.notch.el.classList.add('peek');
    S.notch.resize();
    placePeekEyes(S);
    setTimeout(() => {
      S.notch.el.classList.remove('splash');
      void S.notch.el.offsetWidth;
      S.notch.el.classList.add('splash'); // the bump of the landing
    }, 140);
    S.peekEndT = setTimeout(() => endPeek(m), opts.duration ?? rand(3500, 7000));
    updateDodgeable(S);
    if (!opts.quiet) api.kys.earn('peek');
    if (!opts.force && Math.random() < 0.12) {
      setTimeout(() => {
        if (!S.peeking || S.peeking.caught) return;
        clearTimeout(S.peekEndT);
        S.peekEndT = setTimeout(() => endPeek(m), SIX_SEVEN + 600);
        S.eyes.setMood('happy', SIX_SEVEN);
        sixSeven(S.eyes.el);
      }, 700);
    }
  }

  /** Middle of the gap between the time and what follows it, from the island's center (measured
   *  before they get knocked). That's the date, unless the island is too short for it ("width"):
   *  then it's hidden and has no place, so the next thing shown (the equalizer...), or nothing, as
   *  if something followed at the usual gap. */
  function peekSpot(S) {
    const time = S.notch.current?.querySelector('.n-compact > .n-time');
    if (!time) return 0;
    let next = time.nextElementSibling;
    while (next && !next.getClientRects().length) next = next.nextElementSibling; // hidden (display: none)
    const t = time.getBoundingClientRect(), n = S.notch.el.getBoundingClientRect();
    const end = next ? next.getBoundingClientRect().left : t.right + (parseFloat(getComputedStyle(time.parentElement).columnGap) || 8);
    return (t.right + end) / 2 - (n.left + n.width / 2);
  }

  function placePeekEyes(S) {
    S.eyes.el.style.setProperty('--ex', `${S.peeking.x.toFixed(1)}px`);
    S.eyes.el.style.setProperty('--ey', '0px');
  }

  /** The cursor rushing at them (closing in fast, already close) scares them off. */
  function watchPeek(m, x, y) {
    const S = m.island, p = S.peeking;
    if (p.caught) return;
    const now = performance.now();
    const c = S.eyes.center();
    const d = Math.hypot(x - c.x, y - c.y);
    if (p.last) {
      const dt = Math.max(0.016, (now - p.last.t) / 1000);
      p.v = p.v * 0.4 + ((p.last.d - d) / dt) * 0.6; // closing speed, px/s
      if (d < 260 && p.v > 800) {
        S.eyes.setMood('surprised');
        S.eyes.jolt();
        return endPeek(m, true);
      }
    }
    p.last = { t: now, d };
  }

  function endPeek(m, scared = false) {
    const S = m.island, p = S.peeking;
    if (!p) return;
    S.peeking = null;
    clearTimeout(S.peekEndT);
    // Back up past the screen edge: calmly, or in a flash when scared. The time and the date
    // close the gap behind them.
    const eyes = S.eyes.el;
    eyes.classList.add(scared ? 'scared' : 'leaving');
    eyes.style.setProperty('--ey', scared ? '-46px' : '-36px');
    setTimeout(() => {
      S.notch.el.classList.remove('peek');
      S.notch.extra = 0;
      S.notch.resize();
      updateDodgeable(S);
    }, scared ? 60 : 160);
    setTimeout(() => {
      eyes.classList.remove('scared', 'leaving');
      if (!S.dodged) S.eyes.stop(); // hiding from the cursor took the eyes over meanwhile
      schedulePeek(m, scared ? 90 : 30, scared ? 180 : 80);
    }, scared ? 200 : 320);
  }

  /** Only a resting island hides from the cursor (not while open, showing a notification, or
   *  with Kys peeking: it can be approached slowly and caught). */
  function updateDodgeable(S) {
    S.notch.el.dataset.dodgeable = !S.expanded && !S.notif && !S.peeking && !S.kysFree && !S.moving ? '1' : '0';
  }

  // --- Kys, the eyes as a pet (kys.rs) -------------------------------------------------------------
  // Its state shows on the eyes (accessory, asking for food when hungry, sad when starving or
  // miserable); what happens to it earns credits (the engine keeps the count, capped per day),
  // floating away as "+N ✦"; fed or played with from the settings, it comes into the island for it.
  const FOOD = { cookie: '🍪', apple: '🍎', candy: '🍬', cake: '🍰' };

  function onKysState(m, k) {
    const S = m.island;
    S.kys = k;
    S.kysStamp = (S.kysStamp || 0) + 1;
    S.eyes.setKys(k);
    if (S.expanded && S.page === 'kys') render(m); // its page, open
  }

  function nearEyes(S, e) {
    const c = S.eyes.center();
    return Math.hypot(e.clientX - c.x, e.clientY - c.y) < 32;
  }

  /** Caught while peeking (approached slowly, eyes clicked): delighted, and a few credits. */
  function catchKys(m) {
    const S = m.island, p = S.peeking;
    if (p.caught) return;
    p.caught = true;
    clearTimeout(S.peekEndT);
    S.eyes.jolt();
    S.eyes.setMood('surprised', 400, ['happy', 1500]);
    floatAt(S.eyes.center(), '❤', 'heart');
    api.kys.earn('catch');
    S.peekEndT = setTimeout(() => endPeek(m), 1300);
  }

  /** A little something floating away from a point: "+2 ✦", a heart... */
  function floatAt(p, text, cls = '') {
    const el = document.createElement('div');
    el.className = `kys-float ${cls}`;
    el.textContent = text;
    el.style.left = `${p.x}px`;
    el.style.top = `${p.y}px`;
    el.addEventListener('animationend', () => el.remove());
    document.body.appendChild(el);
  }

  function showGain(m, gain) {
    const S = m.island;
    const out = S.peeking || S.dodged || S.eyes.flight;
    if (!out && gain.source === 'time') return; // quietly, when Kys isn't around
    const r = S.notch.el.getBoundingClientRect();
    const text = gain.amount ? `+${gain.amount} ✦` : t('kys.capped'); // 0: today's cap reached
    floatAt(out ? S.eyes.center() : { x: r.left + r.width / 2, y: r.bottom - 6 }, text, gain.amount ? 'gain' : 'gain capped');
  }

  /** Fed from the settings: the food drops onto Kys, who munches it (peeking in to eat if needed). */
  function kysEat(m, item) {
    const S = m.island;
    if (S.expanded && S.page === 'kys') return faceEat(m, item); // on its page, open
    const eat = () => {
      const c = S.eyes.center();
      if (performance.now() - (S.handFedAt || 0) < 1500) { // given by hand: already in its mouth
        S.eyes.munch();
        return floatAt({ x: c.x + 32, y: c.y }, '❤', 'heart');
      }
      mouthOpen(S.eyes.el, 1);
      const food = document.createElement('div');
      food.className = 'kys-food';
      food.textContent = FOOD[item] || '🍪';
      food.style.left = `${c.x}px`;
      food.style.top = `${c.y}px`;
      document.body.appendChild(food);
      setTimeout(() => {
        food.remove();
        S.eyes.munch();
        floatAt(c, '❤', 'heart');
      }, 480);
    };
    if (S.kysFree) return eat(); // running free on the screen
    if (S.peeking) {
      clearTimeout(S.peekEndT);
      S.peekEndT = setTimeout(() => endPeek(m), 3500);
      return eat();
    }
    if (S.dodged) return eat();
    if (canPeek(m, S, true)) {
      startPeek(m, { duration: 3800, quiet: true, force: true });
      setTimeout(eat, 420);
    }
  }

  /**
   * What Kys felt while answering (brain.rs), on every Kys: the face of its page when it's open,
   * otherwise the island's own eyes, which drop in to show it (when it was talked to from the
   * settings).
   */
  function kysFeel(m, mood) {
    const S = m.island;
    const face = S.notch.current?.querySelector('.n-kys-face');
    if (face) return faceMood(face, mood, 4000);
    const feel = () => S.eyes.setMood(mood, 3400);
    if (S.kysFree) return feel(); // running free on the screen: right where it is
    if (S.peeking) {
      clearTimeout(S.peekEndT);
      S.peekEndT = setTimeout(() => endPeek(m), 3800);
      return feel();
    }
    if (S.dodged) return feel();
    if (!S.expanded && canPeek(m, S, true)) {
      startPeek(m, { duration: 4000, quiet: true, force: true });
      setTimeout(feel, 420);
    }
  }

  /**
   * Option "kys-grab": coming slowly, the hidden island's eyes can be grabbed and pulled out. Kys
   * runs free on the screen in its drop, the island gone with it, until it's caught (it panics)
   * and brought back to its spot, where the island forms again (see Eyes, free).
   */
  function kysGrab(m, e) {
    const S = m.island;
    if (m.conf['kys-grab'] !== true || !S.dodged || S.kysFree || e.button !== 0 || !nearEyes(S, e)) return;
    const notch = S.notch.el;
    notch.setPointerCapture(e.pointerId);
    const from = { x: e.clientX, y: e.clientY };
    const move = (ev) => {
      if (!S.kysFree) {
        if (Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < 6) return; // a click (a poke), so far
        S.kysFree = true;
        const rect = notch.getBoundingClientRect();
        notch.classList.add('kys-away', 'pulling'); // the island goes with it
        S.eyes.pullOut(rect);
        S.dodged = false;
        notch.classList.remove('dodged');
        notch.dataset.grab = '0';
        setExpanded(m, false);
        clearTimeout(S.transientTimer);
        S.transient = null;
        render(m);
        updateDodgeable(S);
        api.kys.free(true); // the window covers the screen, for it to run around
      }
      S.eyes.hold({ x: ev.clientX, y: ev.clientY });
    };
    const up = (ev) => {
      notch.removeEventListener('pointermove', move);
      notch.removeEventListener('pointerup', up);
      notch.removeEventListener('pointercancel', up);
      notch.classList.remove('pulling');
      if (S.kysFree) S.eyes.letGo({ x: ev.clientX, y: ev.clientY });
    };
    notch.addEventListener('pointermove', move);
    notch.addEventListener('pointerup', up);
    notch.addEventListener('pointercancel', up);
  }

  /**
   * Something from the inventory dragged in the settings window for Kys running free: past the
   * settings, the island shows it under the cursor; Kys comes over (its mouth opening for food),
   * and let go on it, it's eaten, played with or worn.
   */
  function kysOffer(m, { item, outside, drop }) {
    const S = m.island;
    const kind = item && S.kys?.items.find((i) => i.id === item)?.kind;
    if (!S.kysFree || !kind) return endOffer(S);
    if (!S.offer) S.eyes.setMood(kind === 'food' ? 'surprised' : 'curious', 1500);
    S.offer = { item, kind, outside };
    S.eyes.offered = kind;
    if (outside && !S.offerGhost) {
      S.offerGhost = document.createElement('div');
      S.offerGhost.className = 'kys-drag';
      S.offerGhost.textContent = KYS_ICON[item];
      document.body.appendChild(S.offerGhost);
      if (S.eyes.cursor) moveGhost(S.offerGhost, S.eyes.cursor.x, S.eyes.cursor.y);
    }
    if (!outside && S.offerGhost) { S.offerGhost.remove(); S.offerGhost = null; }
    if (!drop) return;
    // Let go: on its mouth, it's for it.
    const c = S.eyes.cursor, mouth = S.eyes.mouthAt();
    const ghost = S.offerGhost;
    S.offerGhost = null;
    if (c && mouth && Math.hypot(c.x - mouth.x, c.y - mouth.y) < 60) {
      if (ghost) {
        ghost.classList.add('given');
        moveGhost(ghost, mouth.x, mouth.y);
        setTimeout(() => ghost.remove(), 180);
      }
      S.handFedAt = performance.now();
      const call = kind === 'food' ? api.kys.feed(item) : kind === 'toy' ? api.kys.play() : api.kys.wear(item);
      if (kind !== 'food') S.eyes.setMood('happy', 1800);
      call.catch(() => S.eyes.setMood('sad', 1500));
    } else {
      ghost?.classList.add('back');
      setTimeout(() => ghost?.remove(), 260);
    }
    endOffer(S, true);
  }

  function endOffer(S, keepGhost = false) {
    if (S.offerGhost && !keepGhost) S.offerGhost.remove();
    if (!keepGhost) S.offerGhost = null;
    if (S.offer && S.eyes.offered === 'food' && performance.now() - (S.handFedAt || 0) > 500) mouthOpen(S.eyes.el, 0);
    S.offer = null;
    S.eyes.offered = null;
  }

  function moveGhost(ghost, x, y) {
    ghost.style.left = `${x}px`;
    ghost.style.top = `${y}px`;
  }

  /** Kys back in its spot: the island forms again (a few credits if it was caught). */
  function kysHome(m, F) {
    const S = m.island;
    endOffer(S);
    S.kysFree = false;
    S.notch.el.classList.remove('kys-away', 'pulling');
    S.eyes.stop();
    S.eyes.lensFrame(null); // next time out, not the screen as it was this time
    updateDodgeable(S);
    api.kys.free(false);
    if (F.caught) api.kys.earn('catch');
    if (!S.notif && S.queue.length) showNextNotif(m); // notifications that arrived meanwhile
    else render(m);
  }

  /** How long the "6 7" lasts, in ms. */
  const SIX_SEVEN = 2400;

  /** The "6 7" (the meme) on a pair of eyes: they bob up and down in turn, like hands weighing
   *  something, a 6 over one and a 7 over the other. */
  function sixSeven(eyes) {
    if (!eyes || eyes.classList.contains('sixseven') || eyes.classList.contains('chewing')) return;
    eyes.classList.add('sixseven');
    setTimeout(() => eyes.classList.remove('sixseven'), SIX_SEVEN);
  }

  /** 67 came up (the volume, the time, the chat): Kys does the "6 7", on its page if it's open,
   *  otherwise dropping into the island for it. */
  function kys67(m) {
    const S = m.island;
    const face = S.notch.current?.querySelector('.n-kys-face');
    if (face) {
      faceMood(face, 'happy', SIX_SEVEN);
      return sixSeven(face.querySelector('.notch-eyes'));
    }
    const go = () => {
      S.eyes.setMood('happy', SIX_SEVEN);
      sixSeven(S.eyes.el);
    };
    if (S.kysFree) return S.eyes.sixSevenFree(); // running free on the screen: right where it is
    if (S.peeking) {
      clearTimeout(S.peekEndT);
      S.peekEndT = setTimeout(() => endPeek(m), SIX_SEVEN + 600);
      return go();
    }
    if (S.dodged) return go();
    if (!S.expanded && canPeek(m, S, true)) {
      startPeek(m, { duration: SIX_SEVEN + 1100, quiet: true, force: true });
      setTimeout(go, 450);
    }
  }

  /** Playing ball (from the settings): a ball bouncing under the island, Kys following it. */
  function kysPlay(m) {
    const S = m.island;
    if (S.expanded && S.page === 'kys') return facePlay(m); // on its page, open
    const play = () => {
      const ball = document.createElement('div');
      ball.className = 'kys-ball';
      ball.textContent = '⚽';
      document.body.appendChild(ball);
      S.eyes.busy = true;
      S.eyes.setMood('happy');
      const t0 = performance.now(), duration = 3600;
      const step = (t) => {
        const u = (t - t0) / duration;
        if (u >= 1) {
          ball.remove();
          S.eyes.busy = false;
          S.eyes.setMood('happy', 1500);
          return;
        }
        // Under the island, or around Kys running free.
        const at = S.eyes.mouthAt();
        const r = S.notch.el.getBoundingClientRect();
        const x = at ? at.x + Math.sin(u * Math.PI * 4) * 110 : r.left + r.width / 2 + Math.sin(u * Math.PI * 4) * (r.width / 2 + 30);
        const y = at ? at.y + 36 - Math.abs(Math.sin(u * Math.PI * 9)) * 26 : r.bottom + 14 - Math.abs(Math.sin(u * Math.PI * 9)) * 12;
        ball.style.left = `${x}px`;
        ball.style.top = `${y}px`;
        ball.style.rotate = `${Math.round(u * 1080)}deg`;
        S.eyes.aim(x, y);
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    };
    if (S.kysFree) return play(); // running free on the screen
    if (S.peeking) {
      clearTimeout(S.peekEndT);
      S.peekEndT = setTimeout(() => endPeek(m), 4200);
      return play();
    }
    if (S.dodged) return play();
    if (canPeek(m, S, true)) {
      startPeek(m, { duration: 4400, quiet: true, force: true });
      setTimeout(play, 400);
    }
  }

  // --- Kys page (expanded island) ------------------------------------------------------------------
  // The settings window's Kys tab, in the island: Kys's face (watching the cursor, eating and
  // playing right there), credits, belly and joy, inventory, shop and ways to earn, live.
  const KYS_ICON = { cookie: '🍪', apple: '🍎', candy: '🍬', cake: '🍰', ball: '⚽', bow: '🎀', cap: '🧢', glasses: '👓', crown: '👑' };

  function kysView(m) {
    const S = m.island;
    return {
      key: 'kys',
      size: 'expanded',
      html: `<div class="n-expanded n-kys-view">
        <div class="n-hist-head">
          <button class="n-back" title="${t('island.back')}">${icon('chevron-left')}</button>
          <span class="n-hist-title">Kys</span>
          <span class="n-kys-credits"></span>
        </div>
        <div class="k-msg"></div>
        <div class="n-kys-top">
          <div class="n-kys-face" data-morph="kys">${FACE_EYES}<span class="hat"></span><span class="ask">🍪</span></div>
          <div class="n-kys-gauges"></div>
        </div>
        <div class="k-say"></div>
        <form class="k-talk">
          <input type="text" maxlength="200" spellcheck="false" autocomplete="off" placeholder="${esc(t('kys.talk_placeholder'))}">
          <button type="submit" title="${esc(t('kys.send'))}">${icon('send-horizontal')}</button>
        </form>
        <div class="n-kys-body"></div>
      </div>`,
      mount(el) {
        // Back into its button (Notch.swell).
        el.querySelector('.n-back').onclick = () => { stopTyping(m); S.notch.swellNext = { to: '.n-kysbtn' }; S.page = 'main'; render(m); };
        el.querySelector('.n-kys-body').onclick = (e) => kysPageClick(m, el, e);
        el.querySelector('.n-kys-body').addEventListener('pointerdown', (e) => kysDrag(m, el, e));
        el.addEventListener('mousemove', (e) => faceAim(el, e.clientX, e.clientY));
        faceBlink(el.querySelector('.n-kys-face'));
        S.kysLens?.face.attach(el.querySelector('.n-kys-face'));
        mountTalk(m, el);
      },
      update(el) {
        const k = S.kys;
        if (!k || el.dataset.stamp === String(S.kysStamp) || S.kysDragging) return; // redrawn when Kys changes (not mid-drag)
        el.dataset.stamp = S.kysStamp;
        const hungry = k.food < 30, sad = k.food < 10 || k.joy < 15;
        el.querySelector('.n-kys-credits').textContent = `✦ ${k.credits}`;
        const face = el.querySelector('.n-kys-face');
        face.dataset.wear = k.wearing || '';
        face.classList.toggle('hungry', hungry);
        face.classList.toggle('sad', sad);
        if (!face.moodT) faceMood(face, 'neutral');
        const status = sad ? 'kys.status_sad' : hungry ? 'kys.status_hungry' : k.food > 60 && k.joy > 70 ? 'kys.status_great' : 'kys.status_ok';
        // Made once, then their fills slide to the new values (notch.css) instead of being redrawn.
        const gauges = el.querySelector('.n-kys-gauges');
        if (!gauges.firstChild) {
          const bar = (label, cls) => `<div class="k-bar"><span>${esc(label)}</span><div class="track"><div class="fill ${cls}"></div></div><b></b></div>`;
          gauges.innerHTML = bar(t('kys.food'), 'food') + bar(t('kys.joy'), 'joy') + '<div class="k-status"></div>';
        }
        for (const [cls, value] of [['food', k.food], ['joy', k.joy]]) {
          const fill = gauges.querySelector(`.fill.${cls}`);
          fill.style.width = `${value}%`;
          fill.closest('.k-bar').querySelector('b').textContent = value;
        }
        const line = gauges.querySelector('.k-status');
        line.className = `k-status${sad || hungry ? ' warn' : ''}`;
        line.textContent = t(status);
        const body = el.querySelector('.n-kys-body');
        const scroll = body.scrollTop;
        body.innerHTML = kysPageBody(k);
        fitKysPage(S, el);
        body.scrollTop = scroll;
        requestAnimationFrame(() => S.notch.resize());
      },
    };
  }

  /** The page fits in the window (the island can't be taller than it): its lower part (inventory,
   *  shop...) gets shorter and scrolls. */
  function fitKysPage(S, view) {
    const body = view.querySelector('.n-kys-body');
    if (!body) return;
    body.style.maxHeight = '';
    const room = window.innerHeight - Math.max(0, S.notch.el.getBoundingClientRect().top) - 16; // room for the shadow
    const over = view.offsetHeight - room;
    if (over > 0) body.style.maxHeight = `${Math.max(80, body.offsetHeight - over)}px`;
  }

  function kysPageBody(k) {
    const name = (id) => esc(t(`kys.item.${id}`));
    // What it has, to drag onto it (kysDrag): food, the ball, things to wear.
    const tiles = [
      ...k.items.filter((i) => i.kind === 'food' && (k.inventory[i.id] || 0) > 0),
      ...k.items.filter((i) => i.kind !== 'food' && k.owned.includes(i.id)),
    ].map((i) => {
      const worn = k.wearing === i.id, tired = i.kind === 'toy' && !k.canPlay;
      const tip = worn ? t('kys.take_off_tip') : tired ? t('kys.tired') : t('kys.drag_tip');
      return `<div class="k-inv${worn ? ' worn' : ''}${tired ? ' tired' : ''}" data-kys-item="${i.id}" title="${name(i.id)} · ${esc(tip)}">`
        + `<span class="k-inv-icon">${KYS_ICON[i.id]}</span>${i.kind === 'food' ? `<em>×${k.inventory[i.id]}</em>` : ''}</div>`;
    }).join('');
    const inventory = tiles ? `<div class="k-hint">${esc(t('kys.drag_hint'))}</div><div class="k-inv-grid">${tiles}</div>`
      : `<div class="n-empty">${esc(t('kys.inventory_empty'))}</div>`;
    const shop = k.items.map((i) => {
      const have = i.kind !== 'food' && k.owned.includes(i.id);
      const effect = i.kind === 'toy' ? t('kys.effect_toy') : i.kind === 'wear' ? t('kys.effect_wear')
        : [i.food && t('kys.effect_food', { n: i.food }), i.joy && t('kys.effect_joy', { n: i.joy })].filter(Boolean).join(' · ');
      return `<button class="k-shop${have ? ' have' : ''}" data-kys-buy="${i.id}" ${have || k.credits < i.price ? 'disabled' : ''}`
        + ` title="${name(i.id)} · ${esc(effect)}"><span class="k-shop-icon">${KYS_ICON[i.id]}</span>`
        + `<span class="k-shop-price">${have ? '✓' : `✦ ${i.price}`}</span></button>`;
    }).join('');
    const earn = [...k.sources.map((s) => [t(`kys.source.${s.id}`), `+${s.credits}`, `${s.today}/${s.cap}`]), [t('kys.source.daily'), '+10', '']]
      .map(([label, plus, today]) => `<div class="k-earn"><span>${esc(label)}</span><b>${plus} ✦</b><em>${today}</em></div>`).join('');
    return `<div class="k-title">${esc(t('kys.inventory'))}</div>${inventory}`
      + `<div class="k-title">${esc(t('kys.shop'))}</div><div class="k-shop-grid">${shop}</div>`
      + `<div class="k-title">${esc(t('kys.earn'))}</div>${earn}`;
  }

  /** The shop's tiles; the engine answers with the new state (event "kys"). */
  function kysPageClick(m, el, e) {
    const b = e.target.closest('button[data-kys-buy]');
    if (!b || b.disabled) return;
    api.kys.buy(b.dataset.kysBuy).catch((err) => kysError(m, el, err));
  }

  /** What went wrong (not enough credits, Kys too tired to play...), for a moment. */
  function kysError(m, el, err) {
    const text = String(err);
    const msg = el.querySelector('.k-msg');
    if (!msg) return;
    msg.textContent = text.includes('credits') ? t('kys.poor') : text.includes('tired') ? t('kys.tired') : text;
    msg.classList.add('show');
    fitKysPage(m.island, el);
    clearTimeout(m.island.kysMsgT);
    m.island.kysMsgT = setTimeout(() => {
      msg.classList.remove('show');
      fitKysPage(m.island, el);
      m.island.notch.resize();
    }, 2500);
    m.island.notch.resize();
  }

  /**
   * Talking to Kys from its page (brain.rs). The island never takes the keyboard, except while
   * this input is in use: a click on it brings the island to the foreground, and leaving it
   * (Escape, a click elsewhere, the island closing) gives the keyboard back to the window that had it.
   */
  function mountTalk(m, el) {
    const S = m.island;
    const form = el.querySelector('.k-talk');
    const input = form.querySelector('input');
    if (S.kysSay) showSay(m, el, S.kysSay.text, S.kysSay.mood, false);
    input.addEventListener('pointerdown', () => {
      if (S.typing) return;
      S.typing = true;
      api.typing(true).then(() => input.focus());
    });
    input.addEventListener('focus', () => {
      S.typing = true;
      api.kys.warm(); // the smart brain gets ready while you type
    });
    input.addEventListener('blur', () => {
      stopTyping(m);
      const out = () => !S.hover;
      if (out()) setTimeout(() => { if (!S.typing && out()) setExpanded(m, false); }, m.conf['collapse-delay']);
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') input.blur(); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text || S.kysThinking) return;
      input.value = '';
      S.kysThinking = true;
      showSay(m, el, '', null, true);
      let reply = null;
      try { reply = await api.kys.talk(text); } catch { /* shown as no answer */ }
      S.kysThinking = false;
      // The island may have closed and reopened meanwhile: the answer goes to the page shown now.
      showSay(m, S.notch.current || el, reply?.say || '…', reply?.mood || 'curious', false);
    });
  }

  /** Kys's answer in a bubble next to its face, which takes the answer's mood for a moment. */
  function showSay(m, el, text, mood, thinking) {
    const S = m.island;
    if (!thinking) S.kysSay = { text, mood }; // still there when the page opens again
    const say = el.querySelector('.k-say');
    const face = el.querySelector('.n-kys-face');
    if (!say || !face) return;
    say.classList.toggle('thinking', thinking);
    say.innerHTML = thinking ? '<i></i><i></i><i></i>' : esc(text);
    say.classList.add('show');
    fitKysPage(S, el);
    face.classList.toggle('think', thinking);
    faceMood(face, thinking ? 'curious' : mood, thinking ? 0 : 4000);
    requestAnimationFrame(() => S.notch.resize());
  }

  /** `back`: false when what the island just opened (an app, a page) takes the keyboard. */
  function stopTyping(m, back = true) {
    const S = m.island;
    if (!S.typing) return;
    S.typing = false;
    api.typing(false, back);
  }

  /** The face's eyes follow the cursor over the page. */
  function faceAim(view, x, y) {
    const eyes = view.querySelector('.n-kys-face .notch-eyes');
    if (!eyes) return;
    const r = eyes.getBoundingClientRect();
    const dx = x - (r.left + r.width / 2), dy = y - (r.top + r.height / 2);
    const len = Math.hypot(dx, dy) || 1, k = Math.min(1, len / 80);
    eyes.style.setProperty('--gx', `${((dx / len) * k * 4).toFixed(2)}px`);
    eyes.style.setProperty('--gy', `${((dy / len) * k * 3).toFixed(2)}px`);
  }

  // The page's face has Kys's own eyes (the markup and the moods of the Eyes class: brows, lids).
  const FACE_EYES = '<div class="notch-eyes"><span class="eye l"><b></b><i></i></span><span class="eye r"><b></b><i></i></span>'
    + '<span class="mouth"></span></div>';

  /** A mood on the face, for a while (then back to its usual one: sad when it's miserable). While it
   *  eats, it stays happy: the last mood asked for waits until it's done. */
  function faceMood(face, mood, ms = 0) {
    const eyes = face.querySelector('.notch-eyes');
    if (!eyes) return;
    if (performance.now() < (face.eatingUntil || 0)) {
      face.afterMeal = [mood, ms];
      return;
    }
    clearTimeout(face.moodT);
    face.moodT = 0;
    eyes.dataset.mood = mood === 'neutral' && face.classList.contains('sad') ? 'sad' : mood;
    if (ms) face.moodT = setTimeout(() => { face.moodT = 0; faceMood(face, 'neutral'); }, ms);
  }

  /** The face blinks now and then, as long as it's on screen (not with its mouth full). */
  function faceBlink(face) {
    const eyes = face.querySelector('.notch-eyes');
    const blink = () => {
      if (!face.isConnected) return;
      if (performance.now() >= (face.eatingUntil || 0)) {
        eyes.classList.add('blink');
        setTimeout(() => eyes.classList.remove('blink'), 120);
      }
      setTimeout(blink, 2200 + Math.random() * 3300);
    };
    setTimeout(blink, 1500 + Math.random() * 1500);
  }

  /** Fed while its page is open: the food drops onto the face, a few chomps, a heart. */
  function faceEat(m, item) {
    const S = m.island;
    const face = S.notch.current?.querySelector('.n-kys-face');
    if (!face) return;
    const eyes = face.querySelector('.notch-eyes');
    const r = face.getBoundingClientRect();
    const c = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    const chew = () => {
      mouthChew(eyes);
      face.eatingUntil = 0;
      faceMood(face, 'happy');
      face.eatingUntil = performance.now() + MEAL;
      face.afterMeal = ['happy', 900];
      setTimeout(() => {
        face.eatingUntil = 0;
        faceMood(face, ...face.afterMeal);
      }, MEAL);
      floatAt({ x: c.x + 30, y: c.y - 6 }, '❤', 'heart'); // beside the mouth, not over it
    };
    if (performance.now() - (S.handFedAt || 0) < 1500) return chew(); // given by hand: already in its mouth
    // Otherwise (fed from the settings) the food drops in, its mouth wide open.
    mouthOpen(eyes, 1);
    faceMood(face, 'surprised');
    const food = document.createElement('div');
    food.className = 'kys-food';
    food.textContent = FOOD[item] || '🍪';
    food.style.left = `${c.x}px`;
    food.style.top = `${c.y + 8}px`;
    document.body.appendChild(food);
    setTimeout(() => {
      food.remove();
      chew();
    }, 480);
  }

  /** How long a meal lasts (the chewing), in ms. */
  const MEAL = 1300;

  /** Kys's mouth, on a pair of eyes: hidden at 0, wide open at 1 (food coming near). */
  function mouthOpen(eyes, open) {
    eyes.style.setProperty('--open', open.toFixed(2));
    eyes.classList.toggle('mouthy', open > 0.02);
  }

  /** Eating: the mouth chomps a few times, crumbs falling (not on the small resting island). */
  function mouthChew(eyes, crumbs = true) {
    mouthOpen(eyes, 0);
    eyes.style.setProperty('--side', Math.random() < 0.5 ? -1 : 1); // chews on one side or the other
    eyes.classList.remove('chewing');
    void eyes.offsetWidth;
    eyes.classList.add('chewing');
    if (crumbs) for (let i = 0; i < 3; i++) setTimeout(() => crumb(eyes), 120 + i * 260);
    clearTimeout(eyes.chewT);
    eyes.chewT = setTimeout(() => eyes.classList.remove('chewing'), 1250);
  }

  function crumb(eyes) {
    const r = eyes.querySelector('.mouth')?.getBoundingClientRect();
    if (!r?.width) return;
    const el = document.createElement('span');
    el.className = 'kys-crumb';
    el.style.left = `${r.left + r.width / 2 + rand(-4, 4)}px`;
    el.style.top = `${r.bottom}px`;
    el.style.setProperty('--cx', `${rand(-8, 8).toFixed(1)}px`);
    el.addEventListener('animationend', () => el.remove());
    document.body.appendChild(el);
  }

  /**
   * Giving Kys something from its page: an item of the inventory follows the pointer, Kys watches
   * it, and for food opens its mouth wider as it comes near. Dropped on Kys, it's eaten, played
   * with or worn; dropped elsewhere, it goes back. A click on what it wears takes it off.
   */
  function kysDrag(m, view, e) {
    const S = m.island;
    const tile = e.target.closest('[data-kys-item]');
    const item = tile && S.kys?.items.find((i) => i.id === tile.dataset.kysItem);
    const face = view.querySelector('.n-kys-face');
    if (!item || !face || e.button !== 0) return;
    e.preventDefault();
    tile.setPointerCapture(e.pointerId);
    const eyes = face.querySelector('.notch-eyes');
    const from = { x: e.clientX, y: e.clientY };
    const mouth = () => {
      const r = face.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 + 8 };
    };
    const reach = (x, y) => { const c = mouth(); return Math.hypot(x - c.x, y - c.y); };
    let ghost = null;
    const move = (ev) => {
      if (!ghost) {
        if (Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < 5) return; // a click, so far
        ghost = document.createElement('div');
        ghost.className = 'kys-drag';
        ghost.textContent = KYS_ICON[item.id];
        document.body.appendChild(ghost);
        tile.classList.add('dragging');
        S.kysDragging = true;
        faceMood(face, item.kind === 'food' ? 'surprised' : 'curious');
      }
      ghost.style.left = `${ev.clientX}px`;
      ghost.style.top = `${ev.clientY}px`;
      faceAim(view, ev.clientX, ev.clientY);
      const d = reach(ev.clientX, ev.clientY);
      if (item.kind === 'food') mouthOpen(eyes, Math.max(0, Math.min(1, 1 - (d - 25) / 110)));
      ghost.classList.toggle('near', d < 50);
    };
    const end = (ev) => {
      tile.removeEventListener('pointermove', move);
      tile.removeEventListener('pointerup', end);
      tile.removeEventListener('pointercancel', end);
      tile.classList.remove('dragging');
      S.kysDragging = false;
      if (!S.hover) setTimeout(() => { if (!S.hover && !S.typing) setExpanded(m, false); }, m.conf['collapse-delay']);
      if (!ghost) {
        if (tile.classList.contains('worn')) api.kys.wear(null).catch((err) => kysError(m, view, err));
        return;
      }
      if (ev.type === 'pointercancel' || reach(ev.clientX, ev.clientY) > 55) {
        // Not for it: back where it was.
        const r = tile.getBoundingClientRect();
        ghost.classList.add('back');
        ghost.style.left = `${r.left + r.width / 2}px`;
        ghost.style.top = `${r.top + r.height / 2}px`;
        setTimeout(() => ghost.remove(), 260);
        mouthOpen(eyes, 0);
        faceMood(face, 'neutral');
        return;
      }
      const c = mouth();
      ghost.classList.add('given');
      ghost.style.left = `${c.x}px`;
      ghost.style.top = `${c.y}px`;
      setTimeout(() => ghost.remove(), 180);
      S.handFedAt = performance.now();
      const call = item.kind === 'food' ? api.kys.feed(item.id) : item.kind === 'toy' ? api.kys.play() : api.kys.wear(item.id);
      if (item.kind !== 'food') faceMood(face, 'happy', 1800);
      call.catch((err) => {
        mouthOpen(eyes, 0);
        faceMood(face, 'sad', 1500);
        kysError(m, view, err);
      });
    };
    tile.addEventListener('pointermove', move);
    tile.addEventListener('pointerup', end);
    tile.addEventListener('pointercancel', end);
  }

  /** Playing while its page is open: a ball bouncing across the page, the face following it. */
  function facePlay(m) {
    const view = m.island.notch.current;
    const face = view?.querySelector('.n-kys-face');
    if (!face) return;
    const ball = document.createElement('div');
    ball.className = 'kys-ball';
    ball.textContent = '⚽';
    document.body.appendChild(ball);
    faceMood(face, 'happy', 3600);
    const t0 = performance.now(), duration = 3600;
    const step = (now) => {
      const u = (now - t0) / duration;
      if (u >= 1 || !view.isConnected) {
        ball.remove();
        return;
      }
      const r = view.getBoundingClientRect(), f = face.getBoundingClientRect();
      const x = r.left + r.width / 2 + Math.sin(u * Math.PI * 4) * (r.width / 2 - 30);
      const y = f.bottom + 16 - Math.abs(Math.sin(u * Math.PI * 9)) * 14;
      ball.style.left = `${x}px`;
      ball.style.top = `${y}px`;
      ball.style.rotate = `${Math.round(u * 1080)}deg`;
      faceAim(view, x, y);
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // --- Views --------------------------------------------------------------------------------
  // At rest on a side of the screen ("side-shape"): a round bubble (the time, the equalizer while
  // something plays), or the island standing up, its text turned with it (notch.css). Opening it,
  // events and notifications stay the same as anywhere else.
  const sideShape = (m) => (!isSide() ? '' : m.conf['side-shape'] === 'vertical' ? 'vertical' : 'bubble');

  function compactView(m) {
    const md = activeMedia(m);
    const now = dayjs();
    const shape = sideShape(m);
    const dot = m.island.unread > 0 ? '<span class="n-dot"></span>' : '';
    if (shape === 'bubble') {
      return {
        key: `compact|bubble|${md ? 'media' : 'idle'}|${m.island.unread > 0}`,
        size: 'compact',
        shape,
        html: `<div class="n-compact n-bubble"><span class="n-time" data-morph="time"></span>${md ? eq(md.playing) : ''}${dot}</div>`,
        update(el) {
          el.querySelector('.n-time').textContent = now.format(m.conf['time-format']);
          setEq(el.querySelector('.eq'), !!md?.playing);
        },
      };
    }
    // Standing up, the text is turned: no shared elements with the open island (they'd fly across sideways).
    const morph = (name) => (shape ? '' : ` data-morph="${name}"`);
    return {
      key: `compact|${shape}|${md ? 'media' : 'idle'}|${m.island.unread > 0}`,
      size: 'compact',
      shape,
      html: `<div class="n-compact${shape ? ' n-vertical' : ''}${md ? ' with-media' : ''}">${md ? `<span class="n-slot">${trackInfo(md, 'sm', false)}</span>` : ''}`
        + `<span class="n-time"${morph('time')}></span><span class="n-date"${morph('date')}></span>`
        + `${md ? eq(md.playing, !shape) : ''}${dot}</div>`,
      update(el) {
        el.querySelector('.n-time').textContent = now.format(m.conf['time-format']);
        el.querySelector('.n-date').textContent = now.format(m.conf['date-format']);
        setEq(el.querySelector('.eq'), !!md?.playing);
        if (md) updateTrack(el, md, 'sm', false);
        fitCompact(el);
      },
    };
  }

  function confWidth(m) { return Number(m.conf.width) > 0 ? Number(m.conf.width) : null; }
  // The resting island's length along its edge, option "width" (px; null: as long as what it shows;
  // a bubble stays round). What doesn't fit goes, the date first, then the album art and the
  // equalizer: the time always stays (notch.css).
  function applyWidth(m, width) {
    const S = m.island, n = S.notch.el;
    n.classList.toggle('fixed-w', width != null);
    if (width != null) n.style.setProperty('--compact-w', `${Math.round(width)}px`);
    else n.style.removeProperty('--compact-w');
    if (S.notch.current) fitCompact(S.notch.current);
    S.notch.resize();
  }
  function fitCompact(view) {
    const c = view.querySelector(':scope > .n-compact:not(.n-bubble)');
    if (!c) return;
    c.classList.remove('no-date', 'no-media');
    if (!c.closest('.notch.fixed-w')) return;
    const standing = c.classList.contains('n-vertical');
    const over = () => (standing ? c.scrollHeight > c.clientHeight + 1 : c.scrollWidth > c.clientWidth + 1);
    for (const cls of ['no-date', 'no-media']) {
      if (!over()) return;
      c.classList.add(cls);
    }
  }
  /** The shortest the resting island can be: its time and a little room around it. */
  function minWidth(view) {
    const c = view?.querySelector(':scope > .n-compact:not(.n-bubble)'), time = c?.querySelector('.n-time');
    if (!time) return 60;
    return Math.ceil((c.classList.contains('n-vertical') ? time.offsetHeight : time.offsetWidth) + 28);
  }

  function expandedView(m) {
    const S = m.island;
    if (S.page === 'notifs') return historyView(m);
    if (S.page === 'calendar') return calendarView(m);
    if (S.page === 'kys') return kysView(m);
    if (S.page === 'spotlight') return spotlightView(m);
    const md = S.data.media?.has ? S.data.media : null;
    const now = dayjs();
    return {
      key: `expanded|${md ? 'media' : 'none'}|${claudeState(S)}|${claudeWindows(S.data.claude)}`,
      size: 'expanded',
      html: `<div class="n-expanded">
        <div class="n-head"><span class="n-date-long" data-morph="date"></span><div class="n-head-right">
          <button class="n-kysbtn" title="Kys"><span class="mini-kys" data-morph="kys"><i></i><i></i></span></button>
          <button class="n-gear" title="${t('island.settings')}">${icon('settings')}</button>
          <button class="n-bell" title="${t('island.notifications')}">${icon('bell')}<span class="n-badge"></span></button>
          <span class="n-time-big" data-morph="time"></span></div></div>
        ${md ? `<div class="n-media">
          <div class="n-slot">${trackInfo(md, 'lg', true)}</div>
          ${eq(md.playing)}
        </div>
        <div class="n-progress"><span class="n-pos"></span><div class="n-track"><div class="n-fill"></div></div><span class="n-dur"></span></div>
        <div class="n-controls">
          <button data-media="prev">${icon('skip-back')}</button>
          <button data-media="play-pause" class="n-play"><i class="icon"></i></button>
          <button data-media="next">${icon('skip-forward')}</button>
        </div>` : `<div class="n-empty">${t('island.nothing_playing')}</div>`}
        <div class="n-stats">
          <span class="n-chip" data-stat="cpu">${icon('cpu')}<b></b></span>
          <span class="n-chip n-toggle" data-stat="memory" title="${esc(t('island.stat_toggle'))}">${icon('memory-stick')}<b></b></span>
          <span class="n-chip n-toggle${(S.statAlt || statAlt()).network ? ' up' : ''}" data-stat="network" title="${esc(t('island.stat_toggle'))}">${icon('arrow-down')}<b></b></span>
        </div>
        ${claudeRow(S)}
        <div class="n-chip n-vol"><i class="icon" data-mute></i><input type="range" min="0" max="100"><b></b></div>
      </div>`,
      mount(el) {
        el.querySelector('.n-bell').onclick = () => openHistory(m);
        // A click on the RAM switches between % and GB, on the network between download and upload:
        // the value rolls over to the other one (and the network's arrow turns round, notch.css).
        el.querySelector('.n-stats').onclick = (e) => {
          const chip = e.target.closest('.n-toggle'), name = chip?.dataset.stat;
          if (!name) return;
          const alt = statAlt();
          alt[name] = !alt[name];
          try { localStorage.setItem('stats', JSON.stringify(alt)); } catch { /* no storage: not remembered */ }
          S.statAlt = alt;
          const value = chip.querySelector('b'), before = rollFrom(value);
          render(m);
          rollText(value, before);
        };
        // Kys's page swells out of its button (Notch.swell), its eyes flying to its face (data-morph).
        el.querySelector('.n-kysbtn').onclick = (e) => { S.notch.swellNext = { from: e.currentTarget }; S.page = 'kys'; render(m); };
        el.querySelector('.n-gear').onclick = () => { setExpanded(m, false); api.action('settings'); };
        el.querySelector('.n-date-long').onclick = () => openCalendar(m);
        el.querySelectorAll('.n-claude-refresh').forEach((b) => {
          b.onclick = () => {
            S.claudeSpinAt = Date.now();
            b.classList.add('spinning');
            clearTimeout(S.claudeSpinTimer);
            S.claudeSpinTimer = setTimeout(() => stopClaudeSpin(S), 8000);
            api.action('claude-refresh');
          };
        });
        el.querySelectorAll('[data-media]').forEach((b) => {
          b.onclick = () => api.action('media', b.dataset.media);
        });
        const track = el.querySelector('.n-track');
        if (track) {
          track.onclick = (e) => {
            const cur = S.data.media;
            if (!cur?.duration) return;
            const r = track.getBoundingClientRect();
            api.action('media', 'seek', clamp((e.clientX - r.left) / r.width, 0, 1) * cur.duration);
          };
        }
        const range = el.querySelector('input[type=range]');
        // While dragging, the volume shown follows the slider; once it ends, however it ends
        // (released, the island closing, the mouse leaving it...), back to the current volume.
        S.dragging = false;
        const release = () => {
          if (!S.dragging) return;
          S.dragging = false;
          syncVolume(el, S.data.audio);
        };
        range.addEventListener('pointerdown', (e) => {
          S.dragging = true;
          range.setPointerCapture?.(e.pointerId); // keeps the drag past the island's edge
        });
        for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) range.addEventListener(type, release);
        range.addEventListener('input', () => {
          el.querySelector('.n-vol b').textContent = range.value;
          range.style.setProperty('--v', `${range.value}%`);
          api.action('audio', Number(range.value));
        });
        el.querySelector('[data-mute]').onclick = () => api.action('audio', 'mute');
      },
      update(el) {
        const d = S.data;
        el.querySelector('.n-date-long').textContent = now.format(m.conf['date-long-format']);
        el.querySelector('.n-time-big').textContent = now.format(m.conf['time-format']);
        const badge = el.querySelector('.n-badge');
        badge.textContent = S.unread > 9 ? '9+' : S.unread;
        badge.hidden = !S.unread;
        el.querySelector('.n-kysbtn').classList.toggle('hungry', (S.kys?.food ?? 100) < 30); // asking for food
        const cur = d.media;
        if (cur?.has && el.querySelector('.n-media')) {
          updateTrack(el, cur, 'lg', true);
          const pos = mediaPosition(cur);
          el.querySelector('.n-pos').textContent = fmtDuration(pos);
          el.querySelector('.n-dur').textContent = cur.duration ? fmtDuration(cur.duration) : '';
          el.querySelector('.n-fill').style.width = `${cur.duration ? (pos / cur.duration) * 100 : 0}%`;
          // Live / stream without a duration: no progress bar.
          el.querySelector('.n-progress').hidden = !(cur.duration >= 1);
          setIcon(el.querySelector('.n-play .icon'), cur.playing ? 'pause' : 'play');
          setEq(el.querySelector('.eq'), cur.playing);
        }
        const chip = (name, text) => { el.querySelector(`[data-stat="${name}"] b`).textContent = text; };
        chip('cpu', d.cpu ? `${d.cpu.usage}%` : '–');
        const alt = S.statAlt || (S.statAlt = statAlt());
        const gb = (v) => Number(v).toLocaleString(window.i18n.lang, { maximumFractionDigits: 1 });
        chip('memory', !d.memory ? '–' : alt.memory ? t('island.memory_gb', { used: gb(d.memory.used), total: gb(d.memory.total) }) : `${d.memory.percentage}%`);
        chip('network', !d.network?.connected ? t('island.offline') : alt.network ? d.network.up : d.network.down);
        el.querySelector('[data-stat="network"]').classList.toggle('up', !!alt.network); // its arrow turns round
        updateClaude(el, d.claude);
        if (d.audio) {
          setIcon(el.querySelector('[data-mute]'), d.audio.muted ? 'volume-x' : 'volume-2');
          if (!S.dragging) syncVolume(el, d.audio);
        }
      },
    };
  }

  /** How the RAM and the network show (see the stats' click): remembered. */
  function statAlt() {
    try { return JSON.parse(localStorage.getItem('stats')) || {}; } catch { return {}; }
  }

  function volumeView(a) {
    return {
      key: 'transient|volume',
      size: 'wide',
      html: `<div class="n-wide"><i class="icon"></i><div class="n-bar"><div class="n-bar-fill"></div></div><span class="n-num"></span></div>`,
      update(el) {
        const v = a.muted ? 0 : a.volume;
        setIcon(el.querySelector('.icon'), a.muted ? 'volume-x' : v < 34 ? 'volume' : v < 67 ? 'volume-1' : 'volume-2');
        el.querySelector('.n-bar-fill').style.width = `${v}%`;
        el.querySelector('.n-num').textContent = a.muted ? t('island.muted') : v;
      },
    };
  }

  function trackView(md) {
    return {
      key: 'transient|track',
      size: 'wide',
      html: `<div class="n-wide track"><div class="n-slot">${trackInfo(md, 'md', true)}</div>${eq(true)}</div>`,
      update(el) { updateTrack(el, md, 'md', true); },
    };
  }

  // --- Track change: the art + title block slides ------------------------------------------
  // The old one leaves to the left, the new one comes from the right; the rest of the view stays.
  // A track is the engine's "track" number: the same video told by KemHome then by Windows
  // (another source, another title) is the same track, not a new one.
  const trackId = (md) => String(md.track ?? md.key);

  function trackInfo(md, size, withMeta) {
    const meta = withMeta
      ? `<div class="n-meta"><div class="n-title" data-morph="title">${esc(md.title)}</div>`
        + `<div class="n-artist" data-morph="artist">${esc(md.artist || appName(md.app))}</div></div>`
      : '';
    return `<div class="n-info" data-track="${esc(trackId(md))}">${cover(md, size)}${meta}</div>`;
  }

  function updateTrack(el, md, size, withMeta) {
    const slot = el.querySelector('.n-slot');
    const cur = slot?.querySelector('.n-info:not(.leaving)');
    if (!slot || !cur) return;
    if (cur.dataset.track !== trackId(md)) return slideTrack(slot, cur, trackInfo(md, size, withMeta));
    // Same track: the album art that arrived (or changed with the source) and the words are
    // swapped in place, no slide.
    const img = cur.querySelector('.n-cover');
    if ((img.getAttribute('src') || '') !== (md.thumb || '')) img.outerHTML = cover(md, size);
    if (withMeta) {
      fadeText(cur.querySelector('.n-title'), md.title);
      fadeText(cur.querySelector('.n-artist'), md.artist || appName(md.app));
    }
  }

  function fadeText(el, text) {
    if (!el || el.textContent === text) return;
    el.textContent = text;
    if (shown(el) && !stillMotion()) el.animate([{ opacity: 0, filter: 'blur(2px)' }, { opacity: 1, filter: 'blur(0)' }], { duration: 260, easing: 'ease-out' });
  }

  function slideTrack(slot, old, html) {
    slot.insertAdjacentHTML('beforeend', html);
    const next = slot.lastElementChild;
    old.classList.add('leaving');
    old.querySelectorAll('[data-morph]').forEach((e) => e.removeAttribute('data-morph')); // a single shared element
    old.animate(
      [{ transform: 'translateX(0)', opacity: 1, filter: 'blur(0)' }, { transform: 'translateX(-48px)', opacity: 0, filter: 'blur(3px)' }],
      { duration: 280, easing: 'cubic-bezier(.5, 0, .75, 0)', fill: 'forwards' },
    ).finished.then(() => old.remove()).catch(() => old.remove());
    next.animate(
      [{ transform: 'translateX(48px)', opacity: 0, filter: 'blur(3px)' }, { transform: 'translateX(0)', opacity: 1, filter: 'blur(0)' }],
      { duration: 460, delay: 90, easing: 'cubic-bezier(.3, 1.25, .5, 1)', fill: 'backwards' },
    );
  }

  function batteryView(b) {
    return {
      key: `transient|battery|${b.plugged}`,
      size: 'wide',
      html: `<div class="n-wide ${b.plugged ? 'n-good' : ''}">${icon(b.plugged ? 'battery-charging' : 'battery')}`
        + `<span class="n-label">${t(b.plugged ? 'island.charging' : 'island.on_battery')}</span><span class="n-num">${b.capacity}%</span></div>`,
    };
  }

  function networkView(n) {
    return {
      key: `transient|network|${n.connected}`,
      size: 'wide',
      html: n.connected
        ? `<div class="n-wide n-good">${icon(n.type === 'wifi' ? 'wifi' : 'ethernet-port')}<span class="n-label">${t('island.connected')}</span><span class="n-num">${esc(n.essid || n.ifname || '')}</span></div>`
        : `<div class="n-wide n-bad">${icon('wifi-off')}<span class="n-label">${t('island.network_lost')}</span></div>`,
    };
  }

  // --- Claude usage -------------------------------------------------------------------------
  // 'off': option disabled / no data; 'ok': gauges; otherwise a message (expired token...).
  const claudeState = (S) => (!S.claudeOn || !S.data.claude ? 'off' : S.data.claude.ok ? 'ok' : S.data.claude.reason);
  const claudeLevel = (p) => (p >= 90 ? 'critical' : p >= 75 ? 'warning' : '');
  // Windows the plan has: some plans (Ultra) no longer have the 5 h session, only the week.
  const claudeWindows = (c) => ['session', 'week'].filter((k) => c?.[k]);

  function claudeReset(ts, short) {
    if (!ts) return '';
    const min = Math.max(0, Math.round((ts - Date.now()) / 60000));
    if (short) return min < 60 ? t('time.in_minutes', { n: min }) : t('time.in_hours', { h: Math.floor(min / 60), m: String(min % 60).padStart(2, '0') });
    return dayjs(ts).format('ddd HH:mm');
  }

  function claudeRow(S) {
    const state = claudeState(S);
    if (state === 'off' || state === 'absent') return '';
    if (state === 'rate-limited') {
      const at = S.data.claude.retryAt ? t('claude.retry_at', { time: dayjs(S.data.claude.retryAt).format('HH:mm') }) : '';
      return `<div class="n-claude muted"><i class="icon icon-sparkle"></i><span>${t('claude.rate_limited')}${at}</span><button class="n-claude-refresh" title="${t('claude.refresh')}"><i class="icon icon-refresh-cw"></i></button></div>`;
    }
    if (state !== 'ok') {
      return `<div class="n-claude muted"><i class="icon icon-sparkle"></i><span>${t('claude.open_claude_code')}</span></div>`;
    }
    const gauge = (key, label) => `<div class="n-claude-gauge" data-claude="${key}">
        <div class="n-claude-top"><span>${label}</span><b></b></div>
        <div class="n-claude-track"><div class="n-claude-fill"></div></div>
        <div class="n-claude-reset"></div></div>`;
    const c = S.data.claude;
    const plan = c.plan ? ` ${c.plan.charAt(0).toUpperCase()}${c.plan.slice(1)}` : '';
    return `<div class="n-claude">
        <div class="n-claude-head"><i class="icon icon-sparkle"></i><span class="n-claude-plan">Claude${esc(plan)}</span>
          <span class="n-claude-account">${esc(c.account || '')}</span><span class="n-claude-age"></span><button class="n-claude-refresh" title="${t('claude.refresh')}"><i class="icon icon-refresh-cw"></i></button></div>
        <div class="n-claude-gauges">${claudeWindows(c).map((k) => gauge(k, t(`claude.${k}`))).join('')}</div>
      </div>`;
  }

  function stopClaudeSpin(S) {
    const wait = Math.max(0, 600 - (Date.now() - (S.claudeSpinAt || 0)));
    clearTimeout(S.claudeSpinTimer);
    S.claudeSpinTimer = setTimeout(() => {
      // It finishes its turn rather than snapping back upright.
      S.notch.current?.querySelectorAll('.n-claude-refresh.spinning').forEach((b) => {
        const stop = () => b.classList.remove('spinning');
        b.querySelector('.icon')?.addEventListener('animationiteration', stop, { once: true });
        setTimeout(stop, 900); // a turn takes .8 s (notch.css)
      });
    }, wait);
  }

  function updateClaude(el, c) {
    if (!c?.ok) return;
    const age = el.querySelector('.n-claude-age');
    if (age) age.textContent = c.fetchedAt ? `· ${ago(c.fetchedAt)}` : '';
    for (const key of ['session', 'week']) {
      const g = el.querySelector(`[data-claude="${key}"]`);
      const w = c[key];
      if (!g || !w) continue;
      g.querySelector('b').textContent = `${w.percent} %`;
      g.querySelector('.n-claude-fill').style.width = `${Math.min(100, w.percent)}%`;
      g.className = `n-claude-gauge ${claudeLevel(w.percent)}`;
      g.querySelector('.n-claude-reset').textContent = w.resetsAt ? t('claude.resets', { when: claudeReset(w.resetsAt, key === 'session') }) : '';
    }
  }

  // `key`: 'session', or 'week' when the plan has no 5 h session.
  function claudeAlertView(c, key, reached) {
    const w = c[key];
    const reset = w.resetsAt ? dayjs(w.resetsAt).format(key === 'session' ? 'HH:mm' : 'ddd HH:mm') : '';
    const label = key === 'session' ? (reached ? 'claude.limit_reached' : 'claude.session_80') : (reached ? 'claude.week_limit_reached' : 'claude.week_80');
    return {
      key: `transient|claude|${key}|${reached}`,
      size: 'wide',
      html: `<div class="n-wide ${reached ? 'n-bad' : 'n-claude-alert'}"><i class="icon icon-sparkle"></i>`
        + `<span class="n-label">${t(label)}</span>`
        + `<span class="n-num">${reached ? `${reset}` : `${w.percent} %`}</span></div>`,
    };
  }

  function workspaceView(ws) {
    return {
      key: `transient|ws|${ws.name}`,
      size: 'wide',
      html: `<div class="n-wide">${icon('layout-grid')}<span class="n-label">${t('island.desktop', { name: esc(ws.displayName || ws.name) })}</span></div>`,
    };
  }

  // --- Spotlight (Win+Space) ---------------------------------------------------------------------
  // Win+Space (the engine keeps it from Windows, option "spotlight") opens the island as a search
  // bar, with the keyboard: the Start menu's apps, a calculation (Enter copies its result), a link,
  // the web. With nothing typed, the apps opened last. ↑↓ (Tab) choose, Enter opens, Escape (Win+
  // Space again, a click elsewhere) closes and gives the keyboard back to the window that had it.
  const SPOT_ICON = 32; // CSS px of an app's icon (notch.css)
  const SPOT_APPS = 8; // apps at most in the results
  const SPOT_RECENT = 5;
  // Entries of the Start menu that aren't what's looked for (uninstallers, docs, websites...).
  const SPOT_META = /uninstall|desinstall|readme|read me|\bhelp\b|\baide\b|documentation|manual|manuel|release notes|notes de version|licen[cs]e|website|site web/;
  const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  function toggleSpotlight(m) {
    const S = m.island;
    if (S.page === 'spotlight' && S.expanded) return closeSpotlight(m);
    if (S.kysFree || S.moving) { api.typing(false); return; } // busy elsewhere: the keyboard goes back
    S.spot = { q: '', sel: 0, results: [], at: Date.now() };
    S.page = 'spotlight';
    if (!S.expanded) setExpanded(m, true); else render(m);
    api.spotlight.apps().then((list) => spotApps(m, list)).catch(() => {});
  }

  /** `back`: false when what was opened (an app, a page) takes the keyboard. */
  function closeSpotlight(m, back = true) {
    const S = m.island;
    if (S.page !== 'spotlight') return;
    stopTyping(m, back);
    setExpanded(m, false);
  }

  /** The apps' list from the engine, ready to search: names without accents or case, their words
   *  and initials ("vsc" for Visual Studio Code). */
  function spotApps(m, list) {
    const S = m.island;
    if (!S || !Array.isArray(list)) return;
    S.spotApps = list.map((a) => {
      const key = fold(a.name), words = key.split(/[^a-z0-9]+/).filter(Boolean);
      return { ...a, key, words, initials: words.map((w) => w[0]).join(''), meta: SPOT_META.test(key) };
    });
    if (S.page === 'spotlight' && S.notch.current?.querySelector('.n-spot')) drawSpot(m, S.notch.current);
  }

  /** Apps opened from the Spotlight: how many times and when (they come first, and with nothing typed). */
  function spotUsage() {
    try { return JSON.parse(localStorage.getItem('spotlight')) || {}; } catch { return {}; }
  }
  function spotUsed(id) {
    const usage = spotUsage();
    usage[id] = { n: (usage[id]?.n || 0) + 1, at: Date.now() };
    try { localStorage.setItem('spotlight', JSON.stringify(usage)); } catch { /* no storage: not remembered */ }
  }

  /** How well an app's name matches what's typed (folded): whole name, its start, a word's start,
   *  its initials, anywhere, all the words typed, then its letters in order. -1: not at all. */
  function appScore(a, q) {
    const n = a.key;
    let s;
    if (n === q) s = 1000;
    else if (n.startsWith(q)) s = 900;
    else if (a.words.some((w) => w.startsWith(q))) s = 760;
    else if (q.length > 1 && a.initials.startsWith(q)) s = 720;
    else if (n.includes(q)) s = 520 - n.indexOf(q);
    else {
      const terms = q.split(/\s+/).filter(Boolean);
      if (terms.length > 1 && terms.every((t) => n.includes(t))) s = 460;
      else {
        // Its letters in order, from the start of a word, not too spread out ("chrme": Chrome).
        const letters = q.replace(/\s+/g, '');
        if (letters.length < 3) return -1;
        let at = -1;
        for (let k = 0; k < n.length && at < 0; k++) if (n[k] === letters[0] && (k === 0 || !/[a-z0-9]/.test(n[k - 1]))) at = k;
        if (at < 0) return -1;
        let gaps = 0;
        for (const c of letters.slice(1)) {
          const k = n.indexOf(c, at + 1);
          if (k < 0) return -1;
          gaps += k - at - 1;
          at = k;
        }
        if (gaps > Math.max(3, letters.length * 2)) return -1;
        s = 300 - gaps * 6;
      }
    }
    return s - n.length * 0.5 - (a.meta ? 300 : 0);
  }

  /** A calculation typed ("2+3*4", "15% * 80", "sqrt(2)", "2^10", "3,5 × 2"): its result, or null
   *  (a number alone isn't one). Unfinished parentheses count as closed, so it shows while typing. */
  function calculate(q) {
    const s = q.trim().replace(/^=/, '').replace(/×/g, '*').replace(/÷/g, '/').replace(/,/g, '.').replace(/\s+/g, '').toLowerCase();
    if (!/\d/.test(s) || !/[-+*/^%(]|[a-z]/.test(s.replace(/^[-+]/, ''))) return null;
    const FN = { sqrt: Math.sqrt, sin: Math.sin, cos: Math.cos, tan: Math.tan, ln: Math.log, log: Math.log10, abs: Math.abs, exp: Math.exp, round: Math.round, floor: Math.floor, ceil: Math.ceil };
    const CONST = { pi: Math.PI, e: Math.E };
    let i = 0;
    const fail = () => { throw new Error('calc'); };
    const expr = () => {
      let v = term();
      while (s[i] === '+' || s[i] === '-') { const op = s[i++]; const r = term(); v = op === '+' ? v + r : v - r; }
      return v;
    };
    const term = () => {
      let v = unary();
      for (;;) {
        const c = s[i];
        if (c === '*' || c === '/') { i++; const r = unary(); v = c === '*' ? v * r : v / r; }
        else if (c && /[\d.(a-z]/.test(c)) v *= unary(); // 2pi, 3(1+2)
        else return v;
      }
    };
    const unary = () => (s[i] === '-' ? (i++, -unary()) : s[i] === '+' ? (i++, unary()) : power());
    const power = () => { const b = postfix(); return s[i] === '^' ? (i++, Math.pow(b, unary())) : b; };
    const postfix = () => { let v = primary(); while (s[i] === '%') { i++; v /= 100; } return v; };
    const primary = () => {
      if (s[i] === '(') { i++; const v = expr(); if (s[i] === ')') i++; else if (i < s.length) fail(); return v; }
      const num = /^(\d+\.?\d*|\.\d+)/.exec(s.slice(i));
      if (num) { i += num[0].length; return parseFloat(num[0]); }
      const name = /^[a-z]+/.exec(s.slice(i))?.[0];
      if (!name) return fail();
      i += name.length;
      if (name in CONST) return CONST[name];
      if (name in FN && s[i] === '(') return FN[name](primary());
      return fail();
    };
    try {
      const v = expr();
      return i === s.length && Number.isFinite(v) ? Number(v.toPrecision(12)) : null;
    } catch { return null; }
  }

  /** A link typed ("github.com", "localhost:3000/x", "https://..."): the address to open, or null. */
  function asUrl(q) {
    const s = q.trim();
    if (!s || /\s/.test(s)) return null;
    if (/^https?:\/\/\S+$/i.test(s)) return s;
    const host = /^(localhost|(\d{1,3}\.){3}\d{1,3}|([a-z\d-]+\.)+[a-z]{2,24})(:\d+)?([/?#]\S*)?$/i;
    return host.test(s) ? `${/^(localhost|\d)/i.test(s) ? 'http' : 'https'}://${s}` : null;
  }

  function spotResults(m) {
    const S = m.island, q = S.spot.q.trim(), apps = S.spotApps || [], usage = spotUsage();
    const app = (a) => ({ kind: 'app', id: a.id, title: a.name, sub: t('spot.app') });
    if (!q) {
      const byId = new Map(apps.map((a) => [a.id, a]));
      return Object.entries(usage).filter(([id]) => byId.has(id)).sort((a, b) => b[1].at - a[1].at)
        .slice(0, SPOT_RECENT).map(([id]) => ({ ...app(byId.get(id)), sub: t('spot.recent') }));
    }
    const fq = fold(q);
    const found = apps.map((a) => {
      const s = appScore(a, fq);
      return s < 0 ? null : { a, s: s + Math.min(150, 40 * Math.log2(1 + (usage[a.id]?.n || 0))) };
    }).filter(Boolean).sort((x, y) => y.s - x.s).slice(0, SPOT_APPS);
    const out = [];
    const value = calculate(q);
    if (value != null) {
      const shown = value.toLocaleString(window.i18n.lang, { maximumFractionDigits: 10 });
      out.push({ kind: 'calc', title: shown, sub: `${q.trim().replace(/^=/, '')} =`, icon: 'calculator', copy: value.toLocaleString(window.i18n.lang, { maximumFractionDigits: 10, useGrouping: false }) });
    }
    // A name's start or a word's start beats a link (a dot in an app's name: "Node.js").
    const strong = found.filter((f) => f.s >= 700);
    out.push(...strong.map((f) => app(f.a)));
    const url = asUrl(q);
    if (url) out.push({ kind: 'url', title: url.replace(/^https?:\/\//i, ''), sub: t('spot.link'), icon: 'link', url });
    out.push(...found.filter((f) => f.s < 700).map((f) => app(f.a)));
    const engine = m.conf['spotlight-search'] || 'https://www.google.com/search?q=%s';
    out.push({ kind: 'web', title: q, sub: t('spot.web'), icon: 'globe', url: engine.replace('%s', encodeURIComponent(q)) });
    return out;
  }

  const spotIcons = new Map(); // app id → data URL ('' : none)

  function spotIcon(r) {
    if (r.kind !== 'app') return `<span class="n-spot-ico sym">${icon(r.icon)}</span>`;
    const url = spotIcons.get(r.id);
    if (url) return `<span class="n-spot-ico"><img src="${url}" alt=""></span>`;
    const letter = esc((r.title || '?').trim().charAt(0).toUpperCase());
    return `<span class="n-spot-ico letter" data-icon="${esc(r.id)}" style="background:hsl(${hueOf(r.title)} 50% 42%)">${letter}</span>`;
  }

  /** The results, the chosen one marked. The apps' icons come from the engine, once each. */
  function drawSpot(m, view) {
    const S = m.island, sp = S.spot;
    const list = view.querySelector('.n-spot-list');
    if (!list || !sp) return;
    sp.results = spotResults(m);
    sp.sel = Math.min(sp.sel, Math.max(0, sp.results.length - 1));
    view.querySelector('.n-spot').classList.toggle('has-results', sp.results.length > 0);
    list.innerHTML = sp.results.map((r, i) => `<div class="n-spot-item ${r.kind}${i === sp.sel ? ' sel' : ''}" data-i="${i}">${spotIcon(r)}`
      + `<span class="n-spot-text"><b>${esc(r.title)}</b><em>${esc(r.sub)}</em></span>`
      + `<span class="n-spot-enter">${icon(r.kind === 'calc' ? 'copy' : 'corner-down-left')}</span></div>`).join('');
    fitSpot(view);
    keepInList(list, list.querySelector('.sel'));
    requestAnimationFrame(() => S.notch.resize());
    const missing = [...new Set(sp.results.filter((r) => r.kind === 'app' && !spotIcons.has(r.id)).map((r) => r.id))];
    if (!missing.length) return;
    missing.forEach((id) => spotIcons.set(id, '')); // asked once
    api.spotlight.icons(missing, Math.round(SPOT_ICON * (window.devicePixelRatio || 1))).then((icons) => {
      for (const [id, url] of Object.entries(icons || {})) spotIcons.set(id, url);
      const now = S.notch.current;
      now?.querySelectorAll('.n-spot-ico[data-icon]').forEach((el) => {
        const url = spotIcons.get(el.dataset.icon);
        if (!url) return;
        el.className = 'n-spot-ico';
        el.removeAttribute('style');
        el.innerHTML = `<img src="${url}" alt="">`;
      });
    }).catch(() => {});
  }

  /** The results fit in the window (the island can't be taller than it): beyond, they scroll. */
  function fitSpot(view) {
    const list = view.querySelector('.n-spot-list');
    list.style.maxHeight = '';
    const over = view.offsetHeight - (window.innerHeight - 24);
    if (over > 0) list.style.maxHeight = `${Math.max(96, list.offsetHeight - over)}px`;
  }

  /** The chosen result scrolled into the list's view (the list only: scrollIntoView would also
   *  scroll the island's clipped inside while it's still growing). */
  function keepInList(list, row) {
    if (!row) return;
    const l = list.getBoundingClientRect(), r = row.getBoundingClientRect();
    if (r.top < l.top) list.scrollTop -= l.top - r.top;
    else if (r.bottom > l.bottom) list.scrollTop += r.bottom - l.bottom;
  }

  function spotMove(m, view, by) {
    const sp = m.island.spot;
    if (!sp.results.length) return;
    sp.sel = (sp.sel + by + sp.results.length) % sp.results.length;
    view.querySelectorAll('.n-spot-item').forEach((el) => el.classList.toggle('sel', Number(el.dataset.i) === sp.sel));
    keepInList(view.querySelector('.n-spot-list'), view.querySelector('.n-spot-item.sel'));
  }

  function spotChoose(m, view, i) {
    const S = m.island, r = S.spot.results[i];
    if (!r) return;
    if (r.kind === 'app') {
      spotUsed(r.id);
      api.spotlight.open(r.id);
      return closeSpotlight(m, false);
    }
    if (r.kind === 'url' || r.kind === 'web') {
      api.action('open', r.url);
      return closeSpotlight(m, false);
    }
    // A calculation: its result copied (through the input itself if the clipboard API says no),
    // shown for a moment, then the keyboard goes back.
    const input = view.querySelector('.n-spot input');
    const viaInput = () => {
      const was = input.value;
      input.value = r.copy;
      input.select();
      const ok = document.execCommand('copy');
      input.value = was;
      if (!ok) throw new Error('copy');
    };
    (navigator.clipboard ? navigator.clipboard.writeText(r.copy) : Promise.reject()).catch(viaInput).then(() => {
      const row = view.querySelector(`.n-spot-item[data-i="${i}"]`);
      if (row) {
        row.querySelector('em').textContent = t('spot.copied');
        row.querySelector('.n-spot-enter').innerHTML = icon('check');
        row.classList.add('done');
      }
      setTimeout(() => closeSpotlight(m), 650);
    }).catch(() => closeSpotlight(m));
  }

  function spotlightView(m) {
    const S = m.island;
    return {
      key: 'spotlight',
      size: 'expanded',
      html: `<div class="n-expanded n-spot-view"><div class="n-spot">
        <label class="n-spot-bar">${icon('search')}<input type="text" spellcheck="false" autocomplete="off" placeholder="${esc(t('spot.placeholder'))}"></label>
        <div class="n-spot-list"></div>
      </div></div>`,
      mount(el) {
        const input = el.querySelector('input');
        // The input keeps the keyboard: clicking a result (or beside) doesn't take it away from it.
        el.addEventListener('mousedown', (e) => { if (e.target !== input) e.preventDefault(); });
        // (Without scrolling: the island is still growing, its clipped inside would scroll to the input.)
        const focus = () => input.focus({ preventScroll: true });
        const take = () => {
          S.typing = true;
          api.typing(true).then(focus, focus);
        };
        take();
        input.addEventListener('pointerdown', () => { if (!document.hasFocus()) take(); }); // Windows didn't give it: a click does
        input.addEventListener('focus', () => { S.typing = true; });
        // The keyboard gone elsewhere (a click outside the island, another window): it closes. (The
        // window losing it leaves the input the page's active element: the page's focus tells.)
        input.addEventListener('blur', () => setTimeout(() => lostFocus(m, el), 0));
        input.addEventListener('input', () => {
          S.spot.q = input.value;
          S.spot.sel = 0;
          drawSpot(m, el);
        });
        input.addEventListener('keydown', (e) => {
          if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) { e.preventDefault(); spotMove(m, el, 1); }
          else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) { e.preventDefault(); spotMove(m, el, -1); }
          else if (e.key === 'Enter') { e.preventDefault(); spotChoose(m, el, S.spot.sel); }
          else if (e.key === 'Escape') { e.preventDefault(); closeSpotlight(m); }
        });
        const list = el.querySelector('.n-spot-list');
        list.addEventListener('mousemove', (e) => { // the mouse moving (not the list moving under it) chooses
          const row = e.target.closest('.n-spot-item');
          if (row && Number(row.dataset.i) !== S.spot.sel) spotMove(m, el, Number(row.dataset.i) - S.spot.sel);
        });
        list.addEventListener('click', (e) => {
          const row = e.target.closest('.n-spot-item');
          if (row) spotChoose(m, el, Number(row.dataset.i));
        });
        drawSpot(m, el);
      },
      update(el) {
        // Every half second, in case no blur came (the keyboard never given to it, or taken away
        // without the page hearing of it). Not inside the island's update: it closes it.
        if (Date.now() - (S.spot?.at || 0) > 1200 && !document.hasFocus()) setTimeout(() => lostFocus(m, el), 0);
      },
    };
  }

  function lostFocus(m, el) {
    const S = m.island;
    const input = el.querySelector('.n-spot input');
    if (S.page !== 'spotlight' || S.notch.current !== el || (document.hasFocus() && document.activeElement === input)) return;
    closeSpotlight(m, false);
  }

  // --- Calendar (click on the date) ------------------------------------------------------------
  function openCalendar(m) {
    const S = m.island;
    S.page = 'calendar';
    S.calMonth = dayjs().startOf('month');
    if (!S.expanded) setExpanded(m, true); else render(m);
  }

  function calendarView(m) {
    const S = m.island;
    return {
      key: 'calendar',
      size: 'expanded',
      html: `<div class="n-expanded n-calendar-view">
        <div class="n-hist-head">
          <button class="n-back" title="${t('island.back')}">${icon('chevron-left')}</button>
          <span class="n-hist-title n-cal-title"></span>
          <button class="n-cal-today" title="${t('island.today')}">${icon('calendar-check')}</button>
          <button class="n-cal-prev" title="${t('island.prev_month')}">${icon('chevron-up')}</button>
          <button class="n-cal-next" title="${t('island.next_month')}">${icon('chevron-down')}</button>
        </div>
        <div class="n-cal-slot"></div>
      </div>`,
      mount(el) {
        el.querySelector('.n-back').onclick = () => { S.page = 'main'; render(m); };
        const go = (delta) => {
          const target = delta ? S.calMonth.add(delta, 'month') : dayjs().startOf('month');
          if (target.isSame(S.calMonth, 'month')) return;
          const dir = target.isAfter(S.calMonth) ? 1 : -1;
          S.calMonth = target;
          drawCalendar(el, S, dir);
        };
        el.querySelector('.n-cal-prev').onclick = () => go(-1);
        el.querySelector('.n-cal-next').onclick = () => go(1);
        el.querySelector('.n-cal-today').onclick = () => go(0);
        // Mouse wheel: previous / next month (instead of the volume).
        let lastWheel = 0;
        el.querySelector('.n-cal-slot').addEventListener('wheel', (e) => {
          e.stopPropagation();
          if (Date.now() - lastWheel < 300) return; // one wheel notch = one month
          lastWheel = Date.now();
          go(e.deltaY < 0 ? -1 : 1);
        }, { passive: true });
        drawCalendar(el, S, 0);
      },
      update(el) {
        // Midnight: the highlighted day changes.
        if (el.dataset.today !== dayjs().format('YYYY-MM-DD')) drawCalendar(el, S, 0);
      },
    };
  }

  // Month grid (weeks from Monday to Sunday, days of the neighboring months dimmed).
  // dir: 1 / -1 → the old month slides up / down while the new one comes in.
  function drawCalendar(el, S, dir) {
    const month = S.calMonth;
    const today = dayjs();
    el.dataset.today = today.format('YYYY-MM-DD');
    const title = month.format('MMMM YYYY');
    el.querySelector('.n-cal-title').textContent = title.charAt(0).toUpperCase() + title.slice(1);
    el.querySelector('.n-cal-today').classList.toggle('hidden', month.isSame(today, 'month'));
    const first = month.startOf('month');
    const start = first.subtract((first.day() + 6) % 7, 'day');
    const weeks = Math.ceil(((first.day() + 6) % 7 + month.daysInMonth()) / 7);
    let cells = t('island.weekdays').split(',').map((d) => `<span class="n-cal-wd">${d}</span>`).join('');
    for (let i = 0; i < weeks * 7; i++) {
      const d = start.add(i, 'day');
      const cls = ['n-cal-day', !d.isSame(month, 'month') && 'other', d.day() % 6 === 0 && 'weekend', d.isSame(today, 'day') && 'today'].filter(Boolean).join(' ');
      cells += `<span class="${cls}">${d.date()}</span>`;
    }
    const slot = el.querySelector('.n-cal-slot');
    const old = slot.querySelector('.n-cal-grid:not(.leaving)');
    slot.insertAdjacentHTML('beforeend', `<div class="n-cal-grid">${cells}</div>`);
    const next = slot.lastElementChild;
    if (old && dir) {
      old.classList.add('leaving');
      old.animate([{ transform: 'none', opacity: 1 }, { transform: `translateY(${-24 * dir}px)`, opacity: 0 }], { duration: 200, easing: 'ease-in', fill: 'forwards' })
        .finished.then(() => old.remove()).catch(() => old.remove());
      next.animate([{ transform: `translateY(${24 * dir}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 380, delay: 60, easing: 'cubic-bezier(.3, 1.25, .5, 1)', fill: 'backwards' });
    } else if (old) {
      old.remove();
    }
    requestAnimationFrame(() => S.notch.resize()); // 5 or 6 weeks: the notch adjusts
  }

  // --- Notification history -------------------------------------------------------------
  function openHistory(m) {
    const S = m.island;
    S.page = 'notifs';
    S.unread = 0;
    S.history = null;
    render(m);
    api.notifications().then((list) => {
      if (S.page !== 'notifs') return;
      S.history = list;
      S.historyLoad = (S.historyLoad || 0) + 1;
      render(m);
    });
  }

  // Opens the notification's app (like a click in Windows) and removes it from the center.
  function openNotif(n) {
    api.action('notif-open', { aumid: n.aumid, launch: n.launch });
    api.action('notif-remove', n.nid);
  }

  // Removes a history item with a short animation, without reloading the list.
  function removeHistoryItem(m, el, n) {
    const S = m.island;
    S.history = S.history.filter((x) => x !== n);
    el.style.height = `${el.offsetHeight}px`;
    requestAnimationFrame(() => el.classList.add('removing'));
    setTimeout(() => {
      const box = el.parentElement;
      el.remove();
      // A single message, once the last item is really gone (several animations can end together).
      if (box && !box.querySelector('.n-hist-item, .n-empty')) box.insertAdjacentHTML('beforeend', `<div class="n-empty">${t('island.no_notifications')}</div>`);
      S.notch.resize();
    }, 220);
  }

  function ago(ts) {
    const sec = (Date.now() - ts) / 1000;
    if (sec < 60) return t('time.just_now');
    if (sec < 3600) return t('time.minutes_ago', { n: Math.floor(sec / 60) });
    if (sec < 86400) return t('time.hours_ago', { n: Math.floor(sec / 3600) });
    return dayjs(ts).format('D MMM HH:mm');
  }

  function historyView(m) {
    const S = m.island;
    const list = S.history;
    const items = !list ? `<div class="n-empty">${t('island.loading')}</div>`
      : !list.length ? `<div class="n-empty">${t('island.no_notifications')}</div>`
      : list.map((n, i) => `<div class="n-hist-item" data-idx="${i}">${notifIcon(n)}<div class="n-notif-main">
          <div class="n-notif-head"><span class="n-notif-app">${esc(n.app)}</span><span class="n-notif-time" data-at="${n.at}"></span></div>
          <div class="n-title">${esc(n.title)}</div>
          ${n.body ? `<div class="n-notif-text">${esc(n.body)}</div>` : ''}
        </div><button class="n-close" title="${t('island.delete')}">${icon('x')}</button></div>`).join('');
    return {
      key: `notifs|${list ? S.historyLoad : 'loading'}`,
      size: 'expanded',
      html: `<div class="n-expanded n-history-view">
        <div class="n-hist-head">
          <button class="n-back" title="${t('island.back')}">${icon('chevron-left')}</button>
          <span class="n-hist-title">${t('island.notifications')}</span>
          <button class="n-clear" title="${t('island.clear_all')}">${icon('trash-2')}</button>
          <button class="n-center" title="${t('island.notification_center')}">${icon('panel-right-open')}</button>
        </div>
        <div class="n-history">${items}</div>
      </div>`,
      mount(el) {
        const snapshot = list || [];
        el.querySelector('.n-back').onclick = () => { S.page = 'main'; render(m); };
        el.querySelector('.n-center').onclick = () => { setExpanded(m, false); api.action('notification-center'); };
        el.querySelector('.n-clear').onclick = () => {
          api.action('notif-clear');
          el.querySelectorAll('.n-hist-item').forEach((item) => removeHistoryItem(m, item, snapshot[item.dataset.idx]));
        };
        el.querySelector('.n-history').onclick = (e) => {
          const item = e.target.closest('.n-hist-item');
          if (!item || item.classList.contains('removing')) return;
          const n = snapshot[item.dataset.idx];
          if (!e.target.closest('.n-close')) openNotif(n);
          else api.action('notif-remove', n.nid);
          removeHistoryItem(m, item, n);
        };
      },
      update(el) {
        el.querySelectorAll('[data-at]').forEach((t) => { t.textContent = ago(Number(t.dataset.at)); });
      },
    };
  }

  // Stable color per app for the initial badge.
  const hueOf = (str) => [...str].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

  function notifIcon(n) {
    return n.icon
      ? `<img class="n-notif-icon" src="${n.icon}">`
      : `<span class="n-notif-icon letter" style="background:hsl(${hueOf(n.app)} 55% 45%)">${esc((n.app || '?').charAt(0).toUpperCase())}</span>`;
  }

  function notificationView(n) {
    const icon = notifIcon(n);
    return {
      key: `notif|${n.id}`,
      size: 'card',
      html: `<div class="n-notif">${icon}<div class="n-notif-main">
          <div class="n-notif-head"><span class="n-notif-app">${esc(n.app)}</span><span class="n-notif-time">${t('island.now')}</span></div>
          <div class="n-title">${esc(n.title)}</div>
          ${n.body ? `<div class="n-notif-text">${esc(n.body)}</div>` : ''}
        </div><button class="n-close" title="${t('island.close')}">${`<i class="icon icon-x"></i>`}</button></div>`,
      data: n,
    };
  }

  let messageId = 0;
  function messageView(msg) {
    return {
      key: `transient|msg|${++messageId}`,
      size: 'wide',
      html: `<div class="n-wide message">${icon(msg.icon || 'bell')}<span class="n-label">${esc(msg.text)}</span></div>`,
    };
  }
})();
