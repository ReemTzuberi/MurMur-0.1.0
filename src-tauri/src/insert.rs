//! Puts text into whatever app has focus: put it on the clipboard, press Ctrl+V,
//! then put the user's clipboard back.

use enigo::{Direction, Enigo, Key, Keyboard, Settings};
use std::thread::sleep;
use std::time::Duration;

pub fn paste(text: &str, restore_clipboard: bool) -> Result<(), String> {
    if text.is_empty() {
        return Ok(());
    }
    let mut cb = arboard::Clipboard::new().map_err(|e| format!("Clipboard unavailable: {e}"))?;
    let previous = if restore_clipboard { cb.get_text().ok() } else { None };
    cb.set_text(text.to_string()).map_err(|e| format!("Clipboard unavailable: {e}"))?;
    sleep(Duration::from_millis(45));

    let mut en = Enigo::new(&Settings::default()).map_err(|e| format!("Keyboard control unavailable: {e}"))?;
    // The hotkey's own modifiers may still be physically down; release them first so the
    // target app sees a clean Ctrl+V and not Ctrl+Alt+V.
    for k in [Key::Alt, Key::Shift, Key::Meta] {
        let _ = en.key(k, Direction::Release);
    }
    en.key(Key::Control, Direction::Press).map_err(|e| e.to_string())?;
    let v = en.key(Key::Unicode('v'), Direction::Click);
    let _ = en.key(Key::Control, Direction::Release);
    v.map_err(|e| e.to_string())?;

    if let Some(prev) = previous {
        sleep(Duration::from_millis(220));
        let _ = cb.set_text(prev);
    }
    Ok(())
}

/// Launch a program, shortcut or URL with the system's default handler. The target is never
/// passed through a shell: it is a URL, a shortcut file Murmur found itself, or a fixed
/// program name from a built-in table.
pub fn launch(target: &str) -> Result<(), String> {
    #[cfg(windows)]
    let r = {
        let lower = target.to_ascii_lowercase();
        if lower.starts_with("http://") || lower.starts_with("https://") {
            std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", target]).spawn()
        } else if lower.ends_with(".lnk") || lower.ends_with(".url") || target.ends_with(':') {
            // shortcuts and protocol handlers (ms-settings:) open through Explorer
            std::process::Command::new("explorer").arg(target).spawn()
        } else {
            std::process::Command::new(target).spawn()
        }
    };
    #[cfg(not(windows))]
    let r = std::process::Command::new("xdg-open").arg(target).spawn();
    r.map(|_| ()).map_err(|e| format!("Could not open {target}: {e}"))
}

/// Open a file or folder with its usual program (a .bat runs in its own console window).
pub fn open_path(path: &str) -> Result<(), String> {
    #[cfg(windows)]
    let r = {
        use std::os::windows::process::CommandExt;
        if std::path::Path::new(path).is_dir() {
            std::process::Command::new("explorer").arg(path).spawn()
        } else {
            // `start` hands the file to Windows like a double-click would; the outer cmd stays hidden
            std::process::Command::new("cmd").args(["/c", "start", "", path]).creation_flags(0x0800_0000).spawn()
        }
    };
    #[cfg(not(windows))]
    let r = std::process::Command::new("xdg-open").arg(path).spawn();
    r.map(|_| ()).map_err(|e| format!("Could not open {path}: {e}"))
}

// ───────────── focus: type into the window the user started in ─────────────

#[cfg(windows)]
mod win {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowLongPtrW, IsWindow, SetForegroundWindow, SetWindowLongPtrW, SetWindowPos,
        ShowWindow, GWL_EXSTYLE, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
        SW_HIDE, SW_SHOWNOACTIVATE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    };

    pub fn foreground() -> isize {
        unsafe { GetForegroundWindow() as isize }
    }
    /// Bring `h` back to the front if something else took focus. Returns false if it's gone.
    pub fn restore(h: isize) -> bool {
        if h == 0 {
            return false;
        }
        let hw = h as HWND;
        unsafe { IsWindow(hw) != 0 && (GetForegroundWindow() == hw || SetForegroundWindow(hw) != 0) }
    }
    /// A window that never takes keyboard focus and stays out of Alt+Tab.
    pub fn make_no_activate(h: isize) {
        let hw = h as HWND;
        unsafe {
            let ex = GetWindowLongPtrW(hw, GWL_EXSTYLE);
            SetWindowLongPtrW(hw, GWL_EXSTYLE, ex | (WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW) as isize);
        }
    }
    pub fn hide(h: isize) {
        unsafe {
            ShowWindow(h as HWND, SW_HIDE);
        }
    }
    pub fn show_no_activate(h: isize) {
        let hw = h as HWND;
        unsafe {
            ShowWindow(hw, SW_SHOWNOACTIVATE);
            SetWindowPos(hw, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
        }
    }
}

#[cfg(windows)]
pub use win::{foreground, hide, make_no_activate, restore, show_no_activate};

#[cfg(not(windows))]
pub fn foreground() -> isize { 0 }
#[cfg(not(windows))]
pub fn restore(_h: isize) -> bool { true }
#[cfg(not(windows))]
pub fn make_no_activate(_h: isize) {}
#[cfg(not(windows))]
pub fn show_no_activate(_h: isize) {}
#[cfg(not(windows))]
pub fn hide(_h: isize) {}
