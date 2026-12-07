mod backend;
mod smoke;

use backend::{Backend, Ports};
use std::{
    env,
    error::Error,
    io,
    path::{Path, PathBuf},
    sync::Mutex,
    thread,
    time::Duration,
};
use tauri::{
    webview::NewWindowResponse, AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

// Field order matters: stop the child before deleting its temporary home.
struct Runtime {
    backend: Backend,
    _home: Option<tempfile::TempDir>,
}
type Children = Mutex<Option<Runtime>>;

fn launch(app: &AppHandle, smoke_mode: bool) -> Result<(WebviewWindow, Ports), Box<dyn Error>> {
    let payload = app.path().resource_dir()?.join("payload");
    let temp_home = if smoke_mode {
        Some(
            tempfile::Builder::new()
                .prefix("neo-mac-smoke-")
                .tempdir()?,
        )
    } else {
        None
    };
    let home = match &temp_home {
        Some(temp) => temp.path().to_path_buf(),
        None => app.path().app_data_dir()?.join("preview-home"),
    };
    let (backend, ports) = backend::launch(&payload, &home)?;
    let url = Url::parse(&ports.endpoint())?;
    let origin = url.origin();
    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
        .title("Neo Mac Preview")
        .inner_size(1180., 760.)
        .incognito(smoke_mode)
        .on_navigation(move |target| target.origin() == origin)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()?;
    *app.state::<Children>().lock().unwrap() = Some(Runtime {
        backend,
        _home: temp_home,
    });
    Ok((window, ports))
}

fn check_child(app: &AppHandle) -> io::Result<()> {
    app.state::<Children>()
        .lock()
        .unwrap()
        .as_mut()
        .ok_or_else(|| io::Error::other("backend no longer running"))?
        .backend
        .ensure_running()
}

fn write_result(
    path: &Path,
    ports: Option<Ports>,
    outcome: Result<serde_json::Value, String>,
) -> i32 {
    let ok = outcome.is_ok();
    if let Err(error) = &outcome {
        eprintln!("{error}");
    }
    if let Err(error) = smoke::report(path, ports, outcome) {
        eprintln!("writing {}: {error}", path.display());
        return 1;
    }
    if ok {
        0
    } else {
        1
    }
}

fn main() {
    let result = env::var_os("NEO_MAC_SMOKE_RESULT").map(PathBuf::from);
    let app = tauri::Builder::default()
        .manage(Children::default())
        .setup(move |app| {
            let app = app.handle().clone();
            match launch(&app, result.is_some()) {
                Ok((window, ports)) => {
                    thread::spawn(move || {
                        if let Some(path) = result {
                            let outcome = smoke::probe(&window, ports).and_then(|dom| {
                                check_child(&app).map(|()| dom).map_err(|e| e.to_string())
                            });
                            app.exit(write_result(&path, Some(ports), outcome));
                        } else {
                            // Don't leave a stale window connected after an unexpected child exit.
                            loop {
                                thread::sleep(Duration::from_millis(300));
                                if let Err(error) = check_child(&app) {
                                    eprintln!("{error}");
                                    app.exit(1);
                                    break;
                                }
                            }
                        }
                    });
                }
                Err(error) => {
                    eprintln!("starting Neo Mac Preview: {error}");
                    if let Some(path) = result {
                        write_result(&path, None, Err(error.to_string()));
                    }
                    app.exit(1);
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("build Neo Mac Preview");
    app.run(|app, event| match event {
        RunEvent::WindowEvent {
            event: tauri::WindowEvent::Destroyed,
            label,
            ..
        } if label == "main" => app.exit(0),
        RunEvent::Exit => {
            app.state::<Children>().lock().unwrap().take();
        }
        _ => {}
    });
}
