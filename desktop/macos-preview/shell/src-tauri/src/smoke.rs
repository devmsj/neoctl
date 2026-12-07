use crate::backend::Ports;
use serde_json::{json, Value};
use std::{
    fs::OpenOptions,
    io::{self, Write},
    path::Path,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use tauri::WebviewWindow;

// Observe the published UI, don't modify its DOM or expose an IPC command.
const DOM_PROBE: &str = r#"(() => {
  const root = document.getElementById('app');
  const marker = '.shell > main.workspace';
  const script = [...document.querySelectorAll('script[type="module"][src]')]
    .map(el => new URL(el.src)).find(url => url.origin === location.origin && url.pathname.startsWith('/assets/'));
  return {origin: location.origin, vueRoot: !!root && root.hasAttribute('data-v-app'),
    workspace: !!root?.querySelector(marker), sidebar: !!root?.querySelector('.shell > aside.sidebar'),
    module: script?.pathname || null, readyState: document.readyState, marker};
})()"#;

pub fn probe(window: &WebviewWindow, ports: Ports) -> Result<Value, String> {
    let timeout = Instant::now() + Duration::from_secs(45);
    let mut last = "no WebKit callback".to_owned();
    while Instant::now() < timeout {
        let (tx, rx) = mpsc::channel();
        window
            .eval_with_callback(DOM_PROBE, move |value| {
                let _ = tx.send(value);
            })
            .map_err(|e| format!("WKWebView evaluateJavaScript: {e}"))?;
        if let Ok(raw) = rx.recv_timeout(Duration::from_secs(1)) {
            if let Ok(dom) = serde_json::from_str::<Value>(&raw) {
                if dom["origin"] == ports.endpoint()
                    && dom["vueRoot"] == true
                    && dom["workspace"] == true
                    && dom["sidebar"] == true
                    && dom["module"].is_string()
                {
                    return Ok(dom);
                }
            }
            last = raw;
        }
        thread::sleep(Duration::from_millis(200));
    }
    Err(format!(
        "WKWebView did not mount the official Vue workspace; last DOM probe: {last}"
    ))
}

pub fn report(path: &Path, ports: Option<Ports>, outcome: Result<Value, String>) -> io::Result<()> {
    let mounted = outcome.is_ok();
    let mut result = json!({"ok":mounted, "mounted":mounted});
    if let Some(p) = ports {
        result["endpoint"] = json!(p.endpoint());
        result["webPort"] = json!(p.web);
        result["runtimePort"] = json!(p.runtime);
    }
    match outcome {
        Ok(dom) => {
            result["marker"] = dom["marker"].clone();
            result["dom"] = dom;
        }
        Err(error) => result["error"] = json!(error),
    }
    if !path.is_absolute() {
        return Err(io::Error::other(
            "NEO_MAC_SMOKE_RESULT must be a new absolute path",
        ));
    }
    // Never overwrite a user's file or follow an existing symlink.
    let mut f = OpenOptions::new().write(true).create_new(true).open(path)?;
    writeln!(f, "{}", serde_json::to_string_pretty(&result)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn smoke_report_records_endpoints_and_never_overwrites_existing_files() {
        let tmp = tempfile::tempdir().unwrap();
        let output = tmp.path().join("result.json");
        let p = Ports {
            web: 51001,
            runtime: 51002,
        };
        let dom = json!({"marker": ".shell > main.workspace", "vueRoot": true});
        report(&output, Some(p), Ok(dom.clone())).unwrap();
        let bytes = std::fs::read(&output).unwrap();
        let saved: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(saved["mounted"], true);
        assert_eq!(saved["endpoint"], p.endpoint());
        assert_eq!(saved["webPort"], p.web);
        assert_eq!(saved["runtimePort"], p.runtime);
        assert_eq!(saved["dom"], dom);
        assert!(report(&output, None, Err("failed".into())).is_err());
        assert_eq!(bytes, std::fs::read(output).unwrap());
    }
}
