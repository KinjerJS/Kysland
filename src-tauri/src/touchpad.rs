//! Four fingers pinched together on the touchpad open the Spotlight, like Win+Space (or close it, if
//! it's open); spread apart, they close it. A precision touchpad sends where each finger is, as raw
//! input: they're followed here. Windows has no gesture of its own there (its four-finger gestures
//! are swipes and a tap: the fingers move together, or not at all).
use crate::{spotlight, util};
use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Once;
use windows::core::w;
use windows::Win32::Devices::HumanInterfaceDevice::{
    HidP_GetCaps, HidP_GetUsageValue, HidP_GetUsages, HidP_GetValueCaps, HidP_Input, HIDP_CAPS, HIDP_STATUS_SUCCESS, HIDP_VALUE_CAPS,
    PHIDP_PREPARSED_DATA,
};
use windows::Win32::Foundation::{HANDLE, HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::{
    GetRawInputData, GetRawInputDeviceInfoW, RegisterRawInputDevices, HRAWINPUT, RAWINPUTDEVICE, RAWINPUTHEADER, RIDEV_INPUTSINK, RIDI_PREPARSEDDATA,
    RID_INPUT, RIM_TYPEHID,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, RegisterClassW, HWND_MESSAGE, MSG, WINDOW_EX_STYLE, WINDOW_STYLE, WM_INPUT, WNDCLASSW,
};

static ENABLED: AtomicBool = AtomicBool::new(false);
static STARTED: Once = Once::new();

/// The pinch follows the touchpad (from the first time it's turned on), or not anymore.
pub fn set_enabled(on: bool) {
    ENABLED.store(on, Ordering::Relaxed);
    if on { STARTED.call_once(|| { std::thread::spawn(|| unsafe { listen() }); }); }
}

// HID usages of a precision touchpad.
const PAGE_DESKTOP: u16 = 0x01;
const PAGE_DIGITIZER: u16 = 0x0D;
const X: u16 = 0x30;
const Y: u16 = 0x31;
const TIP: u16 = 0x42;
const CONTACT_COUNT: u16 = 0x54;
const TOUCH_PAD: u16 = 0x05;

/// Pinched to this share of how spread the fingers were (or spread to that much more), the centre
/// of the hand staying about where it was (not a swipe): it's a pinch. Measured on an ELAN pad:
/// Windows' own four-finger swipes and taps stay within ×0.77 to ×1.13, a pinch ends near ×0.45 to ×0.75.
const PINCHED: f64 = 0.7;
const SPREAD: f64 = 1.35;
const DRIFT: f64 = 1.0; // of the fingers' first spread

/// A touchpad as its reports are read: where its fingers are (one link collection each), and its
/// size per unit (mm, or the unit it gives), so a pinch is judged the same both ways.
struct Pad { pre: Vec<u8>, fingers: Vec<u16>, scale: (f64, f64), counts: bool }

impl Pad {
    unsafe fn describe(device: HANDLE) -> Option<Pad> {
        let mut size = 0u32;
        unsafe { GetRawInputDeviceInfoW(Some(device), RIDI_PREPARSEDDATA, None, &mut size) };
        if size == 0 { return None; }
        let mut pre = vec![0u8; size as usize];
        if unsafe { GetRawInputDeviceInfoW(Some(device), RIDI_PREPARSEDDATA, Some(pre.as_mut_ptr() as *mut c_void), &mut size) } as i32 <= 0 { return None; }
        let p = PHIDP_PREPARSED_DATA(pre.as_ptr() as isize);
        let mut caps = HIDP_CAPS::default();
        if unsafe { HidP_GetCaps(p, &mut caps) } != HIDP_STATUS_SUCCESS { return None; }
        let mut n = caps.NumberInputValueCaps;
        let mut values: Vec<HIDP_VALUE_CAPS> = vec![unsafe { std::mem::zeroed() }; n as usize];
        if unsafe { HidP_GetValueCaps(HidP_Input, values.as_mut_ptr(), &mut n, p) } != HIDP_STATUS_SUCCESS { return None; }
        let usage = |v: &HIDP_VALUE_CAPS| if v.IsRange { unsafe { v.Anonymous.Range.UsageMin } } else { unsafe { v.Anonymous.NotRange.Usage } };
        let axis = |u: u16| values.iter().filter(|v| v.UsagePage == PAGE_DESKTOP && usage(v) == u).collect::<Vec<_>>();
        let (xs, ys) = (axis(X), axis(Y));
        let fingers: Vec<u16> = xs.iter().map(|v| v.LinkCollection).collect();
        let per_unit = |v: Option<&&HIDP_VALUE_CAPS>| v.map_or(1.0, |v| {
            let logical = (v.LogicalMax - v.LogicalMin).max(1) as f64;
            let physical = (v.PhysicalMax - v.PhysicalMin) as f64;
            if physical > 0.0 { physical / logical } else { 1.0 / logical }
        });
        let pad = Pad {
            scale: (per_unit(xs.first()), per_unit(ys.first())),
            counts: values.iter().any(|v| v.UsagePage == PAGE_DIGITIZER && usage(v) == CONTACT_COUNT),
            fingers, pre,
        };
        util::log(&format!("touchpad: {} fingers followed{}", pad.fingers.len(), if pad.counts { "" } else { " (no contact count)" }));
        (!pad.fingers.is_empty()).then_some(pad)
    }

    fn data(&self) -> PHIDP_PREPARSED_DATA { PHIDP_PREPARSED_DATA(self.pre.as_ptr() as isize) }

    fn value(&self, report: &[u8], page: u16, link: Option<u16>, usage: u16) -> Option<u32> {
        let mut v = 0u32;
        (unsafe { HidP_GetUsageValue(HidP_Input, page, link, usage, &mut v, self.data(), report) } == HIDP_STATUS_SUCCESS).then_some(v)
    }

    fn touching(&self, report: &mut [u8], link: u16) -> bool {
        let mut list = [0u16; 16];
        let mut len = list.len() as u32;
        let ok = unsafe { HidP_GetUsages(HidP_Input, PAGE_DIGITIZER, Some(link), list.as_mut_ptr(), &mut len, self.data(), report) } == HIDP_STATUS_SUCCESS;
        ok && list[..len as usize].contains(&TIP)
    }
}

/// The fingers of a frame, which may come in several reports (a touchpad in hybrid mode: the first
/// one says how many contacts the frame has).
#[derive(Default)]
struct Frame { total: u32, seen: u32, points: Vec<(f64, f64)> }

/// Four (or five) fingers down: how spread they were and where their centre was when they landed.
struct Pinch { fingers: usize, spread: f64, centre: (f64, f64), done: bool, low: f64, high: f64 }

#[derive(Default)]
struct State { pads: HashMap<isize, Option<Pad>>, frame: Frame, pinch: Option<Pinch> }

thread_local! { static STATE: RefCell<State> = RefCell::new(State::default()); }

unsafe fn listen() {
    let module: Option<HINSTANCE> = unsafe { GetModuleHandleW(None) }.ok().map(Into::into);
    let class = w!("KyslandTouchpad");
    let wc = WNDCLASSW { lpfnWndProc: Some(window_proc), hInstance: module.unwrap_or_default(), lpszClassName: class, ..Default::default() };
    unsafe {
        RegisterClassW(&wc);
        let h = match CreateWindowExW(WINDOW_EX_STYLE::default(), class, w!(""), WINDOW_STYLE::default(), 0, 0, 0, 0, Some(HWND_MESSAGE), None, module, None) {
            Ok(h) => h,
            Err(e) => return util::log(&format!("touchpad: no window ({e})")),
        };
        let pads = RAWINPUTDEVICE { usUsagePage: PAGE_DIGITIZER, usUsage: TOUCH_PAD, dwFlags: RIDEV_INPUTSINK, hwndTarget: h };
        if let Err(e) = RegisterRawInputDevices(&[pads], std::mem::size_of::<RAWINPUTDEVICE>() as u32) {
            return util::log(&format!("touchpad: no raw input ({e})"));
        }
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() { DispatchMessageW(&msg); }
    }
}

unsafe extern "system" fn window_proc(h: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    if msg == WM_INPUT && ENABLED.load(Ordering::Relaxed) { unsafe { read(HRAWINPUT(l.0 as *mut c_void)) }; }
    unsafe { DefWindowProcW(h, msg, w, l) }
}

/// One raw input message: its reports (RAWHID: their size, their number, then them).
unsafe fn read(input: HRAWINPUT) {
    let header = std::mem::size_of::<RAWINPUTHEADER>();
    let mut size = 0u32;
    unsafe { GetRawInputData(input, RID_INPUT, None, &mut size, header as u32) };
    let mut buf = vec![0u8; size as usize];
    if size == 0 || unsafe { GetRawInputData(input, RID_INPUT, Some(buf.as_mut_ptr() as *mut c_void), &mut size, header as u32) } != size { return; }
    let head: RAWINPUTHEADER = unsafe { std::ptr::read_unaligned(buf.as_ptr() as *const RAWINPUTHEADER) };
    if head.dwType != RIM_TYPEHID.0 || buf.len() < header + 8 { return; }
    let word = |at: usize| u32::from_le_bytes([buf[at], buf[at + 1], buf[at + 2], buf[at + 3]]) as usize;
    let (len, count) = (word(header), word(header + 4));
    let device = head.hDevice;
    STATE.with(|s| {
        let s = &mut *s.borrow_mut();
        for i in 0..count {
            let start = header + 8 + i * len;
            if len == 0 || start + len > buf.len() { break; }
            report(s, device, &mut buf[start..start + len]);
        }
    });
}

fn report(s: &mut State, device: HANDLE, report: &mut [u8]) {
    let pad = s.pads.entry(device.0 as isize).or_insert_with(|| unsafe { Pad::describe(device) });
    let Some(pad) = pad else { return };
    // A new frame: as many contacts as it says (or all the fingers a report can hold).
    let count = if pad.counts { pad.value(report, PAGE_DIGITIZER, None, CONTACT_COUNT).unwrap_or(0) } else { pad.fingers.len() as u32 };
    if count > 0 { s.frame = Frame { total: count, ..Default::default() }; }
    if s.frame.seen >= s.frame.total { return; } // nothing expected
    for &link in &pad.fingers {
        if s.frame.seen >= s.frame.total { break; }
        s.frame.seen += 1;
        if !pad.touching(report, link) { continue; } // lifted
        if let (Some(x), Some(y)) = (pad.value(report, PAGE_DESKTOP, Some(link), X), pad.value(report, PAGE_DESKTOP, Some(link), Y)) {
            s.frame.points.push((x as f64 * pad.scale.0, y as f64 * pad.scale.1));
        }
    }
    if s.frame.seen >= s.frame.total {
        let points = std::mem::take(&mut s.frame.points);
        gesture(&mut s.pinch, &points);
    }
}

/// Four fingers or more: their spread (mean distance to their centre) against when they landed.
fn gesture(pinch: &mut Option<Pinch>, points: &[(f64, f64)]) {
    if points.len() < 4 {
        if let Some(p) = pinch.take() {
            util::log(&format!("touchpad: {} fingers, spread ×{:.2} to ×{:.2}{}", p.fingers, p.low, p.high, if p.done { "" } else { " (no pinch)" }));
        }
        return;
    }
    let n = points.len() as f64;
    let centre = (points.iter().map(|p| p.0).sum::<f64>() / n, points.iter().map(|p| p.1).sum::<f64>() / n);
    let spread = points.iter().map(|p| (p.0 - centre.0).hypot(p.1 - centre.1)).sum::<f64>() / n;
    match pinch {
        // One more finger (the thumb landing): judged from there, its spread is another one.
        Some(p) if p.fingers == points.len() => {
            if p.spread <= 0.0 { return; }
            let k = spread / p.spread;
            p.low = p.low.min(k);
            p.high = p.high.max(k);
            let drift = (centre.0 - p.centre.0).hypot(centre.1 - p.centre.1);
            if p.done || drift > p.spread * DRIFT { return; }
            if k < PINCHED { p.done = true; spotlight::gesture(false); }
            else if k > SPREAD { p.done = true; spotlight::gesture(true); }
        }
        _ => {
            let done = pinch.as_ref().is_some_and(|p| p.done);
            *pinch = Some(Pinch { fingers: points.len(), spread, centre, done, low: 1.0, high: 1.0 });
        }
    }
}
