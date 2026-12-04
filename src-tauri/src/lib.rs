//! Kysland: a Dynamic Island (and optional status bar) for Windows.
mod audio;
mod autostart;
mod brain;
mod config;
mod glaze;
mod hub;
mod i18n;
mod kys;
mod media;
mod notifs;
mod spotlight;
mod system;
mod touchpad;
mod util;
mod win32;

use i18n::{t, tf};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// Clickable area reported by the page, in CSS pixels relative to the window.
#[derive(Clone, Copy, PartialEq, Deserialize)]
struct Rect { x: f64, y: f64, w: f64, h: f64 }

/// One transparent window per screen, holding the island (and the bar modules, if any).
struct Bar {
    label: String,
    hwnd: isize,
    index: usize,
    primary: bool,
    monitor: (i32, i32, i32, i32), // x, y, width, height (physical pixels)
    /// The screen's scale (DPI).
    dpi: f64,
    /// Physical pixels per CSS pixel of its page: the screen's scale times the island's zoom.
    scale: f64,
    appbar: Option<win32::AppBar>,
    rects: Vec<Rect>,
    notch: Option<Rect>,
    interactive: bool,
    fullscreen: bool,
    /// What's around the island is mostly black: the page draws an outline.
    dark: bool,
    /// The island can hide right now (compact, not showing a notification...).
    dodgeable: bool,
    /// Hidden after a slow approach: the island's rect at that moment.
    dodge: Option<Rect>,
    /// The next approach will be judged (the cursor went far enough away since the last one).
    dodge_armed: bool,
    /// The hidden island catches the mouse again (grown, eyes roaming: they can be clicked).
    grab: bool,
    /// The mouse button went down over the island: it keeps the mouse until it's released (drags).
    press_inside: bool,
    /// Eyes peeking into the resting island: the page wants the cursor position.
    watch: bool,
    watch_seen: bool,
    /// Auto-hide: the cursor is on this screen, near the island (so the island shows).
    near: bool,
    /// Auto-hide: since when the cursor is too far (the island hides a moment later).
    far_since: Option<Instant>,
    /// Kys pulled out of the island and running free (option "kys-grab"): the window covers the
    /// whole screen, the island neither dodges nor auto-hides, and the page follows the cursor.
    free: bool,
    /// Kys of glass running free, with the Liquid Glass theme: where it is (the glass loop copies
    /// the screen around it, for its pill to bend it).
    lens: Option<Rect>,
    /// The island being moved (island.js): the window covers the whole screen meanwhile.
    moving: bool,
}

#[derive(Default)]
struct Shared {
    cfg: Value,
    bars: Vec<Bar>,
    layout: String,
    /// The island's zoom its windows have (island_zoom).
    zoom: f64,
    hide_osd: bool,
    /// Approaches slower than this (CSS px/s) hide the island; `None`: option turned off.
    dodge_speed: Option<f64>,
    /// Eyes in the hidden island (they need the cursor position).
    dodge_eyes: bool,
    /// Auto-hide: the island shows only with the cursor this close (CSS px); `None`: always shown.
    auto_hide: Option<f64>,
    wallpaper: Option<String>,
    autostart_on: bool,
}

static SHARED: Mutex<Option<Shared>> = Mutex::new(None);
static BAR_COUNTER: AtomicUsize = AtomicUsize::new(0);

fn with<R>(f: impl FnOnce(&mut Shared) -> R) -> R { f(SHARED.lock().unwrap().get_or_insert_with(Shared::default)) }

/// Config keys whose change requires recreating the windows (the island's "size" zooms them in
/// place: zoom_bars).
const LAYOUT_KEYS: [&str; 5] = ["position", "height", "monitors", "popup-space", "reserve"];

/// The island's "size" (%, 100: as designed) as a zoom of its windows: everything in them is that
/// much bigger or smaller, the room they take on the screen too (their CSS pixels are worth that
/// much more: `Bar::scale`).
fn island_zoom(cfg: &Value) -> f64 {
    (config::island_conf(cfg)["size"].as_f64().unwrap_or(100.0) / 100.0).clamp(0.5, 2.0)
}

/// The island's "width" (its length at rest along its edge, CSS px) as written in the config:
/// 0 (or null) for as long as what it shows.
fn island_width(width: f64) -> Result<Value, String> {
    match width {
        w if w == 0.0 => Ok(Value::Null),
        w if (40.0..=4000.0).contains(&w) => Ok(json!(w.round() as i64)),
        w => Err(format!("width out of range (40 to 4000 px, or 0): {w}")),
    }
}

fn resources(app: &AppHandle) -> PathBuf { app.path().resource_dir().unwrap_or_default() }

/// The user's style sheet; `v` busts the WebView cache.
fn styles() -> Value {
    json!({ "style": config::style_file(), "v": util::now_ms() })
}

/// Message shown in the island (config errors, scripts using --island="...").
fn island_message(text: &str, icon: &str) {
    util::log(text);
    hub::emit("island", json!({ "text": text, "icon": icon }));
}

// --- Windows (one per screen) -----------------------------------------------------------------------

/// Screens in the order used by "monitors" (left to right), and the main screen's position.
fn sorted_monitors(app: &AppHandle) -> (Vec<tauri::Monitor>, Option<(i32, i32)>) {
    let mut monitors = app.available_monitors().unwrap_or_default();
    monitors.sort_by_key(|m| (m.position().x, m.position().y));
    (monitors, app.primary_monitor().ok().flatten().map(|m| (m.position().x, m.position().y)))
}

/// Screens for the menu and the settings: index, readable name, size, main screen or not.
fn screen_list(app: &AppHandle) -> Vec<Value> {
    let (monitors, primary) = sorted_monitors(app);
    let names = win32::monitor_names();
    monitors.iter().enumerate().map(|(i, m)| {
        let gdi = m.name().cloned().unwrap_or_default();
        let name = names.get(&gdi).filter(|n| !n.is_empty()).cloned().unwrap_or_else(|| gdi.trim_start_matches(r"\\.\").to_owned());
        json!({
            "index": i, "name": name, "width": m.size().width, "height": m.size().height,
            "primary": Some((m.position().x, m.position().y)) == primary,
        })
    }).collect()
}

fn create_bars(app: &AppHandle, cfg: &Value) {
    let (monitors, primary) = sorted_monitors(app);
    let chosen: Vec<(usize, &tauri::Monitor)> = match &cfg["monitors"] {
        Value::Array(list) => list.iter().filter_map(|i| i.as_u64()).filter_map(|i| monitors.get(i as usize).map(|m| (i as usize, m))).collect(),
        Value::String(s) if s == "all" => monitors.iter().enumerate().collect(),
        _ => monitors.iter().enumerate().filter(|(_, m)| Some((m.position().x, m.position().y)) == primary).collect(),
    };
    let zoom = island_zoom(cfg);
    for (index, m) in chosen {
        let label = format!("bar-{}", BAR_COUNTER.fetch_add(1, Ordering::SeqCst));
        let built = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
            .title("Kysland")
            .transparent(true)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .shadow(false)
            .resizable(false)
            .focused(false)
            .visible(false)
            .build();
        let Ok(win) = built else { continue };
        let Ok(h) = win.hwnd() else { continue };
        let hwnd = h.0 as isize;
        win32::make_tool_window(hwnd);
        if zoom != 1.0 { let _ = win.set_zoom(zoom); }
        let (p, s) = (m.position(), m.size());
        let mut bar = Bar {
            label, hwnd, index, primary: Some((p.x, p.y)) == primary,
            monitor: (p.x, p.y, s.width as i32, s.height as i32), dpi: m.scale_factor(), scale: m.scale_factor() * zoom,
            appbar: (cfg["reserve"] == true && matches!(edge_of(cfg), "top" | "bottom")).then(|| win32::AppBar::register(hwnd)),
            rects: vec![], notch: None, interactive: false, fullscreen: false, dark: false,
            dodgeable: false, dodge: None, dodge_armed: false, grab: false, press_inside: false, watch: false, watch_seen: false, near: true, far_since: None, free: false, lens: None, moving: false,
        };
        position_bar(&mut bar, cfg);
        let _ = win.set_ignore_cursor_events(true);
        let _ = win.show();
        with(|s| s.bars.push(bar));
    }
}

/// The screen edge the island (and the bar) sits on: "top", "bottom", "left" or "right".
fn edge_of(cfg: &Value) -> &str {
    match cfg["position"].as_str() { Some(e @ ("bottom" | "left" | "right")) => e, _ => "top" }
}

/// How far along its edge the island sits, 0 to 1 (0.5: the middle).
fn along_of(cfg: &Value) -> f64 {
    config::island_conf(cfg)["along"].as_f64().unwrap_or(0.5).clamp(0.0, 1.0)
}

fn position_bar(bar: &mut Bar, cfg: &Value) {
    let rc = bar_rect(bar, cfg);
    win32::place_window(bar.hwnd, rc, !bar.fullscreen);
}

/// Where a bar's window goes: its strip (the bar and the room below it for the island; on a side,
/// a band wide enough for the expanded island), or the whole screen while Kys runs free or while
/// the island is being moved.
fn bar_rect(bar: &mut Bar, cfg: &Value) -> (i32, i32, i32, i32) {
    let (x, y, w, h) = bar.monitor;
    if bar.free || bar.moving { return (x, y, w, h); }
    let height = cfg["height"].as_f64().unwrap_or(32.0);
    let popup = cfg["popup-space"].as_f64().unwrap_or(420.0);
    let total = ((height + popup) * bar.scale).round() as i32;
    let side = ((height + popup).max(640.0) * bar.scale).round().min(w as f64) as i32;
    match edge_of(cfg) {
        "left" => return (x, y, side, h),
        "right" => return (x + w - side, y, side, h),
        _ => {}
    }
    let bottom = cfg["position"] == "bottom";
    let monitor = windows::Win32::Foundation::RECT { left: x, top: y, right: x + w, bottom: y + h };
    let rc = match bar.appbar.as_mut() {
        Some(ab) => ab.set_pos(bottom, monitor, (height * bar.scale).round() as i32),
        None => monitor,
    };
    let top = if bottom { rc.bottom - total } else { rc.top };
    (x, top, w, total)
}

/// The island's size changed (and nothing else of the layout): its windows zoomed and resized in
/// place, without making them again (they'd blink while it's being resized with the mouse).
fn zoom_bars(app: &AppHandle, cfg: &Value, zoom: f64) {
    let placed: Vec<_> = with(|s| s.bars.iter_mut().map(|bar| {
        bar.scale = bar.dpi * zoom;
        (bar.label.clone(), bar.hwnd, bar_rect(bar, cfg), !bar.fullscreen)
    }).collect());
    for (label, hwnd, rc, topmost) in placed {
        if let Some(w) = app.get_webview_window(&label) { let _ = w.set_zoom(zoom); }
        win32::place_window(hwnd, rc, topmost);
    }
}

fn destroy_bars(app: &AppHandle) {
    let bars = with(|s| std::mem::take(&mut s.bars));
    for bar in bars {
        drop(bar.appbar); // ABM_REMOVE
        if let Some(w) = app.get_webview_window(&bar.label) { let _ = w.destroy(); }
    }
}

fn bar_hwnds() -> Vec<isize> { with(|s| s.bars.iter().map(|b| b.hwnd).collect()) }

// --- Applying the config ------------------------------------------------------------------------

fn reload(app: &AppHandle, force_layout: bool) {
    let cfg = match config::load() {
        Ok(c) => c,
        Err(e) => return island_message(&e, "triangle-alert"),
    };
    i18n::set(i18n::resolve(cfg["language"].as_str()));
    let layout = LAYOUT_KEYS.iter().map(|k| cfg[*k].to_string()).collect::<Vec<_>>().join("|");
    let zoom = island_zoom(&cfg);
    let (relayout, rezoom) = with(|s| (force_layout || s.bars.is_empty() || s.layout != layout, s.zoom != zoom));
    with(|s| { s.cfg = cfg.clone(); s.layout = layout; s.zoom = zoom; });
    if relayout {
        destroy_bars(app);
        create_bars(app, &cfg);
    } else {
        if rezoom { zoom_bars(app, &cfg, zoom); }
        hub::emit("reload", Value::Null);
    }
    start_pollers(&cfg);
    apply_system(app, &cfg);
    update_tray(app);
    settings_changed(app);
}

fn apply_system(app: &AppHandle, cfg: &Value) {
    let island = config::island_conf(cfg);
    let a = app.clone();
    let spot = config::island_name(cfg).is_some() && island["spotlight"] != false;
    spotlight::set_hotkey(spot, move |close| spotlight_key(&a, close));
    touchpad::set_enabled(spot && island["spotlight-pinch"] != false);
    let hide_osd = config::island_name(cfg).is_some() && island["hide-windows-osd"] != false;
    let dodge_speed = (config::island_name(cfg).is_some() && island["dodge"] != false)
        .then(|| island["dodge-speed"].as_f64().unwrap_or(450.0));
    let dodge_eyes = island["dodge-eyes"] != false;
    let auto_hide = (config::island_name(cfg).is_some() && island["auto-hide"] == true)
        .then(|| island["auto-hide-distance"].as_f64().unwrap_or(300.0));
    with(|s| { s.hide_osd = hide_osd; s.dodge_speed = dodge_speed; s.dodge_eyes = dodge_eyes; s.auto_hide = auto_hide; });
    if hide_osd { win32::hide_volume_osd(); } else { win32::restore_volume_osd(); }
    audio::set_key_hook(hide_osd.then(|| island["volume-step"].as_u64().unwrap_or(2) as u32));
    if let Some(w) = cfg["wallpaper"].as_str() {
        if with(|s| s.wallpaper.as_deref() != Some(w)) {
            let file = config::config_dir().join(w.replacen('~', &config::home().to_string_lossy(), 1));
            if file.exists() {
                win32::set_wallpaper(&file.to_string_lossy());
                with(|s| s.wallpaper = Some(w.to_owned()));
            } else {
                island_message(&tf("msg.wallpaper_missing", &[("path", &file.display().to_string())]), "image");
            }
        }
    }
}

/// Starts the pollers used by the configured modules (stopped at the next reload).
fn start_pollers(cfg: &Value) {
    let epoch = hub::next_generation();
    let mut need: std::collections::HashMap<&str, f64> = std::collections::HashMap::new();
    let mut want = |topic: &'static str, secs: f64| {
        let e = need.entry(topic).or_insert(secs);
        if secs < *e { *e = secs; }
    };
    let mut kemhome = None;
    let mut glaze_on = false;
    for name in config::all_modules(cfg) {
        let kind = name.split(['/', '#']).next().unwrap_or("");
        let iv = cfg[&name]["interval"].as_f64();
        match kind {
            "island" => {
                let c = &cfg[&name];
                for (t, s) in [("audio", 1.0), ("media", 1.0), ("battery", 20.0), ("network", 2.0), ("cpu", 2.0), ("memory", 3.0)] { want(t, s); }
                if c["notifications"] != false { want("notification", 1.0); }
                if c["claude"] == true && system::claude_installed() { want("claude", c["claude-interval"].as_f64().unwrap_or(60.0)); }
                kemhome = match &c["kemhome"] { Value::Bool(false) => None, Value::String(s) => Some(s.clone()), _ => Some("http://localhost:8080".into()) };
                glaze_on = true;
            }
            "workspaces" | "mode" => glaze_on = true,
            "cpu" => want("cpu", iv.unwrap_or(2.0)),
            "memory" => want("memory", iv.unwrap_or(3.0)),
            "disk" => want("disk", iv.unwrap_or(30.0)),
            "battery" => want("battery", iv.unwrap_or(20.0)),
            "network" => want("network", iv.unwrap_or(2.0)),
            "audio" => want("audio", 1.0),
            "window" => want("window", 0.25),
            "media" => want("media", 1.0),
            _ => {}
        }
    }
    hub::retain(&need.keys().copied().collect::<Vec<_>>());
    for (topic, secs) in need {
        match topic {
            "cpu" => system::cpu(epoch, secs),
            "memory" => system::memory(epoch, secs),
            "disk" => system::disk(epoch, secs),
            "battery" => system::battery(epoch, secs),
            "network" => system::network(epoch, secs),
            "window" => system::window(epoch, bar_hwnds),
            "claude" => system::claude(epoch, secs),
            "audio" => audio::start(),
            "media" => media::start(epoch, kemhome.clone()),
            "notification" => notifs::start(epoch),
            _ => {}
        }
    }
    if glaze_on { glaze::start(epoch); }
}

// --- Background loop: mouse, fullscreen, z-order -----------------------------------------------------

/// Clicks through a Kysland window or not, from a thread of its own: Windows applies it even while
/// the main thread is busy waiting (a window being created...), which would otherwise leave the
/// window catching every click over the top of the screen.
fn click_through(h: isize, on: bool) {
    static TX: OnceLock<std::sync::mpsc::Sender<(isize, bool)>> = OnceLock::new();
    let tx = TX.get_or_init(|| {
        let (tx, rx) = std::sync::mpsc::channel::<(isize, bool)>();
        std::thread::spawn(move || for (h, on) in rx { win32::set_click_through(h, on) });
        tx
    });
    let _ = tx.send((h, on));
}

/// The sync command being run by the main thread, and since when (for the log when it's stuck).
static RUNNING: Mutex<Option<(String, Instant)>> = Mutex::new(None);

/// Checks on the main thread every half second: stuck for more than 2 s, it goes in the log (with
/// the command it was running). A settings window whose page hasn't loaded after 8 s is recreated.
fn watchdog(app: AppHandle) {
    std::thread::spawn(move || {
        let answered = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
        let (mut asked_at, mut stuck) = (Instant::now(), false);
        let mut retried = false;
        loop {
            std::thread::sleep(Duration::from_millis(500));
            if answered.load(Ordering::SeqCst) {
                if stuck { util::log(&format!("main thread free again after {:.1} s", asked_at.elapsed().as_secs_f64())); }
                stuck = false;
                answered.store(false, Ordering::SeqCst);
                asked_at = Instant::now();
                let a = answered.clone();
                if app.run_on_main_thread(move || a.store(true, Ordering::SeqCst)).is_err() { return; }
            } else if !stuck && asked_at.elapsed() > Duration::from_secs(2) {
                stuck = true;
                let running = RUNNING.lock().unwrap().as_ref().map(|(c, t)| format!("{c} for {:.1} s", t.elapsed().as_secs_f64()));
                util::log(&format!("main thread stuck for 2 s (command: {})", running.as_deref().unwrap_or("none")));
            }
            let loading = *SETTINGS_LOADING.lock().unwrap();
            if let Some((since, tab)) = loading && since.elapsed() > Duration::from_secs(8) {
                SETTINGS_LOADING.lock().unwrap().take();
                if retried {
                    util::log("settings page still blank after a second try");
                    continue;
                }
                retried = true;
                util::log("settings page not loaded after 8 s: recreating the window");
                let a = app.clone();
                later(&app, move || {
                    let shown = a.get_webview_window("settings").is_some_and(|w| {
                        let shown = w.is_visible().unwrap_or(false);
                        let _ = w.destroy();
                        shown
                    });
                    let b = a.clone();
                    later(&a, move || {
                        create_settings(&b);
                        if shown { open_settings_at(&b, tab); }
                    });
                });
            }
        }
    });
}

/// The window covers the top of the screen but only captures the mouse over the areas reported
/// by the page (island, popups, modules): anywhere else, clicks go through to the windows below.
fn background_loop(app: AppHandle) {
    std::thread::spawn(move || {
        let (mut fs_at, mut top_at, mut shell_at, mut backdrop_at) = (Instant::now(), Instant::now(), Instant::now(), Instant::now());
        let mut last_notch: std::collections::HashMap<String, Rect> = std::collections::HashMap::new();
        let mut trail: std::collections::VecDeque<(Instant, i32, i32)> = std::collections::VecDeque::new();
        let mut was_held = false;
        let (mut kys_at, mut moved_at) = (Instant::now(), Instant::now());
        loop {
            std::thread::sleep(Duration::from_millis(30));
            let (cx, cy) = win32::cursor_pos();
            let held = win32::primary_button_down();
            let pressed = held && !was_held;
            if trail.back().is_some_and(|p| p.1 != cx || p.2 != cy) { moved_at = Instant::now(); }
            if kys_at.elapsed() >= Duration::from_secs(60) {
                kys_at = Instant::now();
                let active = moved_at.elapsed() < Duration::from_secs(60);
                std::thread::spawn(move || kys::tick(active)); // file write off the loop
            }
            was_held = held;
            let now = Instant::now();
            trail.push_back((now, cx, cy));
            while trail.front().is_some_and(|p| now - p.0 > Duration::from_millis(250)) { trail.pop_front(); }
            let speed = trail_speed(&trail);
            let mut toggles: Vec<(String, bool)> = Vec::new();
            let mut dodges: Vec<(String, bool)> = Vec::new();
            let mut gazes: Vec<(String, f64, f64)> = Vec::new();
            let mut presences: Vec<(String, bool)> = Vec::new();
            let moved = trail.len() < 2 || trail[trail.len() - 2].1 != cx || trail[trail.len() - 2].2 != cy;
            with(|s| {
                let (dodge_speed, eyes, auto_hide) = (s.dodge_speed, s.dodge_eyes, s.auto_hide);
                let (edge, along) = (edge_of(&s.cfg).to_owned(), along_of(&s.cfg));
                for bar in &mut s.bars {
                    let Some(rc) = win32::window_rect(bar.hwnd) else { continue };
                    // Cursor in CSS pixels of the window.
                    let (px, py) = ((cx - rc.left) as f64 / bar.scale, (cy - rc.top) as f64 / bar.scale);
                    let free = bar.free; // Kys out of the island: no dodging nor auto-hide meanwhile
                    let busy = free || bar.moving; // ...nor while the island is being moved
                    if !busy && let Some(near) = presence_step(bar, auto_hide, (&edge, along), (cx, cy), rc, (px, py), now) { presences.push((bar.label.clone(), near)); }
                    let change = if busy { None } else { dodge_step(bar, dodge_speed, px, py, speed / bar.scale) };
                    if let Some(on) = change { dodges.push((bar.label.clone(), on)); }
                    // The hidden island no longer gets mouse events: its eyes follow the cursor through the engine.
                    // (and to the eyes peeking into the resting island, from the moment they show up)
                    let peeking_now = bar.watch && !bar.watch_seen;
                    bar.watch_seen = bar.watch;
                    if ((eyes && bar.dodge.is_some()) || bar.watch || free) && (moved || change.is_some() || peeking_now) {
                        gazes.push((bar.label.clone(), px, py));
                    }
                    // A hidden island lets clicks through to what's behind it.
                    let over = !bar.fullscreen && bar.rects.iter()
                        .filter(|r| bar.dodge.is_none() || bar.grab || Some(**r) != bar.notch)
                        .any(|r| px >= r.x && px < r.x + r.w && py >= r.y && py < r.y + r.h);
                    // A press that started over the island keeps it until the button is released,
                    // like any window: dragging the volume slider can go past the island.
                    if pressed { bar.press_inside = bar.interactive; }
                    if !held { bar.press_inside = false; }
                    let inside = over || (bar.press_inside && !bar.fullscreen);
                    if inside != bar.interactive {
                        bar.interactive = inside;
                        if inside { bar.dodge_armed = false; } // reached normally: no dodging on the way out
                        toggles.push((bar.label.clone(), inside));
                    }
                }
            });
            for (label, inside) in toggles {
                if let Some(w) = app.get_webview_window(&label) {
                    let _ = w.set_ignore_cursor_events(!inside); // applied by the main thread...
                    if let Ok(h) = w.hwnd() { click_through(h.0 as isize, !inside); } // ...and right now
                }
                if !inside { let _ = app.emit("pointer-left", json!({ "label": label })); }
            }
            for (label, on) in dodges { let _ = app.emit("dodge", json!({ "label": label, "on": on })); }
            for (label, x, y) in gazes { let _ = app.emit("gaze", json!({ "label": label, "x": x, "y": y })); }
            for (label, near) in presences { let _ = app.emit("presence", json!({ "label": label, "near": near })); }
            // Fullscreen: the foreground window exactly matches the screen (within 1 px).
            if fs_at.elapsed() >= Duration::from_millis(400) {
                fs_at = Instant::now();
                let enabled = with(|s| s.cfg["hide-on-fullscreen"] != false);
                let rc = if enabled { win32::foreground_rect(&bar_hwnds()) } else { None };
                let changes: Vec<(String, isize, bool)> = with(|s| s.bars.iter_mut().filter_map(|b| {
                    let (x, y, w, h) = b.monitor;
                    let covers = rc.is_some_and(|r| (r.left - x).abs() <= 1 && (r.top - y).abs() <= 1 && (r.right - x - w).abs() <= 1 && (r.bottom - y - h).abs() <= 1);
                    (covers != b.fullscreen).then(|| { b.fullscreen = covers; (b.label.clone(), b.hwnd, covers) })
                }).collect());
                for (label, hwnd, full) in changes {
                    if let Some(w) = app.get_webview_window(&label) {
                        let _ = w.set_always_on_top(!full);
                        if full { let _ = w.hide(); } else { let _ = w.show(); win32::raise_topmost(hwnd); }
                    }
                }
            }
            // Lost topmost position (window created while the session was starting...).
            if top_at.elapsed() >= Duration::from_secs(1) {
                top_at = Instant::now();
                for hwnd in with(|s| s.bars.iter().filter(|b| !b.fullscreen).map(|b| b.hwnd).collect::<Vec<_>>()) {
                    if win32::is_buried(hwnd) { win32::raise_topmost(hwnd); }
                }
            }
            // Outline ("outline": "auto"): on when at least 80% of the area around the island is black,
            // off below 70% so it doesn't flicker over moving content.
            if backdrop_at.elapsed() >= Duration::from_millis(400) {
                backdrop_at = Instant::now();
                let bars: Vec<(String, isize, (i32, i32, i32, i32), f64, Rect, bool)> = with(|s| {
                    if config::island_conf(&s.cfg)["outline"].is_boolean() { return vec![]; }
                    s.bars.iter().filter(|b| !b.fullscreen)
                        .filter_map(|b| Some((b.label.clone(), b.hwnd, b.monitor, b.scale, b.notch?, b.dark))).collect()
                });
                last_notch.retain(|label, _| bars.iter().any(|b| &b.0 == label));
                for (label, hwnd, monitor, scale, notch, dark) in bars {
                    // Only judged once the island stopped moving (hover, events...): mid-animation,
                    // the reported rect lags behind and the island itself would be sampled.
                    let steady = last_notch.insert(label.clone(), notch) == Some(notch);
                    if !steady { continue; }
                    let Some(ratio) = win32::window_rect(hwnd).and_then(|rc| backdrop_ratio(rc, monitor, scale, notch)) else { continue };
                    let now_dark = ratio >= if dark { 0.7 } else { 0.8 };
                    if now_dark == dark { continue; }
                    with(|s| if let Some(b) = s.bars.iter_mut().find(|b| b.label == label) { b.dark = now_dark; });
                    let _ = app.emit("backdrop", json!({ "label": label, "dark": now_dark }));
                }
            }
            // Explorer may recreate the volume flyout.
            if shell_at.elapsed() >= Duration::from_millis(1500) {
                shell_at = Instant::now();
                if with(|s| s.hide_osd) { win32::hide_volume_osd(); }
            }
        }
    });
}

/// Theme "glass": what's under each island, copied for the page to draw it through its glass
/// (island.js, Glass). Meanwhile the windows are left out of screen captures, so the copy shows
/// what's behind them (and screenshots, recordings and screen sharing don't show Kysland). If
/// Windows refuses, no copies: they would show the island itself. Half resolution (the glass
/// blurs it anyway), sent only when it changed, checked less often while nothing moves.
/// Set when an island's box changes (set_hit_rects): the glass loop copies the screen around it
/// right away, rather than finishing its nap (longer while nothing moves), so the copy is there as
/// the island grows into its new room.
static GLASS_WAKE: AtomicBool = AtomicBool::new(false);

fn glass_loop(app: AppHandle) {
    /// Past the island, so the blur and the bend have something to work with (more than GLASS_PAD).
    const MARGIN: f64 = 32.0;
    /// Room for the expanded island, copied as soon as the cursor is over the island.
    const OPEN: (f64, f64) = (700.0, 580.0);
    /// Kys running free: copied this far around it, the same copy kept while it stays KYS_KEEP
    /// inside it (it moves on a copy already there; a new one only when it nears its side).
    const KYS_MARGIN: f64 = 150.0;
    const KYS_KEEP: f64 = 50.0;
    std::thread::spawn(move || {
        let mut excluded: std::collections::HashMap<isize, bool> = std::collections::HashMap::new();
        let mut last: std::collections::HashMap<String, (i32, i32, i32, i32, Vec<u8>)> = std::collections::HashMap::new();
        let mut still = 0u32; // checks in a row without any change
        let mut nap = Duration::from_millis(80);
        loop {
            let since = Instant::now();
            while since.elapsed() < nap {
                if GLASS_WAKE.swap(false, Ordering::Relaxed) { still = 0; break; }
                std::thread::sleep(Duration::from_millis(10));
            }
            // Option "visible-in-captures": the island stays in screenshots and recordings, so its
            // copies of the screen would show itself: none then (its glass has nothing behind it).
            let (glass, edge, along, bars) = with(|s| {
                let island = config::island_conf(&s.cfg);
                let glass = island["theme"] == "glass" && island["visible-in-captures"] != true;
                let bars: Vec<(String, isize, f64, Option<Rect>, bool, bool, Option<Rect>)> = s.bars.iter()
                    .map(|b| (b.label.clone(), b.hwnd, b.scale, b.notch, b.interactive, b.fullscreen || b.moving, b.free.then_some(b.lens).flatten())).collect();
                (glass, edge_of(&s.cfg).to_owned(), along_of(&s.cfg), bars)
            });
            let hover = bars.iter().any(|b| b.4 || b.6.is_some());
            nap = Duration::from_millis(if !glass { 500 } else if still > 25 && !hover { 250 } else { 80 });
            excluded.retain(|h, _| bars.iter().any(|b| b.1 == *h));
            for b in &bars {
                if excluded.get(&b.1).copied() == Some(glass) || (!glass && !excluded.contains_key(&b.1)) { continue; }
                let ok = win32::exclude_from_capture(b.1, glass);
                if glass && !ok { util::log("glass: Windows won't leave the island out of screen captures, no glass"); }
                excluded.insert(b.1, glass && ok);
            }
            if !glass { last.clear(); continue; }
            let mut changed = false;
            for (label, hwnd, scale, notch, interactive, hidden, lens) in bars {
                if lens.is_none() { last.remove(&format!("{label}#kys")); } // back home: a new copy next time out
                let (false, Some(true)) = (hidden, excluded.get(&hwnd).copied()) else { continue };
                let Some(rc) = win32::window_rect(hwnd) else { continue };
                let (ww, wh) = ((rc.right - rc.left) as f64 / scale, (rc.bottom - rc.top) as f64 / scale);
                // Kys running free (the window covers the screen, the island is gone): around it,
                // sent apart (its pill's glass, island.js Eyes.lensFrame).
                let kys = lens.is_some();
                let key = if kys { format!("{label}#kys") } else { label.clone() };
                let (x0, y0, x1, y1) = if let Some(k) = lens {
                    let kept = last.get(&key).filter(|l| k.x - KYS_KEEP >= l.0 as f64 && k.y - KYS_KEEP >= l.1 as f64
                        && k.x + k.w + KYS_KEEP <= l.2 as f64 && k.y + k.h + KYS_KEEP <= l.3 as f64);
                    match kept {
                        Some(l) => (l.0 as f64, l.1 as f64, l.2 as f64, l.3 as f64),
                        None => (k.x - KYS_MARGIN, k.y - KYS_MARGIN, k.x + k.w + KYS_MARGIN, k.y + k.h + KYS_MARGIN),
                    }
                } else {
                    let Some(n) = notch else { continue };
                    if n.y + n.h <= 0.0 || n.y >= wh || n.x + n.w <= 0.0 || n.x >= ww { continue; } // tucked away past the edge
                    // Around the island, from the screen edge; while it's hovered, the room it opens
                    // into too (it grows around its point at "along" of its length, notch.css).
                    let (mut x0, mut y0, mut x1, mut y1) = (n.x - MARGIN, n.y - MARGIN, n.x + n.w + MARGIN, n.y + n.h + MARGIN);
                    match edge.as_str() { "bottom" => y1 = wh, "left" => x0 = 0.0, "right" => x1 = ww, _ => y0 = 0.0 }
                    if interactive {
                        if edge == "left" || edge == "right" {
                            let ay = along * wh;
                            y0 = y0.min(ay - along * OPEN.0);
                            y1 = y1.max(ay + (1.0 - along) * OPEN.0);
                            if edge == "left" { x1 = x1.max(OPEN.1) } else { x0 = x0.min(ww - OPEN.1) }
                        } else {
                            let ax = along * ww;
                            x0 = x0.min(ax - along * OPEN.0);
                            x1 = x1.max(ax + (1.0 - along) * OPEN.0);
                            if edge == "bottom" { y0 = y0.min(wh - OPEN.1) } else { y1 = y1.max(OPEN.1) }
                        }
                    }
                    (x0, y0, x1, y1)
                };
                let (x0, y0, x1, y1) = (x0.max(0.0).floor(), y0.max(0.0).floor(), x1.min(ww).ceil(), y1.min(wh).ceil());
                if x1 - x0 < 2.0 || y1 - y0 < 2.0 { continue; }
                let (pw, ph) = (((x1 - x0) / 2.0).ceil() as i32, ((y1 - y0) / 2.0).ceil() as i32);
                let src = windows::Win32::Foundation::RECT {
                    left: rc.left + (x0 * scale).round() as i32, top: rc.top + (y0 * scale).round() as i32,
                    right: rc.left + (x1 * scale).round() as i32, bottom: rc.top + (y1 * scale).round() as i32,
                };
                let took = Instant::now();
                let Some((px, luma)) = win32::capture(src, pw, ph) else { continue };
                if last.is_empty() {
                    util::log(&format!("glass: copying {}x{} px of the screen into {pw}x{ph} ({} ms)",
                        src.right - src.left, src.bottom - src.top, took.elapsed().as_millis()));
                }
                let area = (x0 as i32, y0 as i32, x1 as i32, y1 as i32);
                if last.get(&key).is_some_and(|l| (l.0, l.1, l.2, l.3) == area && l.4 == px) { continue; }
                changed = true;
                let data = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &px);
                last.insert(key, (area.0, area.1, area.2, area.3, px));
                let _ = app.emit_to(label.as_str(), "glass", json!({
                    "label": label, "x": x0, "y": y0, "w": x1 - x0, "h": y1 - y0, "pw": pw, "ph": ph, "luma": luma, "data": data, "kys": kys,
                }));
            }
            still = if changed { 0 } else { still.saturating_add(1) };
        }
    });
}

/// Cursor speed over the recent trail, in physical pixels per second.
fn trail_speed(trail: &std::collections::VecDeque<(Instant, i32, i32)>) -> f64 {
    let (Some(first), Some(last)) = (trail.front(), trail.back()) else { return 0.0 };
    let path: f64 = trail.iter().zip(trail.iter().skip(1))
        .map(|(a, b)| ((b.1 - a.1) as f64).hypot((b.2 - a.2) as f64))
        .sum();
    path / (last.0 - first.0).as_secs_f64().max(0.03)
}

/// Distance from a point to a rect (0 inside).
fn distance(px: f64, py: f64, r: Rect) -> f64 {
    let dx = (r.x - px).max(px - (r.x + r.w)).max(0.0);
    let dy = (r.y - py).max(py - (r.y + r.h)).max(0.0);
    dx.hypot(dy)
}

/// Auto-hide: the island shows only while the cursor is on its screen and within `reach` CSS px of
/// where the island sits (top or bottom center, a bit wider for the way back out), or over the island.
/// It hides a moment after the cursor goes away. Returns the new state when it changes.
fn presence_step(bar: &mut Bar, reach: Option<f64>, (edge, along): (&str, f64), cursor: (i32, i32), win: windows::Win32::Foundation::RECT,
                 (px, py): (f64, f64), now: Instant) -> Option<bool> {
    let near = match reach {
        None => true,
        Some(reach) => {
            let (mx, my, mw, mh) = bar.monitor;
            let on_screen = cursor.0 >= mx && cursor.0 < mx + mw && cursor.1 >= my && cursor.1 < my + mh;
            let (w, h) = ((win.right - win.left) as f64 / bar.scale, (win.bottom - win.top) as f64 / bar.scale);
            // Where the resting island shows (it's tucked away meanwhile).
            let spot = match edge {
                "left" | "right" => Rect { x: if edge == "left" { 0.0 } else { w - 220.0 }, y: (along * h - 20.0).clamp(0.0, (h - 40.0).max(0.0)), w: 220.0, h: 40.0 },
                _ => Rect { x: (along * w - 110.0).clamp(0.0, (w - 220.0).max(0.0)), y: if edge == "bottom" { h - 40.0 } else { 0.0 }, w: 220.0, h: 40.0 },
            };
            let limit = if bar.near { reach + 40.0 } else { reach };
            on_screen && (bar.interactive || distance(px, py, spot) <= limit)
        }
    };
    if near {
        bar.far_since = None;
        if bar.near { return None; }
        bar.near = true;
        return Some(true);
    }
    if !bar.near { return None; }
    let since = *bar.far_since.get_or_insert(now);
    if now - since < Duration::from_millis(400) { return None; }
    bar.near = false;
    Some(false)
}

/// Island dodging. Each approach is judged once, when the cursor gets near the island after
/// having been away: slow (aiming at something behind it) hides the island until the cursor
/// moves away again; fast is left to the usual hover. Returns the new state when it changes.
fn dodge_step(bar: &mut Bar, slow_below: Option<f64>, px: f64, py: f64, speed: f64) -> Option<bool> {
    const NEAR: f64 = 24.0; // CSS px around the island where an approach is judged
    const AWAY: f64 = 64.0; // CSS px: far enough to bring it back and judge the next approach
    let notch = bar.notch?;
    let off = bar.fullscreen || slow_below.is_none();
    if let Some(from) = bar.dodge {
        // From its full size, not the hidden one; from its grown size while the eyes roam.
        let area = Rect {
            x: from.x.min(notch.x), y: from.y.min(notch.y),
            w: (from.x + from.w).max(notch.x + notch.w) - from.x.min(notch.x),
            h: (from.y + from.h).max(notch.y + notch.h) - from.y.min(notch.y),
        };
        let away = distance(px, py, area) >= AWAY;
        if !off && !away { return None; }
        bar.dodge = None;
        bar.dodge_armed = !off && away;
        return Some(false);
    }
    if off { return None; }
    let d = distance(px, py, notch);
    if d >= AWAY { bar.dodge_armed = true; return None; }
    if !bar.dodge_armed || d > NEAR || bar.interactive { return None; }
    bar.dodge_armed = false;
    if !bar.dodgeable || speed >= slow_below? { return None; }
    bar.dodge = Some(notch);
    Some(true)
}

/// Share of dark pixels in a band around the island (past its ears, outline and the edge of its
/// shadow), clipped to its screen. `win` in physical pixels, `notch` in CSS pixels of the window.
fn backdrop_ratio(win: windows::Win32::Foundation::RECT, monitor: (i32, i32, i32, i32), scale: f64, notch: Rect) -> Option<f32> {
    let px = |v: f64| (v * scale).round() as i32;
    let (left, top) = (win.left + px(notch.x), win.top + px(notch.y));
    let (right, bottom) = (left + px(notch.w), top + px(notch.h));
    let (side, gap, band) = (px(14.0), px(3.0), px(12.0));
    let inner = windows::Win32::Foundation::RECT { left: left - side, top: top - gap, right: right + side, bottom: bottom + gap };
    let (mx, my, mw, mh) = monitor;
    let outer = windows::Win32::Foundation::RECT {
        left: (inner.left - band).max(mx), top: (inner.top - band).max(my),
        right: (inner.right + band).min(mx + mw), bottom: (inner.bottom + band).min(my + mh),
    };
    win32::dark_ratio(outer, inner, 48)
}

/// Hot reload: style.css → styles only; config.jsonc → full reload.
fn watch_config(app: AppHandle) {
    use notify::{RecursiveMode, Watcher};
    std::thread::spawn(move || {
        let (tx, rx) = std::sync::mpsc::channel::<notify::Result<notify::Event>>();
        let Ok(mut watcher) = notify::recommended_watcher(tx) else { return };
        let _ = watcher.watch(&config::config_dir(), RecursiveMode::Recursive);
        while let Ok(first) = rx.recv() {
            std::thread::sleep(Duration::from_millis(250));
            let mut events = vec![first];
            while let Ok(e) = rx.try_recv() { events.push(e); }
            let paths: Vec<PathBuf> = events.into_iter().flatten().flat_map(|e| e.paths).collect();
            if paths.iter().any(|p| p.file_name().is_some_and(|n| n == "config.jsonc")) {
                let a = app.clone();
                let _ = app.run_on_main_thread(move || reload(&a, false));
            } else if paths.iter().any(|p| p.extension().is_some_and(|x| x == "css")) {
                hub::emit("style", styles());
            }
        }
    });
}

// --- Commands called by the page ---------------------------------------------------------------------

#[tauri::command]
fn init(window: WebviewWindow) -> Value {
    let (cfg, monitor, dark, near) = with(|s| {
        let bar = s.bars.iter_mut().find(|b| b.label == window.label());
        let bar = bar.map(|b| { b.dodge = None; b.dodge_armed = false; &*b }); // fresh page: island shown
        (s.cfg.clone(), bar.map(|b| json!({
            "index": b.index, "primary": b.primary, "scaleFactor": b.scale,
            "physical": { "x": b.monitor.0, "y": b.monitor.1, "width": b.monitor.2, "height": b.monitor.3 },
        })), bar.is_some_and(|b| b.dark), bar.is_none_or(|b| b.near))
    });
    json!({
        "config": cfg, "lang": i18n::lang(), "styles": styles(), "monitor": monitor, "backdropDark": dark, "near": near,
        "glaze": glaze::state(), "data": hub::snapshot(),
    })
}

#[tauri::command]
async fn run_command(cmd: String) -> Value {
    let (ok, output) = tauri::async_runtime::spawn_blocking(move || util::run_shell(&cmd)).await.unwrap_or((false, String::new()));
    json!({ "ok": ok, "output": output })
}

#[tauri::command]
async fn notifications() -> Vec<Value> {
    tauri::async_runtime::spawn_blocking(|| notifs::list(30)).await.unwrap_or_default()
}

#[tauri::command]
fn set_hit_rects(window: WebviewWindow, rects: Vec<Rect>, notch: Option<Rect>, dodgeable: bool, grab: bool, watch: bool, lens: Option<Rect>) {
    with(|s| if let Some(b) = s.bars.iter_mut().find(|b| b.label == window.label()) {
        if b.notch != notch || b.lens != lens { GLASS_WAKE.store(true, Ordering::Relaxed); }
        b.rects = rects;
        b.notch = notch;
        b.lens = lens;
        b.dodgeable = dodgeable;
        b.grab = grab;
        b.watch = watch;
    });
}

// --- Settings window ---------------------------------------------------------------------------------

/// Runs `f` on the main thread, on a later turn of the event loop. `run_on_main_thread` runs it
/// right away when already on the main thread, and a sync command runs there, inside the WebView's
/// message callback: building a window (or rebuilding them) from there leaves a blank white window.
fn later(app: &AppHandle, f: impl FnOnce() + Send + 'static) {
    let a = app.clone();
    std::thread::spawn(move || { let _ = a.run_on_main_thread(f); });
}

/// The settings window: the menu's options with more room (built on a later turn, see `later`).
fn open_settings(app: &AppHandle) { open_settings_at(app, None); }

/// The settings window on a given tab ("kys"), or on the one it was left on.
fn open_settings_at(app: &AppHandle, tab: Option<&'static str>) {
    let a = app.clone();
    later(app, move || {
        if a.get_webview_window("settings").is_none() { create_settings(&a); } // gone after a failure
        let Some(w) = a.get_webview_window("settings") else { return };
        if let Some(tab) = tab { let _ = a.emit_to("settings", "settings-tab", tab); }
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    });
}

/// The settings window, created hidden as Kysland starts, then only shown and hidden: creating a
/// WebView2 window while Kysland runs could leave the main thread waiting for good (a blank window,
/// nothing else moving: "main thread stuck" in the log).
fn create_settings(app: &AppHandle) {
    if app.get_webview_window("settings").is_some() { return; }
    let built = WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("settings.html".into()))
        .title(t("settings.title"))
        .inner_size(600.0, 780.0)
        .min_inner_size(460.0, 520.0)
        .center()
        .theme(Some(tauri::Theme::Dark))
        .visible(false)
        .build();
    match built {
        Ok(w) => {
            *SETTINGS_LOADING.lock().unwrap() = Some((Instant::now(), None));
            // Closed: hidden, ready for next time.
            let window = w.clone();
            w.on_window_event(move |e| {
                if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                    api.prevent_close();
                    let _ = window.hide();
                }
            });
        }
        Err(e) => util::log(&format!("settings window: {e}")),
    }
}

/// The config (or start with Windows) changed: the settings window reads everything again.
fn settings_changed(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("settings") { let _ = w.set_title(t("settings.title")); }
    let _ = app.emit_to("settings", "settings-changed", ());
}

/// The settings window being created and when (with its tab), until its page checks in (see
/// `watchdog`): a window left blank gets recreated.
static SETTINGS_LOADING: Mutex<Option<(Instant, Option<&'static str>)>> = Mutex::new(None);

#[tauri::command]
fn settings_state(app: AppHandle) -> Value {
    SETTINGS_LOADING.lock().unwrap().take();
    let cfg = with(|s| s.cfg.clone());
    json!({
        "lang": i18n::lang(),
        "version": app.package_info().version.to_string(),
        "language": cfg["language"], "monitors": cfg["monitors"], "hideOnFullscreen": cfg["hide-on-fullscreen"] != false,
        "screens": screen_list(&app),
        "autostart": with(|s| s.autostart_on),
        "kysFree": with(|s| s.bars.iter().any(|b| b.free)), // Kys out on the screen: not in the settings too
        "claudeInstalled": system::claude_installed(),
        "island": config::island_conf(&cfg),
        "brain": brain::state(),
    })
}

/// Writes one option to config.jsonc (the reload that follows applies it and notifies the window).
#[tauri::command]
fn set_setting(app: AppHandle, key: String, value: Value) -> Result<(), String> {
    let island = with(|s| config::island_name(&s.cfg)).unwrap_or_else(|| "island".into());
    match key.as_str() {
        "language" | "monitors" | "hide-on-fullscreen" => config::set_value(&[&key], value),
        "dodge" | "dodge-eyes" | "dodge-roam" | "dodge-roam-delay" | "dodge-speed" | "auto-hide" | "auto-hide-distance" | "peek" | "outline"
        | "close-bounce" | "side-shape" | "theme" | "glass" | "visible-in-captures" | "glass-light" | "claude" | "notifications" | "kys-brain" | "kys-grab" | "kys-skin"
        | "hide-windows-osd" | "expand-on-hover" | "spotlight" | "spotlight-pinch" => {
            config::set_value(&[&island, &key], value)
        }
        "size" => match value.as_f64() {
            Some(v) if (50.0..=200.0).contains(&v) => config::set_value(&[&island, "size"], json!(v.round() as i64)),
            _ => Err(format!("size out of range (50 to 200 %): {value}")),
        },
        "width" => config::set_value(&[&island, "width"], island_width(value.as_f64().unwrap_or(0.0))?),
        "autostart" => { set_autostart(&app, value == true); Ok(()) }
        _ => Err(format!("unknown setting: {key}")),
    }
}

/// Buttons of the settings window, same as the menu entries.
#[tauri::command]
fn settings_action(app: AppHandle, name: String) {
    if !matches!(name.as_str(), "reload" | "open-config" | "edit-config" | "edit-style" | "devtools" | "adjust-island" | "center-island" | "reset-size") { return; }
    let a = app.clone();
    later(&app, move || on_menu(&a, &name));
}

// --- Kys, the eyes as a pet (see kys.rs) --------------------------------------------------------------

#[tauri::command]
fn kys_state() -> Value { kys::state() }

/// Something happened with Kys ("peek", "catch", "dizzy", "flight", "poke"): credits, within caps.
#[tauri::command]
async fn kys_earn(source: String) { kys::earn(&source) }

#[tauri::command]
async fn kys_buy(item: String) -> Result<(), String> { kys::buy(&item) }

#[tauri::command]
async fn kys_feed(item: String) -> Result<(), String> { kys::feed(&item) }

#[tauri::command]
async fn kys_wear(item: Option<String>) -> Result<(), String> { kys::wear(item.as_deref()) }

#[tauri::command]
async fn kys_play() -> Result<(), String> { kys::play() }

/// Kys pulled out of the island, or back in (option "kys-grab"): the window covers the whole screen
/// while it runs free, clicks going through everywhere but on it.
#[tauri::command]
fn kys_free(window: WebviewWindow, on: bool) {
    let label = window.label().to_owned();
    let app = window.app_handle().clone();
    later(&app, move || {
        let cfg = with(|s| s.cfg.clone());
        let placed = with(|s| s.bars.iter_mut().find(|b| b.label == label).map(|bar| {
            bar.free = on;
            bar.dodge = None;
            bar.dodge_armed = false;
            (bar.hwnd, bar_rect(bar, &cfg), !bar.fullscreen)
        }));
        // Moved outside the lock: resizing the window lets its page run meanwhile.
        if let Some((hwnd, rc, topmost)) = placed { win32::place_window(hwnd, rc, topmost); }
        hub::emit("kys-free", json!({ "on": with(|s| s.bars.iter().any(|b| b.free)) })); // the settings' buddy steps aside
    });
}

/// The island being moved (island.js) or not anymore: its window covers the whole screen meanwhile,
/// so it can follow the cursor to any edge.
#[tauri::command]
fn island_move(window: WebviewWindow, on: bool) {
    let label = window.label().to_owned();
    let app = window.app_handle().clone();
    later(&app, move || {
        let cfg = with(|s| s.cfg.clone());
        let placed = with(|s| s.bars.iter_mut().find(|b| b.label == label).map(|bar| {
            bar.moving = on;
            bar.dodge = None;
            bar.dodge_armed = false;
            (bar.hwnd, bar_rect(bar, &cfg), !bar.fullscreen)
        }));
        if let Some((hwnd, rc, topmost)) = placed { win32::place_window(hwnd, rc, topmost); }
    });
}

/// The island left on `edge`, at `along` of it, and at `size` (%) and `width` (px, its length at
/// rest; 0: as long as what it shows) when they changed too: written in the config, all at once
/// (one reload; a new edge lays the windows out again, a new size zooms them; meanwhile the window
/// stays over the whole screen so the island stays seen).
#[tauri::command]
fn island_place(window: WebviewWindow, edge: String, along: f64, size: Option<f64>, width: Option<f64>) -> Result<(), String> {
    if !matches!(edge.as_str(), "top" | "bottom" | "left" | "right") { return Err(format!("unknown edge: {edge}")); }
    let island_key = with(|s| config::island_name(&s.cfg)).unwrap_or_else(|| "island".into());
    if let Some(size) = size {
        if !(50.0..=200.0).contains(&size) { return Err(format!("size out of range (50 to 200 %): {size}")); }
        config::set_value(&[&island_key, "size"], json!(size.round() as i64))?;
    }
    if let Some(width) = width {
        config::set_value(&[&island_key, "width"], island_width(width)?)?;
    }
    let along = (along.clamp(0.0, 1.0) * 1000.0).round() / 1000.0;
    let label = window.label().to_owned();
    let (cfg, island) = with(|s| (s.cfg.clone(), config::island_name(&s.cfg).unwrap_or_else(|| "island".into())));
    if edge_of(&cfg) == edge {
        let app = window.app_handle().clone();
        later(&app, move || {
            let cfg = with(|s| s.cfg.clone());
            let placed = with(|s| s.bars.iter_mut().find(|b| b.label == label).map(|bar| {
                bar.moving = false;
                (bar.hwnd, bar_rect(bar, &cfg), !bar.fullscreen)
            }));
            if let Some((hwnd, rc, topmost)) = placed { win32::place_window(hwnd, rc, topmost); }
        });
    } else {
        config::set_value(&["position"], json!(edge))?;
    }
    config::set_value(&[&island, "along"], json!(along))
}

/// Something from Kys's inventory dragged in the settings window, for Kys running free on the
/// screen (the island window shows it past the settings and decides when it's let go): the item
/// (none: the drag is over), whether the pointer is out of the settings window, let go.
#[tauri::command]
fn kys_offer(item: Option<String>, outside: bool, drop: bool) {
    hub::emit("kys-offer", json!({ "item": item, "outside": outside, "drop": drop }));
}

/// Talking to Kys: its answer, once it acted on it (see brain.rs). The smart brain takes a few
/// seconds of CPU, off the command threads.
#[tauri::command]
async fn kys_talk(text: String) -> Value {
    let brain = with(|s| config::island_conf(&s.cfg)["kys-brain"].as_str().unwrap_or("simple").to_owned());
    let text: String = text.chars().take(300).collect();
    let reply = tauri::async_runtime::spawn_blocking(move || brain::talk(&text, &brain)).await.unwrap_or(Value::Null);
    // Every Kys shows the answer's emotion (the island's eyes, the settings' buddy), and feels it.
    let mood = reply["mood"].as_str().unwrap_or("happy");
    hub::emit("kys-mood", json!({ "mood": mood, "emote": reply["emote"] }));
    kys::talked(mood);
    reply
}

#[tauri::command]
fn kys_brain() -> Value { brain::state() }

/// Kys's input got the focus: the smart brain gets ready (see brain::warm).
#[tauri::command]
fn kys_warm() {
    let brain = with(|s| config::island_conf(&s.cfg)["kys-brain"].as_str().unwrap_or("simple").to_owned());
    brain::warm(&brain);
}

/// A smart brain's model ("light", "smart"): "download" (progress as "kys-brain" events) or "delete".
#[tauri::command]
fn kys_brain_model(action: String, model: String) {
    let Some(m) = brain::model(&model) else { return };
    match action.as_str() { "download" => brain::download(m), "delete" => brain::delete_model(m), _ => {} }
}

/// The window that had the keyboard before the island took it (see island_typing).
static TYPING_PREVIOUS: Mutex<isize> = Mutex::new(0);

/// The island's window in front with the keyboard. Already there, nothing more: a focus asked again
/// would land after the island gives the keyboard back (Win+Space closing it) and take it back.
fn take_keyboard(window: &WebviewWindow) {
    let Ok(h) = window.hwnd() else { return };
    let h = h.0 as isize;
    if win32::foreground() == h { return; }
    let prev = win32::force_foreground(h);
    if prev != h { *TYPING_PREVIOUS.lock().unwrap() = prev; }
    let _ = window.set_focus();
}

/// Typing in the island (to Kys, in the Spotlight): the island never takes the keyboard, except
/// while one of its inputs is in use; the window that had it gets it back afterwards (`back`:
/// false when the island opened something that takes it, an app or a page).
#[tauri::command]
fn island_typing(window: WebviewWindow, on: bool, back: Option<bool>) {
    if on { return take_keyboard(&window); }
    let prev = std::mem::take(&mut *TYPING_PREVIOUS.lock().unwrap());
    let Ok(h) = window.hwnd() else { return };
    if back != Some(false) && prev != 0 && win32::foreground() == h.0 as isize { win32::set_foreground(prev); }
}

/// Win+Space or four fingers pinched (option "spotlight", spotlight.rs, touchpad.rs): the island on
/// the screen the cursor is on (or the first one) opens as a search bar, or closes, with the
/// keyboard. Not over a fullscreen window (the island is hidden there); hidden from the cursor, it
/// comes back first. `close` (fingers spread): only closes it, wherever it's open.
fn spotlight_key(app: &AppHandle, close: bool) {
    if close { return hub::emit("spotlight", json!({ "close": true })); }
    let (cx, cy) = win32::cursor_pos();
    let target = with(|s| {
        let i = s.bars.iter().position(|b| { let (x, y, w, h) = b.monitor; cx >= x && cx < x + w && cy >= y && cy < y + h })
            .or((!s.bars.is_empty()).then_some(0))?;
        let bar = &mut s.bars[i];
        if bar.fullscreen { return None; }
        let hidden = bar.dodge.take().is_some();
        bar.dodge_armed = false;
        Some((bar.label.clone(), hidden))
    });
    let Some((label, hidden)) = target else { return };
    if hidden { let _ = app.emit("dodge", json!({ "label": label, "on": false })); }
    let a = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(w) = a.get_webview_window(&label) { take_keyboard(&w); }
        let _ = a.emit_to(label.as_str(), "spotlight", json!({ "label": label }));
    });
}

/// The apps the Spotlight searches (name, id).
#[tauri::command]
async fn spotlight_apps() -> Value {
    tauri::async_runtime::spawn_blocking(spotlight::apps).await.unwrap_or(Value::Array(vec![]))
}

/// Icons of apps of the Spotlight (`px` pixels square), by id.
#[tauri::command]
async fn spotlight_icons(ids: Vec<String>, px: i32) -> std::collections::HashMap<String, String> {
    tauri::async_runtime::spawn_blocking(move || spotlight::icons(&ids, px)).await.unwrap_or_default()
}

#[tauri::command]
fn spotlight_open(id: String) { spotlight::open(&id) }

#[tauri::command]
fn action(window: WebviewWindow, name: String, arg: Value, extra: Value) {
    let app = window.app_handle().clone();
    let text = arg.as_str().unwrap_or("").to_owned();
    match name.as_str() {
        "exec" => util::spawn_shell(&text),
        "open" => win32::shell_open(&text),
        "audio" => {
            let step = extra.as_u64().unwrap_or(5) as u32;
            audio::command(match (arg.as_u64(), text.as_str()) {
                (Some(v), _) => audio::Command::Set(v as u32),
                (_, "up") => audio::Command::Up(step),
                (_, "down") => audio::Command::Down(step),
                _ => audio::Command::ToggleMute,
            });
        }
        "glaze" => glaze::command(&text),
        "start-menu" => win32::press_keys(&[win32::VK_LWIN]),
        "media" => {
            // Precise control through SMTC; media keys when no session is known.
            let ctl = match text.as_str() {
                "play-pause" => Some(media::Control::PlayPause), "next" => Some(media::Control::Next),
                "prev" => Some(media::Control::Prev), "seek" => Some(media::Control::Seek(extra.as_f64().unwrap_or(0.0))), _ => None,
            };
            let handled = media::has_session() && ctl.is_some_and(media::control);
            if !handled {
                let vk = match text.as_str() { "next" => win32::VK_MEDIA_NEXT, "prev" => win32::VK_MEDIA_PREV, _ => win32::VK_MEDIA_PLAY_PAUSE };
                win32::press_keys(&[vk]);
            }
        }
        "power" => match text.as_str() {
            "lock" => win32::lock_workstation(),
            "sleep" => util::spawn_shell("rundll32.exe powrprof.dll,SetSuspendState 0,1,0"),
            "logout" => util::spawn_shell("shutdown /l"),
            "restart" => util::spawn_shell("shutdown /r /t 0"),
            "shutdown" => util::spawn_shell("shutdown /s /t 0"),
            _ => {}
        },
        "reload" => { let a = app.clone(); later(&app, move || reload(&a, true)); }
        "open-config" => win32::shell_open(&config::config_dir().to_string_lossy()),
        "notification-center" => win32::press_keys(&[win32::VK_LWIN, 0x4E]), // Win+N
        "notif-remove" => if let Some(id) = arg.as_u64() { notifs::remove(vec![id as u32]) },
        "notif-clear" => notifs::clear_all(),
        "notif-open" => notifs::open(arg["aumid"].as_str(), arg["launch"].as_str()),
        "claude-refresh" => system::claude_refresh(),
        "menu" => show_menu(&app, Some(window.label().to_owned())),
        "settings" => open_settings(&app),
        _ => {}
    }
}

// --- Menu (tray icon, right-click on the island, Ctrl+Alt+W) -------------------------------------------

/// Hiding sensitivity choices: approaches slower than this many px/s hide the island.
const DODGE_SPEEDS: [(u32, &str); 3] = [(300, "menu.dodge_speed_low"), (450, "menu.dodge_speed_medium"), (650, "menu.dodge_speed_high")];

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let cfg = with(|s| s.cfg.clone());
    let island = config::island_conf(&cfg);
    let claude = system::claude_installed();
    let chosen = cfg["language"].as_str().filter(|l| i18n::SUPPORTED.iter().any(|(c, _)| c == l)).unwrap_or("auto");
    let mut languages = vec![CheckMenuItem::with_id(app, "lang:auto", t("menu.language_auto"), true, chosen == "auto", None::<&str>)?];
    for (code, name) in i18n::SUPPORTED {
        languages.push(CheckMenuItem::with_id(app, format!("lang:{code}"), *name, true, chosen == *code, None::<&str>)?);
    }
    let language_items: Vec<&dyn IsMenuItem<tauri::Wry>> = languages.iter().map(|i| i as &dyn IsMenuItem<tauri::Wry>).collect();
    // Screens: the main one, all of them, or a given one.
    let screens = screen_list(app);
    let chosen_screens: Vec<u64> = match &cfg["monitors"] { Value::Array(l) => l.iter().filter_map(Value::as_u64).collect(), _ => vec![] };
    let mut screen_entries = vec![
        CheckMenuItem::with_id(app, "screen:primary", t("menu.screen_primary"), true, cfg["monitors"] != "all" && chosen_screens.is_empty(), None::<&str>)?,
        CheckMenuItem::with_id(app, "screen:all", t("menu.screen_all"), true, cfg["monitors"] == "all", None::<&str>)?,
    ];
    for s in &screens {
        let i = s["index"].as_u64().unwrap_or(0);
        let label = format!("{} · {} ({}×{})", i + 1, s["name"].as_str().unwrap_or(""), s["width"], s["height"]);
        screen_entries.push(CheckMenuItem::with_id(app, format!("screen:{i}"), label, true, chosen_screens.contains(&i), None::<&str>)?);
    }
    let screen_items: Vec<&dyn IsMenuItem<tauri::Wry>> = screen_entries.iter().map(|i| i as &dyn IsMenuItem<tauri::Wry>).collect();
    // Island behavior: hiding from a slow cursor (with its eyes and sensitivity), fullscreen, outline, Claude.
    let dodge = island["dodge"] != false;
    let speed = island["dodge-speed"].as_f64().unwrap_or(450.0);
    let mut speeds = Vec::new();
    for (value, key) in DODGE_SPEEDS {
        speeds.push(CheckMenuItem::with_id(app, format!("dodge-speed:{value}"), t(key), dodge, speed == value as f64, None::<&str>)?);
    }
    let speed_items: Vec<&dyn IsMenuItem<tauri::Wry>> = speeds.iter().map(|i| i as &dyn IsMenuItem<tauri::Wry>).collect();
    let outline = match &island["outline"] { Value::Bool(true) => "on", Value::Bool(false) => "off", _ => "auto" };
    let glass = island["theme"] == "glass"; // the glass always has its rim: no outline to choose
    let outline_menu = Submenu::with_items(app, t("menu.outline"), !glass, &[
        &CheckMenuItem::with_id(app, "outline:auto", t("menu.outline_auto"), true, outline == "auto", None::<&str>)?,
        &CheckMenuItem::with_id(app, "outline:on", t("menu.outline_on"), true, outline == "on", None::<&str>)?,
        &CheckMenuItem::with_id(app, "outline:off", t("menu.outline_off"), true, outline == "off", None::<&str>)?,
    ])?;
    let level = island["glass"].as_str().unwrap_or("frosted");
    let theme_menu = Submenu::with_items(app, t("menu.theme"), true, &[
        &CheckMenuItem::with_id(app, "theme:classic", t("menu.theme_classic"), true, !glass, None::<&str>)?,
        &CheckMenuItem::with_id(app, "theme:glass", "Liquid Glass", true, glass, None::<&str>)?,
        &PredefinedMenuItem::separator(app)?,
        &CheckMenuItem::with_id(app, "glass:frosted", t("menu.glass_frosted"), glass, level == "frosted", None::<&str>)?,
        &CheckMenuItem::with_id(app, "glass:balanced", t("menu.glass_balanced"), glass, level == "balanced", None::<&str>)?,
        &CheckMenuItem::with_id(app, "glass:crystal", t("menu.glass_crystal"), glass, level == "crystal", None::<&str>)?,
        &PredefinedMenuItem::separator(app)?,
        &CheckMenuItem::with_id(app, "glass-light", t("menu.glass_light"), glass, island["glass-light"] != false, None::<&str>)?,
        &CheckMenuItem::with_id(app, "visible-in-captures", t("menu.in_captures"), glass, island["visible-in-captures"] == true, None::<&str>)?,
    ])?;
    let island_menu = Submenu::with_items(app, t("menu.island"), true, &[
        &CheckMenuItem::with_id(app, "dodge", t("menu.dodge"), true, dodge, None::<&str>)?,
        &CheckMenuItem::with_id(app, "dodge-eyes", t("menu.dodge_eyes"), dodge, island["dodge-eyes"] != false, None::<&str>)?,
        &CheckMenuItem::with_id(app, "dodge-roam", t("menu.dodge_roam"), dodge && island["dodge-eyes"] != false,
            island["dodge-roam"] != false, None::<&str>)?,
        &Submenu::with_items(app, t("menu.dodge_speed"), dodge, &speed_items)?,
        &PredefinedMenuItem::separator(app)?,
        &CheckMenuItem::with_id(app, "peek", t("menu.peek"), true, island["peek"] != false, None::<&str>)?,
        &CheckMenuItem::with_id(app, "close-bounce", t("menu.close_bounce"), true, island["close-bounce"] != false, None::<&str>)?,
        &CheckMenuItem::with_id(app, "spotlight", t("menu.spotlight"), true, island["spotlight"] != false, None::<&str>)?,
        &MenuItem::with_id(app, "adjust-island", t("menu.adjust_island"), true, None::<&str>)?,
        &CheckMenuItem::with_id(app, "auto-hide", t("menu.auto_hide"), true, island["auto-hide"] == true, None::<&str>)?,
        &CheckMenuItem::with_id(app, "fullscreen", t("menu.fullscreen"), true, cfg["hide-on-fullscreen"] != false, None::<&str>)?,
        &theme_menu,
        &outline_menu,
        &CheckMenuItem::with_id(app, "claude", t(if claude { "menu.claude" } else { "menu.claude_missing" }),
            claude, claude && island["claude"] == true, None::<&str>)?,
    ])?;
    Menu::with_items(app, &[
        &MenuItem::with_id(app, "title", "Kysland", true, None::<&str>)?, // opens the settings too
        &PredefinedMenuItem::separator(app)?,
        &MenuItem::with_id(app, "settings", t("menu.settings"), true, None::<&str>)?,
        &MenuItem::with_id(app, "kys", t("menu.kys"), true, None::<&str>)?,
        &MenuItem::with_id(app, "reload", t("menu.reload"), true, None::<&str>)?,
        &MenuItem::with_id(app, "open-config", t("menu.open_config"), true, None::<&str>)?,
        &MenuItem::with_id(app, "edit-config", t("menu.edit_config"), true, None::<&str>)?,
        &MenuItem::with_id(app, "edit-style", t("menu.edit_style"), true, None::<&str>)?,
        &MenuItem::with_id(app, "devtools", t("menu.devtools"), true, None::<&str>)?,
        &Submenu::with_items(app, t("menu.language"), true, &language_items)?,
        &PredefinedMenuItem::separator(app)?,
        &Submenu::with_items(app, t("menu.screen"), true, &screen_items)?,
        &island_menu,
        &CheckMenuItem::with_id(app, "autostart", t("menu.autostart"), true, with(|s| s.autostart_on), None::<&str>)?,
        &PredefinedMenuItem::separator(app)?,
        &MenuItem::with_id(app, "quit", t("menu.quit"), true, None::<&str>)?,
    ])
}

fn on_menu(app: &AppHandle, id: &str) {
    let cfg = with(|s| s.cfg.clone());
    let island = config::island_name(&cfg).unwrap_or_else(|| "island".into());
    let result = match id {
        "title" | "settings" => { open_settings(app); Ok(()) }
        "kys" => { open_settings_at(app, Some("kys")); Ok(()) }
        "reload" => { reload(app, true); Ok(()) }
        "open-config" => { win32::shell_open(&config::config_dir().to_string_lossy()); Ok(()) }
        "edit-config" => { win32::shell_open(&config::config_file().to_string_lossy()); Ok(()) }
        "edit-style" => { win32::shell_open(&config::style_file().to_string_lossy()); Ok(()) }
        "devtools" => {
            if let Some(w) = with(|s| s.bars.first().map(|b| b.label.clone())).and_then(|l| app.get_webview_window(&l)) { w.open_devtools(); }
            Ok(())
        }
        "fullscreen" => config::set_value(&["hide-on-fullscreen"], json!(cfg["hide-on-fullscreen"] == false)),
        "claude" => config::set_value(&[&island, "claude"], json!(config::island_conf(&cfg)["claude"] != true)),
        "dodge" | "dodge-eyes" | "dodge-roam" | "peek" | "close-bounce" | "glass-light" | "spotlight" =>config::set_value(&[&island, id], json!(config::island_conf(&cfg)[id] == false)),
        "auto-hide" | "visible-in-captures" => config::set_value(&[&island, id], json!(config::island_conf(&cfg)[id] != true)),
        "adjust-island" => {
            // On the screen the cursor is on (or the first one); the island waits there to be moved or resized.
            let (cx, cy) = win32::cursor_pos();
            let label = with(|s| s.bars.iter().find(|b| { let (x, y, w, h) = b.monitor; cx >= x && cx < x + w && cy >= y && cy < y + h })
                .or(s.bars.first()).map(|b| b.label.clone()));
            if let Some(label) = label { let _ = app.emit_to(label.as_str(), "island-adjust", json!({ "label": label })); }
            Ok(())
        }
        "center-island" => config::set_value(&["position"], json!("top")).and_then(|_| config::set_value(&[&island, "along"], json!(0.5))),
        "reset-size" => config::set_value(&[&island, "size"], json!(100)).and_then(|_| config::set_value(&[&island, "width"], Value::Null)),
        "theme:classic" | "theme:glass" => config::set_value(&[&island, "theme"], json!(&id[6..])),
        "glass:frosted" | "glass:balanced" | "glass:crystal" => config::set_value(&[&island, "glass"], json!(&id[6..])),
        "outline:auto" => config::set_value(&[&island, "outline"], json!("auto")),
        "outline:on" | "outline:off" => config::set_value(&[&island, "outline"], json!(id == "outline:on")),
        s if s.starts_with("dodge-speed:") => config::set_value(&[&island, "dodge-speed"], json!(s[12..].parse::<u32>().unwrap_or(450))),
        "autostart" => { set_autostart(app, !with(|s| s.autostart_on)); Ok(()) }
        "quit" => { app.exit(0); Ok(()) }
        l if l.starts_with("lang:") => config::set_value(&["language"], json!(&l[5..])),
        "screen:primary" => config::set_value(&["monitors"], json!("primary")),
        "screen:all" => config::set_value(&["monitors"], json!("all")),
        s if s.starts_with("screen:") => config::set_value(&["monitors"], json!([s[7..].parse::<u64>().unwrap_or(0)])),
        _ => Ok(()),
    };
    if let Err(e) = result { island_message(&tf("msg.config_write", &[("error", &e)]), "triangle-alert"); }
}

fn update_tray(app: &AppHandle) {
    let Ok(menu) = build_menu(app) else { return };
    if let Some(tray) = app.tray_by_id("main") { let _ = tray.set_menu(Some(menu)); return; }
    let _ = TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().cloned().unwrap_or_else(|| tauri::image::Image::new(&[0, 0, 0, 0], 1, 1)))
        .tooltip("Kysland")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                open_settings(tray.app_handle());
            }
        })
        .build(app);
}

/// Menu at the cursor, from the island. Windows closes a menu whose window isn't in the
/// foreground, so the window is brought to the foreground for the menu's lifetime.
fn show_menu(app: &AppHandle, label: Option<String>) {
    let label = label.or_else(|| with(|s| s.bars.first().map(|b| b.label.clone())));
    let Some(win) = label.and_then(|l| app.get_webview_window(&l)) else { return };
    let Ok(menu) = build_menu(app) else { return };
    if let Ok(h) = win.hwnd() { win32::set_foreground(h.0 as isize); }
    let _ = win.popup_menu(&menu);
}

// --- Start with Windows -----------------------------------------------------------------------------

fn autostart_file() -> PathBuf { config::config_dir().join(".autostart") }

fn set_autostart(app: &AppHandle, on: bool) {
    let exe = std::env::current_exe().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    let result = if on { autostart::enable(&exe, &[]) } else { autostart::disable(); Ok(()) };
    match result {
        Ok(()) => {
            with(|s| s.autostart_on = on);
            let _ = std::fs::write(autostart_file(), if on { "on" } else { "off" });
        }
        Err(e) => island_message(&tf("msg.autostart_failed", &[("error", &e)]), "triangle-alert"),
    }
    update_tray(app);
    settings_changed(app);
}

/// Installed build: on by default, then follows the saved choice (recreated if the task went
/// missing). Development builds never change it on their own.
fn ensure_autostart(app: &AppHandle) {
    let active = autostart::is_enabled();
    with(|s| s.autostart_on = active);
    if cfg!(debug_assertions) { return update_tray(app); }
    let wanted = std::fs::read_to_string(autostart_file()).map(|s| s.trim().to_owned()).unwrap_or_else(|_| "on".into());
    if wanted == "on" && !active { set_autostart(app, true); }
    else if wanted == "off" && active { set_autostart(app, false); }
    else { update_tray(app); }
}

// --- Command line, lifecycle ------------------------------------------------------------------------

fn opt(argv: &[String], name: &str) -> Option<String> {
    argv.iter().find_map(|a| a.strip_prefix(&format!("--{name}=")).map(str::to_owned))
}

/// Arguments of a second instance, forwarded to the running one.
fn handle_args(app: &AppHandle, argv: Vec<String>) {
    if argv.iter().any(|a| a == "--quit") { return app.exit(0); }
    if argv.iter().any(|a| a == "--settings") { return open_settings(app); }
    if argv.iter().any(|a| a == "--kys") { return open_settings_at(app, Some("kys")); }
    if let Some(text) = opt(&argv, "island") {
        return hub::emit("island", json!({ "text": text, "icon": opt(&argv, "icon").unwrap_or_else(|| "bell".into()) }));
    }
    if let Some(v) = opt(&argv, "autostart") { return set_autostart(app, v == "on"); }
    reload(app, true);
}

/// Restores the volume flyout, the taskbar and the work area (after a crash, or from the
/// uninstaller). Older versions could hide the taskbar.
fn repair() {
    win32::show_taskbar(Some(0));
    win32::restore_volume_osd();
    win32::reset_work_area();
    let _ = std::fs::remove_file(config::config_dir().join(".taskbar-state"));
}

fn cleanup(app: &AppHandle) {
    destroy_bars(app);
    win32::restore_volume_osd();
    audio::set_key_hook(None);
}

pub fn run() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--repair") { repair(); return; }
    i18n::set(i18n::windows_language());

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _| handle_args(app, argv)))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_shortcuts(["ctrl+alt+w"]).expect("invalid shortcut")
                .with_handler(|app, _, e| {
                    if e.state == tauri_plugin_global_shortcut::ShortcutState::Pressed { show_menu(app, None); }
                })
                .build(),
        )
        .invoke_handler({
            let commands: Box<dyn Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync> = Box::new(tauri::generate_handler![init, run_command, notifications, set_hit_rects, action, settings_state, set_setting, settings_action,
                kys_state, kys_earn, kys_buy, kys_feed, kys_wear, kys_play, kys_talk, kys_brain, kys_brain_model, island_typing, kys_warm, kys_free, kys_offer, island_move, island_place,
                spotlight_apps, spotlight_icons, spotlight_open]);
            // Which command runs (sync ones run on the main thread), for the watchdog's log.
            move |invoke: tauri::ipc::Invoke<tauri::Wry>| {
                *RUNNING.lock().unwrap() = Some((invoke.message.command().to_owned(), Instant::now()));
                let handled = commands(invoke);
                RUNNING.lock().unwrap().take();
                handled
            }
        })
        .on_menu_event(|app, e| on_menu(app, e.id().as_ref()))
        .setup(move |app| {
            let handle = app.handle().clone();
            if let Ok(dir) = handle.path().app_local_data_dir() { util::init_log(dir); }
            util::log(&format!("Kysland {} started", handle.package_info().version));
            hub::init(handle.clone());
            kys::load();
            if let Ok(dir) = handle.path().app_local_data_dir() { brain::init(dir); }
            if args.iter().any(|a| a == "--quit") { handle.exit(0); return Ok(()); }
            // After a crash: taskbar left hidden by an older version / orphaned screen reservations.
            if let Ok(state) = std::fs::read_to_string(config::config_dir().join(".taskbar-state")) {
                win32::show_taskbar(state.trim().parse().ok());
            }
            win32::reset_work_area();
            config::ensure(&resources(&handle).join("defaults"));
            reload(&handle, true);
            ensure_autostart(&handle);
            create_settings(&handle); // hidden, until it's opened
            background_loop(handle.clone());
            glass_loop(handle.clone());
            watchdog(handle.clone());
            watch_config(handle);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to start Kysland")
        .run(|app, event| match event {
            // Windows destroyed by a reload: keep running (tray icon).
            RunEvent::ExitRequested { code: None, api, .. } => api.prevent_exit(),
            RunEvent::Exit => cleanup(app),
            _ => {}
        });
}
