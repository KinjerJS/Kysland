//! Spotlight: Win+Space opens the island as a search bar (island.js) for the apps of the Start
//! menu, a calculation, a link or the web.
//!
//! Win+Space is Windows' shortcut for the next keyboard layout: while the option is on, a
//! low-level keyboard hook keeps it for Kysland (Alt+Shift still switches layouts), and the keys'
//! state shows it while Kysland has the keyboard. Shift+Win+Space and Ctrl+Win+Space are left to
//! Windows.
use crate::{hub, util};
use serde_json::json;
use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Mutex, Once};
use std::time::{Duration, Instant};
use windows::core::{HSTRING, PWSTR};
use windows::Win32::Foundation::{HINSTANCE, LPARAM, LRESULT, SIZE, WPARAM};
use windows::Win32::Graphics::Gdi::{
    DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HGDIOBJ,
};
use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    keybd_event, GetAsyncKeyState, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT, VK_SPACE,
};
use windows::Win32::UI::Shell::{
    IEnumShellItems, IShellItem, IShellItemImageFactory, SHCreateItemFromParsingName, SHGetKnownFolderItem, BHID_EnumItems, FOLDERID_AppsFolder,
    KF_FLAG_DEFAULT, SIGDN, SIGDN_NORMALDISPLAY, SIGDN_PARENTRELATIVEPARSING, SIIGBF_ICONONLY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetForegroundWindow, GetMessageW, GetWindowThreadProcessId, SetWindowsHookExW, KBDLLHOOKSTRUCT, MSG, WH_KEYBOARD_LL, WM_KEYDOWN,
    WM_SYSKEYDOWN,
};

// --- Win+Space ------------------------------------------------------------------------------------

static ENABLED: AtomicBool = AtomicBool::new(false);
static STARTED: Once = Once::new();
/// When the Space of a Win+Space kept for Kysland last went down (or repeated), in the hook's
/// clock (ms); 0: released. Its repeats and its release are kept too.
static SPACE_AT: AtomicU32 = AtomicU32::new(0);
/// Longer than any key's first repeat (Windows' longest delay: 1 s), shorter than two presses.
const REPEAT_MS: u32 = 1100;
/// What opens or closes it: `false` to open it (or close it, if it's open), `true` to close it only.
type OnKey = Box<dyn Fn(bool) + Send>;
static ON_KEY: Mutex<Option<OnKey>> = Mutex::new(None);

/// Unassigned key sent while Win is still down, once Win+Space was kept: Windows sees Win used with
/// another key, so letting go of it doesn't open the Start menu (AutoHotkey's "menu mask key").
/// Sent by Kysland, it also lets Kysland bring its island to the foreground (Windows allows that to
/// the process that sent the last input).
const VK_MASK: u8 = 0xE8;

fn held(vk: VIRTUAL_KEY) -> bool { unsafe { GetAsyncKeyState(vk.0 as i32) as u16 & 0x8000 != 0 } }

/// Win held with Space, plain (Shift+Win+Space and Ctrl+Win+Space stay Windows'). Read from the
/// keyboard's state, not from the keys the hook saw: the hook doesn't see those that go to a window
/// of Kysland (see watch_in_front), and Win let go there would seem held for good.
fn plain_win() -> bool {
    ENABLED.load(Ordering::Relaxed) && (held(VK_LWIN) || held(VK_RWIN)) && !held(VK_SHIFT) && !held(VK_CONTROL) && !held(VK_MENU)
}

unsafe extern "system" fn keyboard_proc(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    if code >= 0 {
        let k = unsafe { &*(l.0 as *const KBDLLHOOKSTRUCT) };
        let down = matches!(w.0 as u32, WM_KEYDOWN | WM_SYSKEYDOWN);
        if k.vkCode as u16 == VK_SPACE.0 {
            let now = k.time.max(1);
            if down && plain_win() {
                // A key held down repeats: not another Win+Space. Its release may never have come
                // here (gone to the island, in front by then): a press long after is a new one.
                let last = SPACE_AT.swap(now, Ordering::Relaxed);
                if last == 0 || now.wrapping_sub(last) > REPEAT_MS { fire_once(false); }
                return LRESULT(1);
            }
            if down { SPACE_AT.store(0, Ordering::Relaxed); } // a plain Space: the last one was let go
            else if SPACE_AT.swap(0, Ordering::Relaxed) != 0 { return LRESULT(1); }
        }
    }
    unsafe { CallNextHookEx(None, code, w, l) }
}

fn ours_in_front() -> bool {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(GetForegroundWindow(), Some(&mut pid)) };
    pid == std::process::id()
}

/// While a window of Kysland has the keyboard (the open Spotlight, the settings), Windows doesn't
/// call Kysland's keyboard hook: Win+Space is watched for then from the keys' state, every 20 ms
/// (a key press lasts longer). It can't be kept from Windows that way: with several keyboard
/// layouts, Windows also goes to the next one then.
fn watch_in_front() {
    std::thread::spawn(|| {
        let mut was = false;
        loop {
            std::thread::sleep(Duration::from_millis(20));
            let space = ENABLED.load(Ordering::Relaxed) && held(VK_SPACE);
            if space && !was && ours_in_front() && plain_win() && !just_kept() { fire_once(false); }
            was = space;
        }
    });
}

/// The Space the hook just kept (it opened the Spotlight), held a bit long: its repeats now go to
/// the island, they're not another Win+Space.
fn just_kept() -> bool {
    let at = SPACE_AT.load(Ordering::Relaxed);
    at != 0 && unsafe { windows::Win32::System::SystemInformation::GetTickCount() }.wrapping_sub(at) < 700
}

/// Four fingers pinched on the touchpad (touchpad.rs): like Win+Space; spread (`close`), it closes.
pub fn gesture(close: bool) {
    if ENABLED.load(Ordering::Relaxed) { fire_once(close); }
}

/// The hook and the watch may both see the same Win+Space: it counts once.
fn fire_once(close: bool) {
    static LAST: AtomicU64 = AtomicU64::new(0);
    let now = util::now_ms() as u64;
    if now.saturating_sub(LAST.swap(now, Ordering::Relaxed)) < 300 { return; }
    std::thread::spawn(move || fire(close)); // off the hook: Windows removes a hook that's slow to return
}

fn fire(close: bool) {
    unsafe {
        keybd_event(VK_MASK, 0, KEYBD_EVENT_FLAGS(0), 0);
        keybd_event(VK_MASK, 0, KEYEVENTF_KEYUP, 0);
    }
    if let Some(f) = ON_KEY.lock().unwrap().as_ref() { f(close); }
}

/// Win+Space for Kysland (`on_key` runs on its own thread each time), or left to Windows.
pub fn set_hotkey(on: bool, on_key: impl Fn(bool) + Send + 'static) {
    *ON_KEY.lock().unwrap() = Some(Box::new(on_key));
    ENABLED.store(on, Ordering::Relaxed);
    if !on { return; }
    STARTED.call_once(|| {
        std::thread::spawn(|| unsafe {
            let module: Option<HINSTANCE> = GetModuleHandleW(None).ok().map(|m| m.into());
            if let Err(e) = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_proc), module, 0) {
                util::log(&format!("Win+Space: no keyboard hook ({e})"));
                return;
            }
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {}
        });
        watch_in_front();
    });
    warm();
}

// --- Apps -------------------------------------------------------------------------------------------

/// COM for the shell's objects, on the thread that uses them.
struct Com;
impl Com {
    fn init() -> Option<Com> { unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok().then_some(Com) } }
}
impl Drop for Com {
    fn drop(&mut self) { unsafe { CoUninitialize() } }
}

/// `f` on a thread of its own, with COM ready for it (a command's thread may have COM set up
/// otherwise by what ran there before).
fn on_com_thread<R: Send + 'static>(f: impl FnOnce() -> R + Send + 'static) -> Option<R> {
    std::thread::spawn(move || { let _com = Com::init()?; Some(f()) }).join().ok().flatten()
}

fn display_name(item: &IShellItem, kind: SIGDN) -> Option<String> {
    unsafe {
        let p: PWSTR = item.GetDisplayName(kind).ok()?;
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as *const c_void));
        s.filter(|s| !s.is_empty())
    }
}

/// The apps of the Start menu, as its "All apps" lists them: the shell's Applications folder, with
/// the shortcuts and the Store's apps, each once. `id`: its name in that folder (a Store app's ID,
/// a program's path...), to open it or get its icon.
fn list_apps() -> Vec<(String, String)> {
    on_com_thread(list_apps_here).unwrap_or_default()
}

fn list_apps_here() -> Vec<(String, String)> {
    let mut apps = Vec::new();
    unsafe {
        let Ok(folder) = SHGetKnownFolderItem::<IShellItem>(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None) else { return apps };
        let Ok(items) = folder.BindToHandler::<_, IEnumShellItems>(None, &BHID_EnumItems) else { return apps };
        loop {
            let mut batch: [Option<IShellItem>; 32] = Default::default();
            let mut n = 0u32;
            if items.Next(&mut batch, Some(&mut n)).is_err() || n == 0 { break; }
            for item in batch.iter().take(n as usize).flatten() {
                if let (Some(name), Some(id)) = (display_name(item, SIGDN_NORMALDISPLAY), display_name(item, SIGDN_PARENTRELATIVEPARSING)) {
                    apps.push((name, id));
                }
            }
        }
    }
    apps.sort();
    apps.dedup();
    apps
}

struct Index { apps: Vec<(String, String)>, at: Instant }
static INDEX: Mutex<Option<Index>> = Mutex::new(None);
static REFRESHING: AtomicBool = AtomicBool::new(false);
/// Apps installed or removed show up at the next opening after this.
const STALE: Duration = Duration::from_secs(60);

fn as_json(apps: &[(String, String)]) -> serde_json::Value {
    json!(apps.iter().map(|(name, id)| json!({ "name": name, "id": id })).collect::<Vec<_>>())
}

/// Listed again in the background; the island gets the new list ("spotlight-apps") if it changed.
fn refresh() {
    if REFRESHING.swap(true, Ordering::SeqCst) { return; }
    std::thread::spawn(|| {
        let apps = list_apps();
        let changed = {
            let mut index = INDEX.lock().unwrap();
            let changed = index.as_ref().is_none_or(|i| i.apps != apps);
            *index = Some(Index { apps: apps.clone(), at: Instant::now() });
            changed
        };
        REFRESHING.store(false, Ordering::SeqCst);
        if changed { hub::emit("spotlight-apps", as_json(&apps)); }
    });
}

/// Listed ahead (Kysland starting with the option on), so the first Win+Space finds them at once.
fn warm() {
    if INDEX.lock().unwrap().is_none() { refresh(); }
}

/// The apps (name, id) for the island's search: the last list (listed again behind it when it's
/// old), or listed now the first time.
pub fn apps() -> serde_json::Value {
    let cached = INDEX.lock().unwrap().as_ref().map(|i| (as_json(&i.apps), i.at.elapsed() > STALE));
    match cached {
        Some((apps, stale)) => {
            if stale { refresh(); }
            apps
        }
        None => {
            let apps = list_apps();
            let json = as_json(&apps);
            *INDEX.lock().unwrap() = Some(Index { apps, at: Instant::now() });
            json
        }
    }
}

fn app_path(id: &str) -> String { format!("shell:AppsFolder\\{id}") }

/// Opens an app of the list.
pub fn open(id: &str) { crate::win32::shell_open(&app_path(id)); }

static ICONS: Mutex<Option<HashMap<String, Option<String>>>> = Mutex::new(None);

/// Icons of apps of the list (`px` pixels square), as PNG data URLs, by id; kept once made.
pub fn icons(ids: &[String], px: i32) -> HashMap<String, String> {
    let px = px.clamp(16, 256);
    let mut out = HashMap::new();
    let mut todo = Vec::new();
    {
        let mut cache = ICONS.lock().unwrap();
        let cache = cache.get_or_insert_with(HashMap::new);
        for id in ids.iter().take(40) {
            match cache.get(&format!("{px}|{id}")) {
                Some(Some(url)) => { out.insert(id.clone(), url.clone()); }
                Some(None) => {}
                None => todo.push(id.clone()),
            }
        }
    }
    if todo.is_empty() { return out; }
    let made = on_com_thread(move || todo.into_iter().map(|id| { let url = icon(&id, px); (id, url) }).collect::<Vec<_>>()).unwrap_or_default();
    let mut cache = ICONS.lock().unwrap();
    let cache = cache.get_or_insert_with(HashMap::new);
    for (id, url) in made {
        if let Some(u) = &url { out.insert(id.clone(), u.clone()); }
        cache.insert(format!("{px}|{id}"), url);
    }
    out
}

fn icon(id: &str, px: i32) -> Option<String> {
    unsafe {
        let item: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(app_path(id)), None).ok()?;
        let factory: IShellItemImageFactory = windows::core::Interface::cast(&item).ok()?;
        let bmp = factory.GetImage(SIZE { cx: px, cy: px }, SIIGBF_ICONONLY).ok()?;
        let rgba = bitmap_rgba(bmp);
        let _ = DeleteObject(HGDIOBJ(bmp.0));
        let (px, w, h) = rgba?;
        Some(util::png_data_url(&px, w, h))
    }
}

/// A 32-bit bitmap's pixels as straight RGBA. The shell's images come with their alpha
/// premultiplied (no color above its alpha), and old icons without any alpha (all 0: opaque).
fn bitmap_rgba(bmp: HBITMAP) -> Option<(Vec<u8>, u32, u32)> {
    unsafe {
        let mut info = BITMAP::default();
        if GetObjectW(HGDIOBJ(bmp.0), std::mem::size_of::<BITMAP>() as i32, Some(&mut info as *mut BITMAP as *mut c_void)) == 0 { return None; }
        let (w, h) = (info.bmWidth, info.bmHeight.abs());
        if w <= 0 || h <= 0 { return None; }
        let mut bmi = BITMAPINFO::default();
        bmi.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1,
            biBitCount: 32, biCompression: BI_RGB.0, ..Default::default()
        };
        let mut px = vec![0u8; (w * h * 4) as usize];
        let dc = GetDC(None);
        let lines = GetDIBits(dc, bmp, 0, h as u32, Some(px.as_mut_ptr() as *mut c_void), &mut bmi, DIB_RGB_COLORS);
        ReleaseDC(None, dc);
        if lines == 0 { return None; }
        let no_alpha = px.chunks_exact(4).all(|p| p[3] == 0);
        let premultiplied = !no_alpha && px.chunks_exact(4).all(|p| p[0] <= p[3] && p[1] <= p[3] && p[2] <= p[3]);
        for p in px.chunks_exact_mut(4) {
            p.swap(0, 2); // BGRA → RGBA
            if no_alpha {
                p[3] = 255;
            } else if premultiplied && p[3] > 0 && p[3] < 255 {
                let a = p[3] as u32;
                for c in &mut p[..3] { *c = ((*c as u32 * 255 + a / 2) / a).min(255) as u8; }
            }
        }
        Some((px, w as u32, h as u32))
    }
}
