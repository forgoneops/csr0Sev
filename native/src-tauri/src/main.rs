#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader, Write};
#[cfg(test)]
use std::io::Read;
use std::net::{SocketAddr, TcpStream};
#[cfg(test)]
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use url::Url;

const READY_TIMEOUT: Duration = Duration::from_secs(15);
const SCREENSHOT_RAF: &str = "(()=>{let n=0;const tick=()=>{if(++n>=120){location.href='caesar://screenshot-ready';return}requestAnimationFrame(tick)};requestAnimationFrame(tick)})()";

#[derive(Debug)]
struct SidecarAddress {
    socket: SocketAddr,
    url: Url,
}

fn parse_sidecar_address(line: &str) -> Option<SidecarAddress> {
    let address = line.trim().strip_prefix("Shell screen: http://")?.strip_suffix('/')?;
    let socket: SocketAddr = address.parse().ok()?;
    if !socket.ip().is_loopback() || socket.port() == 0 {
        return None;
    }
    let url = Url::parse(&format!("http://{socket}/")).ok()?;
    Some(SidecarAddress { socket, url })
}

fn wait_until_ready(address: SocketAddr, timeout: Duration) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    let mut last_error = "no response".to_owned();
    while Instant::now() < deadline {
        match TcpStream::connect_timeout(&address, Duration::from_millis(200)) {
            Ok(mut stream) => {
                stream.set_read_timeout(Some(Duration::from_millis(300))).ok();
                stream.set_write_timeout(Some(Duration::from_millis(300))).ok();
                let host = address.to_string();
                if let Err(error) = write!(stream, "GET / HTTP/1.0\r\nHost: {host}\r\n\r\n") {
                    last_error = error.to_string();
                } else {
                    let mut response = String::new();
                    match BufReader::new(stream).read_line(&mut response) {
                        Ok(_) if response.starts_with("HTTP/1.") && response.contains(" 200 ") => return Ok(()),
                        Ok(_) => last_error = format!("unexpected response: {}", response.trim()),
                        Err(error) => last_error = error.to_string(),
                    }
                }
            }
            Err(error) => last_error = error.to_string(),
        }
        thread::sleep(Duration::from_millis(50));
    }
    Err(format!("The local screen server did not become ready: {last_error}"))
}

struct SidecarProcess {
    child: Child,
    _stdin: Option<ChildStdin>,
    address: SidecarAddress,
}

impl Drop for SidecarProcess {
    fn drop(&mut self) {
        self._stdin.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Clone)]
struct SidecarState(Arc<Mutex<Option<SidecarProcess>>>);

fn sidecar_path() -> Result<PathBuf, String> {
    let executable = std::env::current_exe().map_err(|e| format!("Cannot locate Caesar: {e}"))?;
    let parent = executable.parent().ok_or_else(|| "Cannot locate Caesar's application folder.".to_owned())?;
    Ok(parent.join(if cfg!(windows) { "caesar-shell-server.exe" } else { "caesar-shell-server" }))
}

fn start_sidecar() -> Result<SidecarProcess, String> {
    let executable = sidecar_path()?;
    let mut command = Command::new(&executable);
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit());
    // The Bun-compiled server is a console program; without this a GUI launch on Windows
    // pops an empty black console window next to Caesar for the whole session.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command
        .spawn()
        .map_err(|e| format!("Could not start {}: {e}", executable.display()))?;
    let stdin = child.stdin.take().ok_or_else(|| "The screen server input pipe was not created.".to_owned())?;
    let stdout = child.stdout.take().ok_or_else(|| "The screen server output pipe was not created.".to_owned())?;
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut line = String::new();
        let result = BufReader::new(stdout).read_line(&mut line).map(|_| line);
        let _ = sender.send(result);
    });
    let deadline = Instant::now() + READY_TIMEOUT;
    let line = match receiver.recv_timeout(READY_TIMEOUT) {
        Ok(Ok(line)) => line,
        Ok(Err(error)) => { let _ = child.kill(); return Err(format!("Could not read the screen server address: {error}")); }
        Err(error) => { let _ = child.kill(); return Err(format!("The screen server did not print its address within 15 seconds: {error}")); }
    };
    let address = match parse_sidecar_address(&line) {
        Some(address) => address,
        None => { let _ = child.kill(); return Err(format!("The screen server printed an invalid address: {}", line.trim())); }
    };
    let remaining = deadline.saturating_duration_since(Instant::now());
    if let Err(reason) = wait_until_ready(address.socket, remaining) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(reason);
    }
    Ok(SidecarProcess { child, _stdin: Some(stdin), address })
}

fn is_same_origin(candidate: &Url, expected: &Url) -> bool {
    candidate.scheme() == expected.scheme()
        && candidate.host_str() == expected.host_str()
        && candidate.port_or_known_default() == expected.port_or_known_default()
        && candidate.username().is_empty()
        && candidate.password().is_none()
}

fn allowed_origin(state: &Mutex<Option<SidecarProcess>>) -> Option<Url> {
    state.lock().ok()?.as_ref().map(|sidecar| sidecar.address.url.clone())
}

fn app_icon() -> tauri::image::Image<'static> {
    let mut pixels = vec![0u8; 32 * 32 * 4];
    for y in 0..32usize {
        for x in 0..32usize {
            let cut_corner = !(x >= 27 && y < 5);
            let c_mark = (9..24).contains(&x) && (7..25).contains(&y)
                && (x < 13 || y < 11 || y > 20 || x > 19);
            let color = if !cut_corner { [0, 0, 0, 0] } else if c_mark { [255, 255, 255, 255] } else { [23, 91, 69, 255] };
            let offset = (y * 32 + x) * 4;
            pixels[offset..offset + 4].copy_from_slice(&color);
        }
    }
    tauri::image::Image::new_owned(pixels, 32, 32)
}

fn show_error(window: &WebviewWindow, reason: &str) {
    let reason = serde_json::to_string(reason).unwrap_or_else(|_| "\"Unknown startup error\"".into());
    let _ = window.eval(&format!("document.querySelectorAll('.reason').forEach(n=>n.textContent={reason})"));
}

fn retry_from_error(app: tauri::AppHandle, state: Arc<Mutex<Option<SidecarProcess>>>) {
    thread::spawn(move || {
        let started = start_sidecar();
        let (url, reason) = match started {
            Ok(sidecar) => {
                let url = sidecar.address.url.clone();
                if let Ok(mut state) = state.lock() { *state = Some(sidecar); }
                (Some(url), None)
            }
            Err(reason) => (None, Some(reason)),
        };
        let app_for_main = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(window) = app_for_main.get_webview_window("main") {
                if let Some(url) = url { let _ = window.navigate(url); }
                else if let Some(reason) = reason { show_error(&window, &reason); }
            }
        });
    });
}

#[cfg(target_os = "linux")]
fn capture_screenshot(window: WebviewWindow, app: tauri::AppHandle, path: PathBuf) {
    let parent = path.parent().unwrap_or_else(|| std::path::Path::new("."));
    if let Err(error) = std::fs::create_dir_all(parent) {
        eprintln!("Could not create screenshot folder: {error}");
        app.exit(1);
        return;
    }
    let app_for_capture = app.clone();
    let result = window.with_webview(move |platform| {
        use webkit2gtk::WebViewExt;
        let view = platform.inner();
        view.snapshot(
            webkit2gtk::SnapshotRegion::Visible,
            webkit2gtk::SnapshotOptions::NONE,
            None::<&webkit2gtk::gio::Cancellable>,
            move |result| {
                let saved = result.map_err(|e| e.to_string()).and_then(|surface| {
                    let mut file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
                    surface.write_to_png(&mut file).map_err(|e| e.to_string())
                });
                let ok = match saved {
                    Ok(()) => true,
                    Err(error) => { eprintln!("Could not save screenshot: {error}"); false }
                };
                app_for_capture.exit(if ok { 0 } else { 1 });
            },
        );
    });
    if let Err(error) = result { eprintln!("Could not capture the WebView: {error}"); app.exit(1); }
}

#[cfg(not(target_os = "linux"))]
fn capture_screenshot(_window: WebviewWindow, app: tauri::AppHandle, _path: PathBuf) {
    eprintln!("The screenshot capture hook is currently implemented for Linux WebKitGTK.");
    app.exit(1);
}

fn screenshot_path() -> Option<PathBuf> {
    let mut args = std::env::args_os().skip(1);
    while let Some(arg) = args.next() {
        if arg == "--screenshot" { return args.next().map(PathBuf::from); }
    }
    None
}

fn main() {
    let screenshot = screenshot_path();
    let screenshot_enabled = screenshot.is_some();
    let shared_sidecar = Arc::new(Mutex::new(None::<SidecarProcess>));
    let close_state = shared_sidecar.clone();
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_focus();
            }
        }))
        .on_window_event(move |window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                if let Ok(mut state) = close_state.lock() { state.take(); }
            }
        })
        .setup(move |app| {
            let startup = start_sidecar();
            let (destination, expected_origin, startup_error) = match startup {
                Ok(sidecar) => {
                    let url = sidecar.address.url.clone();
                    if let Ok(mut state) = shared_sidecar.lock() { *state = Some(sidecar); }
                    (WebviewUrl::External(url.clone()), Some(url), None)
                }
                Err(reason) => (WebviewUrl::App("error.html".into()), None, Some(reason)),
            };
            app.manage(SidecarState(shared_sidecar.clone()));
            let app_for_navigation = app.handle().clone();
            let state_for_navigation = shared_sidecar.clone();
            let error_for_load = startup_error.clone();
            let origin_for_load = expected_origin.clone();
            let window_builder = WebviewWindowBuilder::new(app, "main", destination)
                .title("Caesar")
                .inner_size(1440.0, 900.0)
                .min_inner_size(390.0, 640.0)
                .resizable(true)
                .focused(!screenshot_enabled)
                .always_on_bottom(cfg!(target_os = "windows") && screenshot_enabled)
                .on_navigation(move |url| {
                    if url.scheme() == "caesar" && url.host_str() == Some("retry") {
                        retry_from_error(app_for_navigation.clone(), state_for_navigation.clone());
                        return false;
                    }
                    if url.scheme() == "caesar" && url.host_str() == Some("screenshot-ready") {
                        if let Some(path) = screenshot.clone() {
                            if let Some(window) = app_for_navigation.get_webview_window("main") {
                                capture_screenshot(window, app_for_navigation.clone(), path);
                            }
                        }
                        return false;
                    }
                    if url.scheme() == "tauri" && url.host_str() == Some("localhost") { return true; }
                    allowed_origin(&state_for_navigation).is_some_and(|origin| is_same_origin(url, &origin))
                })
                .on_page_load(move |window, payload| {
                    if payload.url().path().ends_with("error.html") {
                        if let Some(reason) = &error_for_load { show_error(&window, reason); }
                        if screenshot_enabled { let _ = window.eval(SCREENSHOT_RAF); }
                    } else if screenshot_enabled && origin_for_load.as_ref().is_some_and(|origin| is_same_origin(payload.url(), origin)) {
                        let _ = window.eval(SCREENSHOT_RAF);
                    }
                });
            let window = window_builder.build()?;
            window.set_icon(app_icon())?;
            Ok(())
        });
    let app = builder.build(tauri::generate_context!()).expect("failed to build Caesar app");
    app.run(move |handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            if let Some(state) = handle.try_state::<SidecarState>() {
                if let Ok(mut sidecar) = state.0.lock() { sidecar.take(); }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_only_loopback_shell_addresses() {
        let parsed = parse_sidecar_address("Shell screen: http://127.0.0.1:41235/\n").unwrap();
        assert_eq!(parsed.socket, "127.0.0.1:41235".parse().unwrap());
        assert_eq!(parsed.url.as_str(), "http://127.0.0.1:41235/");
        assert!(parse_sidecar_address("Shell screen: http://0.0.0.0:41235/").is_none());
        assert!(parse_sidecar_address("not an address").is_none());
    }

    #[test]
    fn readiness_waits_for_an_http_response() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0u8; 512];
            let _ = stream.read(&mut request);
            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
        });
        wait_until_ready(address, Duration::from_secs(2)).unwrap();
        server.join().unwrap();
    }
}
