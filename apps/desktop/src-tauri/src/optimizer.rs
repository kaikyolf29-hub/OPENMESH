//! "Optimize this PC": closes the other apps the user picked, so a local model gets their memory.
//!
//! Never touched: anything inside the Windows folder, other sessions, apps this user may not end,
//! OpenMesh itself, and whatever is connected to OpenMesh at that moment. An app that still shows a
//! window after being asked to close (a "save changes?" question, for example) stays open.

use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    thread::sleep,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use crate::storage::OptimizerSettings;

/// How long an app may take to close its windows and leave.
const PATIENCE: Duration = Duration::from_secs(8);
/// Background apps smaller than this only make the list longer.
const LISTED_BYTES: u64 = 20 << 20;

/// What Windows starts or keeps running by itself outside its own folder.
const WINDOWS_EXTRAS: [&str; 13] = [
    "copilot.exe",
    "crossdeviceservice.exe",
    "gamebar.exe",
    "gamebarftserver.exe",
    "m365copilot.exe",
    "ms-teams.exe",
    "msedge.exe",
    "phoneexperiencehost.exe",
    "webexperiencehostapp.exe",
    "widgetboard.exe",
    "widgets.exe",
    "widgetservice.exe",
    "xboxpcappft.exe",
];
/// Kept unless the user says otherwise: they run jobs or hold remote access without asking first.
const KEPT: [&str; 6] = [
    "anydesk.exe",
    "claude.exe",
    "parsecd.exe",
    "rustdesk.exe",
    "teamviewer.exe",
    "windowsterminal.exe",
];
/// Windows programs that only host what runs inside them, so they link a child to its real parent.
const SHELLS: [&str; 3] = ["cmd.exe", "conhost.exe", "powershell.exe"];

pub struct Process {
    pid: u32,
    parent: u32,
    started: u64,
    path: String,
    memory: u64,
    /// The title of its window, when a person can see one.
    title: Option<String>,
    closable: bool,
}

struct App {
    id: String,
    path: String,
    pids: Vec<u32>,
    memory: u64,
    title: Option<String>,
    /// Connected to OpenMesh now, or started what is.
    connected: bool,
    /// The same for apps seen connected before.
    client: bool,
}

/// The path without case and version numbers, so an updated app is still the same app.
fn app_id(path: &str) -> String {
    let mut id = String::new();
    for letter in path.to_lowercase().chars() {
        let digit = letter.is_ascii_digit() || (letter == '.' && id.ends_with('#'));
        if !digit {
            id.push(letter);
        } else if !id.ends_with('#') {
            id.push('#');
        }
    }
    id
}

fn file_name(path: &str) -> String {
    path.rsplit('\\').next().unwrap_or(path).to_lowercase()
}

/// The process that started this one, when both can belong to the same app.
fn launcher<'a>(all: &HashMap<u32, &'a Process>, process: &Process) -> Option<&'a Process> {
    all.get(&process.parent)
        .copied()
        // A process id is reused after its owner leaves: a parent is never younger than its child.
        .filter(|parent| parent.pid != process.pid && parent.started <= process.started)
        .filter(|parent| parent.closable || SHELLS.contains(&file_name(&parent.path).as_str()))
}

/// Helpers without a window of their own belong to the app that started them.
fn root<'a>(all: &HashMap<u32, &'a Process>, process: &'a Process) -> &'a Process {
    let mut root = process;
    while let Some(parent) = launcher(all, root) {
        if root.title.is_some() && app_id(&root.path) != app_id(&parent.path) {
            break;
        }
        root = parent;
    }
    root
}

/// The app of each process in `pids` and of everything that started it.
fn lineage(all: &HashMap<u32, &Process>, pids: &BTreeSet<u32>) -> BTreeSet<String> {
    let mut ids = BTreeSet::new();
    for pid in pids {
        let mut next = all.get(pid).copied();
        while let Some(process) = next {
            ids.insert(app_id(&root(all, process).path));
            next = launcher(all, process);
        }
    }
    ids
}

/// The apps that can be closed, without OpenMesh and whatever started it. `known` are the ids of
/// apps seen using OpenMesh before.
fn group(
    processes: &[Process],
    own: u32,
    connected: &BTreeSet<u32>,
    known: &BTreeSet<String>,
) -> Vec<App> {
    let all: HashMap<u32, &Process> = processes.iter().map(|p| (p.pid, p)).collect();
    let ours = lineage(&all, &BTreeSet::from([own]));
    let connected = lineage(&all, connected);
    let known = processes
        .iter()
        .filter(|process| known.contains(&app_id(&root(&all, process).path)))
        .map(|process| process.pid)
        .collect();
    let clients = lineage(&all, &known);
    let mut apps = BTreeMap::<String, App>::new();
    for process in processes.iter().filter(|process| process.closable) {
        let root = root(&all, process);
        let id = app_id(&root.path);
        if !root.closable || ours.contains(&id) {
            continue;
        }
        let app = apps.entry(id.clone()).or_insert_with(|| App {
            connected: connected.contains(&id),
            client: connected.contains(&id) || clients.contains(&id),
            id,
            path: root.path.clone(),
            pids: Vec::new(),
            memory: 0,
            title: None,
        });
        app.pids.push(process.pid);
        app.memory += process.memory;
        app.title = app.title.take().or_else(|| process.title.clone());
    }
    apps.into_values().collect()
}

/// `client_known` is false until OpenMesh has seen who uses it. Any open app could be the main one
/// then, so none is suggested.
fn row(app: &App, settings: &OptimizerSettings, client_known: bool) -> Option<Value> {
    let file = file_name(&app.path);
    let kind = if app.title.is_some() {
        "open"
    } else if WINDOWS_EXTRAS.contains(&file.as_str()) {
        "windows"
    } else if app.memory >= LISTED_BYTES {
        "background"
    } else {
        return None;
    };
    let suggested = match kind {
        "open" => client_known,
        "windows" => true,
        _ => false,
    } && !app.client
        && !KEPT.contains(&file.as_str());
    let close = settings.choices.get(&app.id).copied().unwrap_or(suggested);
    Some(json!({
        "id": app.id, "name": sys::name(&app.path), "kind": kind, "memoryMb": app.memory >> 20,
        "title": app.title, "client": app.client, "connected": app.connected, "close": close && !app.connected,
    }))
}

fn apps(ports: &[u16], known: &BTreeSet<String>) -> Vec<App> {
    group(
        &sys::processes(),
        std::process::id(),
        &connected(ports),
        known,
    )
}

/// Processes with an open connection to one of OpenMesh's own ports.
pub fn connected(ports: &[u16]) -> BTreeSet<u32> {
    sys::connected(ports)
}

/// The apps behind those connections, to recognize them when they are idle.
pub fn clients(connected: &BTreeSet<u32>) -> BTreeSet<String> {
    let processes = sys::processes();
    let all: HashMap<u32, &Process> = processes.iter().map(|p| (p.pid, p)).collect();
    group(&processes, std::process::id(), connected, &BTreeSet::new())
        .into_iter()
        .filter(|app| {
            connected.iter().any(|pid| {
                all.get(pid)
                    .is_some_and(|process| app_id(&root(&all, process).path) == app.id)
            })
        })
        .map(|app| app.id)
        .collect()
}

pub fn list(ports: &[u16], settings: &OptimizerSettings) -> Vec<Value> {
    let mut apps = apps(ports, &settings.clients);
    apps.sort_by_key(|app| std::cmp::Reverse(app.memory));
    let client_known = !settings.clients.is_empty() || apps.iter().any(|app| app.connected);
    apps.iter()
        .filter_map(|app| row(app, settings, client_known))
        .collect()
}

/// Closes the apps the user picked, and only those. Returns what happened for the dashboard.
pub fn free(ports: &[u16], settings: &OptimizerSettings) -> Value {
    let picked = || -> Vec<App> {
        apps(ports, &settings.clients)
            .into_iter()
            .filter(|app| !app.connected && settings.choices.get(&app.id) == Some(&true))
            .collect()
    };
    let before = picked();
    for app in &before {
        sys::ask_to_close(&app.pids);
    }
    let asked: BTreeSet<&str> = before
        .iter()
        .filter(|app| app.title.is_some())
        .map(|app| app.id.as_str())
        .collect();
    let deadline = Instant::now() + PATIENCE;
    let left = loop {
        sleep(Duration::from_millis(500));
        let left = picked();
        let leaving = left.iter().any(|app| asked.contains(app.id.as_str()));
        if !leaving || Instant::now() >= deadline {
            break left;
        }
    };
    // What is left without a window went to the tray or never had one.
    for app in left.iter().filter(|app| app.title.is_none()) {
        app.pids.iter().copied().for_each(sys::terminate);
    }
    sleep(Duration::from_millis(500));
    let open: BTreeSet<String> = picked().into_iter().map(|app| app.id).collect();
    let (waiting, closed): (Vec<_>, Vec<_>) = before.iter().partition(|app| open.contains(&app.id));
    let names =
        |apps: &[&App]| -> Vec<String> { apps.iter().map(|a| sys::name(&a.path)).collect() };
    let at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    json!({
        "at": at.as_millis() as u64,
        "freedMb": closed.iter().map(|app| app.memory).sum::<u64>() >> 20,
        "closed": names(&closed), "waiting": names(&waiting),
    })
}

#[cfg(not(windows))]
mod sys {
    use super::{BTreeSet, Process};

    pub fn processes() -> Vec<Process> {
        Vec::new()
    }
    pub fn connected(_: &[u16]) -> BTreeSet<u32> {
        BTreeSet::new()
    }
    pub fn ask_to_close(_: &[u32]) {}
    pub fn terminate(_: u32) {}
    pub fn name(path: &str) -> String {
        path.to_owned()
    }
}

#[cfg(windows)]
mod sys {
    use super::{BTreeSet, HashMap, Process, file_name};
    use std::{
        mem::{size_of, zeroed},
        os::windows::ffi::OsStrExt,
        path::Path,
        ptr::{null, null_mut},
    };
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    use windows_sys::{
        Win32::{
            Foundation::{CloseHandle, HANDLE, HWND, LPARAM},
            NetworkManagement::IpHelper::{
                GetExtendedTcpTable, MIB_TCP_STATE_ESTAB, MIB_TCPROW_OWNER_PID,
                TCP_TABLE_OWNER_PID_CONNECTIONS,
            },
            Networking::WinSock::AF_INET,
            Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW},
            System::{
                ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX2},
                SystemInformation::GetSystemWindowsDirectoryW,
                Threading::{
                    OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
                    TerminateProcess,
                },
            },
            UI::WindowsAndMessaging::{
                EnumWindows, GW_OWNER, GWL_EXSTYLE, GetClassNameW, GetWindow, GetWindowLongW,
                GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible, PostMessageW, WM_CLOSE,
                WS_EX_TOOLWINDOW,
            },
        },
        core::BOOL,
    };

    struct Handle(HANDLE);

    impl Handle {
        fn open(pid: u32, access: u32) -> Option<Self> {
            // SAFETY: takes no pointers; a null handle means the access was refused.
            let handle = unsafe { OpenProcess(access, 0, pid) };
            (!handle.is_null()).then_some(Self(handle))
        }

        /// The memory only this process uses, as Task Manager shows it. Windows before 22H2 leaves it 0.
        fn private_memory(&self) -> Option<u64> {
            // SAFETY: the counters are plain integers and `cb` is their real size.
            unsafe {
                let mut counters: PROCESS_MEMORY_COUNTERS_EX2 = zeroed();
                counters.cb = size_of::<PROCESS_MEMORY_COUNTERS_EX2>() as u32;
                let filled = GetProcessMemoryInfo(self.0, (&raw mut counters).cast(), counters.cb);
                (filled != 0 && counters.PrivateWorkingSetSize > 0)
                    .then_some(counters.PrivateWorkingSetSize as u64)
            }
        }
    }

    impl Drop for Handle {
        fn drop(&mut self) {
            // SAFETY: the handle is owned here and closed once.
            unsafe { CloseHandle(self.0) };
        }
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }

    struct Window {
        handle: HWND,
        pid: u32,
        title: String,
        /// A dialog belongs to another window and is answered by the user.
        dialog: bool,
    }

    /// The windows a person can see, on any virtual desktop.
    fn windows() -> Vec<Window> {
        unsafe extern "system" fn visit(handle: HWND, list: LPARAM) -> BOOL {
            // SAFETY: `list` is the vector below, alive and unshared while EnumWindows runs.
            unsafe {
                if IsWindowVisible(handle) == 0 {
                    return 1;
                }
                let mut class = [0u16; 64];
                let length = GetClassNameW(handle, class.as_mut_ptr(), class.len() as i32);
                let class = String::from_utf16_lossy(&class[..length.max(0) as usize]);
                let tool = GetWindowLongW(handle, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW != 0;
                // Store apps keep an invisible CoreWindow while suspended.
                let mut title = [0u16; 256];
                let length = GetWindowTextW(handle, title.as_mut_ptr(), title.len() as i32);
                if class != "#32770"
                    && (tool || class == "Windows.UI.Core.CoreWindow" || length == 0)
                {
                    return 1;
                }
                let mut pid = 0;
                GetWindowThreadProcessId(handle, &mut pid);
                (*(list as *mut Vec<Window>)).push(Window {
                    handle,
                    pid,
                    title: String::from_utf16_lossy(&title[..length.max(0) as usize]),
                    dialog: !GetWindow(handle, GW_OWNER).is_null(),
                });
            }
            1
        }
        let mut list = Vec::<Window>::new();
        // SAFETY: EnumWindows calls `visit` before it returns.
        unsafe { EnumWindows(Some(visit), &raw mut list as LPARAM) };
        list
    }

    fn windows_folder() -> String {
        let mut path = [0u16; 260];
        // SAFETY: the buffer and its length match.
        let length = unsafe { GetSystemWindowsDirectoryW(path.as_mut_ptr(), path.len() as u32) };
        let path = String::from_utf16_lossy(&path[..length as usize]).to_lowercase();
        format!("{}\\", path.trim_end_matches('\\'))
    }

    pub fn processes() -> Vec<Process> {
        let mut system = System::new();
        system.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing()
                .with_memory()
                .with_exe(UpdateKind::Always),
        );
        let session = system
            .process(sysinfo::Pid::from_u32(std::process::id()))
            .and_then(sysinfo::Process::session_id);
        let folder = windows_folder();
        let mut titles = HashMap::<u32, String>::new();
        for window in windows() {
            titles.entry(window.pid).or_insert(window.title);
        }
        system
            .processes()
            .iter()
            .filter_map(|(pid, process)| {
                let pid = pid.as_u32();
                let path = process.exe()?.to_str()?.to_owned();
                let closable = session.is_some()
                    && process.session_id() == session
                    && !path.to_lowercase().starts_with(&folder)
                    && Handle::open(pid, PROCESS_TERMINATE).is_some();
                Some(Process {
                    pid,
                    parent: process.parent().map_or(0, sysinfo::Pid::as_u32),
                    started: process.start_time(),
                    memory: Handle::open(pid, PROCESS_QUERY_LIMITED_INFORMATION)
                        .and_then(|handle| handle.private_memory())
                        .unwrap_or(process.memory()),
                    // The web view of an app draws inside the app's window.
                    title: titles
                        .get(&pid)
                        .filter(|_| file_name(&path) != "msedgewebview2.exe")
                        .cloned(),
                    path,
                    closable,
                })
            })
            .collect()
    }

    pub fn connected(ports: &[u16]) -> BTreeSet<u32> {
        let mut size = 0u32;
        let mut table = Vec::<u32>::new();
        // The table can grow between the two calls, so ask again with the new size.
        for _ in 0..4 {
            let buffer = if table.is_empty() {
                null_mut()
            } else {
                table.as_mut_ptr().cast()
            };
            // SAFETY: `size` is the size of `buffer` in bytes, and 0 when it is null.
            let status = unsafe {
                GetExtendedTcpTable(
                    buffer,
                    &mut size,
                    0,
                    u32::from(AF_INET),
                    TCP_TABLE_OWNER_PID_CONNECTIONS,
                    0,
                )
            };
            if status == 0 && !table.is_empty() {
                let columns = size_of::<MIB_TCPROW_OWNER_PID>() / size_of::<u32>();
                // Rows of 32-bit columns after the count: state, local address and port, remote
                // address and port, process.
                return table[1..]
                    .chunks_exact(columns)
                    .take(table[0] as usize)
                    .filter(|row| {
                        row[0] == MIB_TCP_STATE_ESTAB as u32
                            && ports.contains(&u16::from_be(row[4] as u16))
                    })
                    .map(|row| row[5])
                    .collect();
            }
            table = vec![0; size as usize / size_of::<u32>() + 64];
            size = (table.len() * size_of::<u32>()) as u32;
        }
        BTreeSet::new()
    }

    pub fn ask_to_close(pids: &[u32]) {
        for window in windows() {
            if !window.dialog && pids.contains(&window.pid) {
                // SAFETY: posting to a window that is already gone only fails.
                unsafe { PostMessageW(window.handle, WM_CLOSE, 0, 0) };
            }
        }
    }

    pub fn terminate(pid: u32) {
        if let Some(handle) = Handle::open(pid, PROCESS_TERMINATE) {
            // SAFETY: the handle was opened with the right to terminate.
            unsafe { TerminateProcess(handle.0, 0) };
        }
    }

    /// The description Task Manager shows, or the file name without its extension.
    pub fn name(path: &str) -> String {
        description(path)
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| {
                Path::new(path)
                    .file_stem()
                    .map_or_else(|| path.to_owned(), |stem| stem.to_string_lossy().into())
            })
    }

    fn description(path: &str) -> Option<String> {
        let path: Vec<u16> = Path::new(path)
            .as_os_str()
            .encode_wide()
            .chain([0])
            .collect();
        // SAFETY: every pointer VerQueryValueW returns points into `data`, which outlives them, and
        // `length` is checked before reading.
        unsafe {
            let size = GetFileVersionInfoSizeW(path.as_ptr(), null_mut());
            if size == 0 {
                return None;
            }
            let mut data = vec![0u8; size as usize];
            if GetFileVersionInfoW(path.as_ptr(), 0, size, data.as_mut_ptr().cast()) == 0 {
                return None;
            }
            let query = |key: &str| {
                let mut value = null_mut();
                let mut length = 0;
                let found = VerQueryValueW(
                    data.as_ptr().cast(),
                    wide(key).as_ptr(),
                    &mut value,
                    &mut length,
                );
                (found != 0 && !value.is_null() && length > 0)
                    .then_some((value.cast_const().cast::<u16>(), length as usize))
            };
            let (language, bytes) = query("\\VarFileInfo\\Translation")?;
            if language == null() || bytes < 4 {
                return None;
            }
            let (text, length) = query(&format!(
                "\\StringFileInfo\\{:04x}{:04x}\\FileDescription",
                language.read_unaligned(),
                language.add(1).read_unaligned()
            ))?;
            let text: Vec<u16> = (0..length)
                .map(|index| text.add(index).read_unaligned())
                .take_while(|unit| *unit != 0)
                .collect();
            Some(String::from_utf16_lossy(&text).trim().to_owned())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn process(pid: u32, parent: u32, path: &str, window: bool) -> Process {
        Process {
            pid,
            parent,
            started: u64::from(pid),
            path: path.to_owned(),
            memory: 100 << 20,
            title: window.then(|| path.to_owned()),
            closable: !path.starts_with("C:\\Windows\\"),
        }
    }

    fn desktop() -> Vec<Process> {
        vec![
            process(1, 0, "C:\\Windows\\explorer.exe", true),
            process(10, 1, "C:\\OpenMesh\\openmesh-desktop.exe", true),
            process(11, 10, "C:\\OpenMesh\\openmesh-core.exe", false),
            process(20, 1, "C:\\Valkode\\Valkode.exe", true),
            process(21, 20, "C:\\Valkode\\bin\\node.exe", false),
            process(30, 20, "C:\\Chrome\\chrome.exe", true),
            process(31, 30, "C:\\Chrome\\chrome.exe", false),
            process(40, 1, "C:\\Terminal\\WindowsTerminal.exe", true),
            process(41, 40, "C:\\Windows\\System32\\cmd.exe", false),
            process(42, 41, "C:\\Tools\\agent.exe", false),
            process(
                50,
                2,
                "C:\\Program Files\\WindowsApps\\Web_1.2\\Widgets.exe",
                false,
            ),
            process(60, 2, "C:\\AMD\\overlay.exe", false),
        ]
    }

    fn ids(apps: &[App]) -> Vec<&str> {
        apps.iter().map(|app| app.id.as_str()).collect()
    }

    #[test]
    fn an_update_keeps_the_same_app() {
        assert_eq!(
            app_id("C:\\Discord\\app-1.0.9173\\Discord.exe"),
            app_id("c:\\discord\\app-1.0.10000\\discord.exe")
        );
        assert_ne!(app_id("C:\\A\\node.exe"), app_id("C:\\B\\node.exe"));
    }

    #[test]
    fn helpers_belong_to_their_app_and_openmesh_and_windows_are_left_out() {
        let apps = group(&desktop(), 10, &BTreeSet::new(), &BTreeSet::new());
        assert_eq!(
            ids(&apps),
            [
                "c:\\amd\\overlay.exe",
                "c:\\chrome\\chrome.exe",
                "c:\\program files\\windowsapps\\web_#\\widgets.exe",
                "c:\\terminal\\windowsterminal.exe",
                "c:\\valkode\\valkode.exe",
            ]
        );
        // An app opened from another one keeps its own row.
        assert_eq!(apps[1].pids, [30, 31]);
        assert_eq!(apps[4].pids, [20, 21]);
        assert_eq!(apps[4].memory, 200 << 20);
        // A tool running in a terminal goes with the terminal.
        assert_eq!(apps[3].pids, [40, 42]);
    }

    #[test]
    fn a_connected_helper_protects_its_app_and_what_started_it() {
        let connected = |pid| {
            let apps = group(&desktop(), 10, &BTreeSet::from([pid]), &BTreeSet::new());
            let ids: Vec<_> = apps
                .into_iter()
                .filter(|a| a.connected)
                .map(|a| a.id)
                .collect();
            ids
        };
        assert_eq!(connected(21), ["c:\\valkode\\valkode.exe"]);
        assert_eq!(connected(42), ["c:\\terminal\\windowsterminal.exe"]);
        assert_eq!(
            connected(31),
            ["c:\\chrome\\chrome.exe", "c:\\valkode\\valkode.exe"]
        );
    }

    #[test]
    fn a_reused_process_id_is_not_a_parent() {
        let mut processes = desktop();
        processes.push(Process {
            started: 5,
            ..process(70, 20, "C:\\Old\\old.exe", false)
        });
        let apps = group(&processes, 10, &BTreeSet::new(), &BTreeSet::new());
        assert!(ids(&apps).contains(&"c:\\old\\old.exe"));
    }

    #[test]
    fn a_known_client_run_from_an_editor_keeps_the_editor_too() {
        let mut processes = desktop();
        processes.extend([
            process(80, 1, "C:\\Code\\Code.exe", true),
            process(81, 80, "C:\\Node\\node.exe", false),
            process(82, 81, "D:\\Valkode\\electron@44.7.0\\electron.exe", true),
        ]);
        let known = BTreeSet::from([String::from("d:\\valkode\\electron@#\\electron.exe")]);
        let kept: Vec<_> = group(&processes, 10, &BTreeSet::new(), &known)
            .into_iter()
            .filter(|app| app.client)
            .map(|app| app.id)
            .collect();
        assert_eq!(
            kept,
            [
                "c:\\code\\code.exe",
                "d:\\valkode\\electron@#\\electron.exe"
            ]
        );
    }

    #[test]
    fn suggests_open_apps_and_windows_extras_until_the_user_chooses() {
        let mut settings = OptimizerSettings::default();
        let close = |settings: &OptimizerSettings, connected: &[u32]| -> Vec<String> {
            group(
                &desktop(),
                10,
                &connected.iter().copied().collect(),
                &settings.clients,
            )
            .iter()
            .filter_map(|app| row(app, settings, !settings.clients.is_empty()))
            .filter(|row| row["close"] == true)
            .map(|row| file_name(row["id"].as_str().unwrap()))
            .collect()
        };
        // Nobody used OpenMesh yet: an open app could be the main one.
        assert_eq!(close(&settings, &[]), ["widgets.exe"]);
        // Known to use OpenMesh: kept even while it is not connected.
        settings
            .clients
            .insert(String::from("c:\\valkode\\valkode.exe"));
        assert_eq!(close(&settings, &[]), ["chrome.exe", "widgets.exe"]);
        settings
            .choices
            .insert(String::from("c:\\chrome\\chrome.exe"), false);
        settings
            .choices
            .insert(String::from("c:\\amd\\overlay.exe"), true);
        settings
            .choices
            .insert(String::from("c:\\valkode\\valkode.exe"), true);
        assert_eq!(
            close(&settings, &[]),
            ["overlay.exe", "widgets.exe", "valkode.exe"]
        );
        // Connected right now: never closed, whatever was chosen.
        assert_eq!(close(&settings, &[21]), ["overlay.exe", "widgets.exe"]);
    }
}

/// Real windows and processes: copies of this test program play the other apps.
#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;
    use std::{
        net::{TcpListener, TcpStream},
        path::{Path, PathBuf},
        process::{Command, Stdio},
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, MSG, PostQuitMessage,
        RegisterClassW, SW_HIDE, ShowWindow, WM_CLOSE, WM_DESTROY, WNDCLASSW, WS_OVERLAPPEDWINDOW,
        WS_VISIBLE,
    };

    const ROLE: &str = "OPENMESH_TEST_APP";
    const PORT: &str = "OPENMESH_TEST_PORT";

    unsafe extern "system" fn answer(
        window: *mut core::ffi::c_void,
        message: u32,
        w: usize,
        l: isize,
    ) -> isize {
        let role = std::env::var(ROLE).unwrap_or_default();
        // SAFETY: plain calls on the window that received the message.
        unsafe {
            match (message, role.as_str()) {
                // Asks to save and waits for the person.
                (WM_CLOSE, "asks") => 0,
                (WM_CLOSE, "tray") => {
                    ShowWindow(window, SW_HIDE);
                    0
                }
                (WM_DESTROY, _) => {
                    PostQuitMessage(0);
                    0
                }
                _ => DefWindowProcW(window, message, w, l),
            }
        }
    }

    /// Not a check by itself: the copies started below run this to become an app.
    #[test]
    fn other_app() {
        let Ok(role) = std::env::var(ROLE) else {
            return;
        };
        // Nothing stays behind when the check below fails.
        std::thread::spawn(|| {
            sleep(Duration::from_secs(60));
            std::process::exit(0);
        });
        let _connection = std::env::var(PORT)
            .ok()
            .filter(|_| role == "client")
            .map(|port| TcpStream::connect(format!("127.0.0.1:{port}")).unwrap());
        if role == "background" {
            sleep(Duration::from_secs(90));
        }
        let class: Vec<u16> = "OpenMeshTestApp\0".encode_utf16().collect();
        // SAFETY: the class name outlives the window and the loop ends with it.
        unsafe {
            let mut definition: WNDCLASSW = std::mem::zeroed();
            definition.lpfnWndProc = Some(answer);
            definition.lpszClassName = class.as_ptr();
            RegisterClassW(&definition);
            CreateWindowExW(
                0,
                class.as_ptr(),
                class.as_ptr(),
                WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                0,
                0,
                200,
                100,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            );
            let mut message: MSG = std::mem::zeroed();
            while GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) > 0 {
                DispatchMessageW(&message);
            }
        }
    }

    fn start(folder: &Path, role: &str, port: u16) -> PathBuf {
        let app = folder.join(format!("{role}.exe"));
        std::fs::copy(std::env::current_exe().unwrap(), &app).unwrap();
        // `start` lets go of the app, so it is not a helper of this test.
        let status = Command::new("cmd")
            .args(["/C", "start", "", "/B"])
            .arg(&app)
            .args(["other_app", "--test-threads=1"])
            .env(ROLE, role)
            .env(PORT, port.to_string())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert!(status.success());
        app
    }

    #[test]
    fn closes_what_was_picked_and_spares_the_app_that_uses_openmesh() {
        let folder = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let ports = [listener.local_addr().unwrap().port()];
        let roles = ["closes", "asks", "tray", "background", "client", "kept"];
        let id = |role: &str| {
            let path = folder.path().join(format!("{role}.exe"));
            app_id(path.to_str().unwrap())
        };
        for role in roles {
            start(folder.path(), role, ports[0]);
        }
        let running = || -> BTreeSet<&str> {
            let open: BTreeSet<_> = apps(&ports, &BTreeSet::new())
                .into_iter()
                .map(|app| app.id)
                .collect();
            roles
                .into_iter()
                .filter(|role| open.contains(&id(role)))
                .collect()
        };
        let ready = || {
            let apps = apps(&ports, &BTreeSet::new());
            roles.iter().all(|role| {
                apps.iter().any(|app| {
                    app.id == id(role)
                        && app.title.is_some() == (*role != "background")
                        && app.connected == (*role == "client")
                })
            })
        };
        let deadline = Instant::now() + Duration::from_secs(20);
        while !ready() {
            let found: Vec<_> = apps(&ports, &BTreeSet::new())
                .into_iter()
                .map(|app| (app.id, app.title, app.connected))
                .collect();
            assert!(Instant::now() < deadline, "not ready: {found:?}");
            sleep(Duration::from_millis(200));
        }
        assert_eq!(clients(&connected(&ports)), BTreeSet::from([id("client")]));

        let settings = OptimizerSettings {
            enabled: true,
            choices: roles
                .iter()
                .map(|role| (id(role), *role != "kept"))
                .collect(),
            clients: BTreeSet::new(),
        };
        let report = free(&ports, &settings);
        let left = running();
        for app in apps(&ports, &BTreeSet::new())
            .iter()
            .filter(|app| roles.iter().any(|role| app.id == id(role)))
        {
            app.pids.iter().copied().for_each(sys::terminate);
        }
        assert_eq!(left, BTreeSet::from(["asks", "client", "kept"]));
        // The copies carry this program's own description, so they all have the same name.
        let count = |key: &str| report[key].as_array().map(Vec::len);
        assert_eq!((count("waiting"), count("closed")), (Some(1), Some(3)));
        assert!(report["freedMb"].as_u64().unwrap() > 0);
    }
}
