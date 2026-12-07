use std::{
    env, fs,
    io::{self, BufRead, BufReader},
    net::TcpListener,
    path::Path,
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ports {
    pub web: u16,
    pub runtime: u16,
}
impl Ports {
    pub fn endpoint(self) -> String {
        format!("http://127.0.0.1:{}", self.web)
    }
}

// This is emitted by the *child* in server.listen's success callback, after its
// embedded runtime has bound. Never load a port simply because HTTP answers there.
fn bound_ports(line: &str) -> Option<Ports> {
    fn port(s: &str) -> Option<u16> {
        s.parse::<u16>().ok().filter(|&p| p != 0)
    }
    let (web, rest) = line
        .strip_prefix("neo web listening on http://127.0.0.1:")?
        .split_once(", dist=")?;
    let (_, runtime) = rest.rsplit_once(", runtime=http://127.0.0.1:")?;
    let ports = Ports {
        web: port(web)?,
        runtime: port(runtime.strip_suffix('/').unwrap_or(runtime))?,
    };
    (ports.web != ports.runtime).then_some(ports)
}

pub struct Backend(Child);
impl Backend {
    pub fn ensure_running(&mut self) -> io::Result<()> {
        if let Some(status) = self.0.try_wait()? {
            return Err(io::Error::other(format!("embedded Node exited: {status}")));
        }
        Ok(())
    }
}
impl Drop for Backend {
    fn drop(&mut self) {
        if !matches!(self.0.try_wait(), Ok(None)) {
            return;
        }
        #[cfg(unix)]
        {
            // spawn creates a fresh process group; its unreaped leader pins this ID.
            // Stop only that group (including Node's non-detached worker processes).
            let group = -(self.0.id() as i32);
            unsafe {
                libc::kill(group, libc::SIGTERM);
            }
            thread::sleep(Duration::from_millis(250));
            unsafe {
                libc::kill(group, libc::SIGKILL);
            }
        }
        #[cfg(not(unix))]
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

pub fn launch(payload: &Path, home: &Path) -> io::Result<(Backend, Ports)> {
    let bin = payload.join("bin");
    let node = bin.join("node");
    let entry = payload.join("app/node_modules/neoctl-web/bin/neow.mjs");
    if !entry.is_file() {
        return Err(io::Error::other(format!(
            "missing packaged Web entry: {}",
            entry.display()
        )));
    }
    let working = home.join("workspace");
    let tmp = home.join("tmp");
    for dir in [&working, &tmp] {
        fs::create_dir_all(dir)?;
    }
    let mut cmd = Command::new(&node);
    // Use OS ephemeral values only as neow starting hints; neow may increment
    // either. Keep the probes live until we have two distinct hints.
    let a = TcpListener::bind(("127.0.0.1", 0))?;
    let b = TcpListener::bind(("127.0.0.1", 0))?;
    let hints = (a.local_addr()?.port(), b.local_addr()?.port());
    drop((a, b));
    let path = env::join_paths(std::iter::once(bin).chain(env::split_paths(
        &env::var_os("PATH").unwrap_or_else(|| "/usr/bin:/bin:/usr/sbin:/sbin".into()),
    )))
    .map_err(io::Error::other)?;
    cmd.arg(entry)
        .args([
            "--no-open",
            "--host",
            "127.0.0.1",
            "--port",
            &hints.0.to_string(),
            "--runtime-port",
            &hints.1.to_string(),
        ])
        .current_dir(&working)
        .env_clear()
        .env("HOME", home)
        .env("TMPDIR", tmp)
        .env("PATH", path)
        .env("NEO_WEB_DATA_DIR", home.join("web-data"))
        .env("NEO_WORKSPACE_ROOT", &working)
        .env("LANG", "en_US.UTF-8")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = Backend(
        cmd.spawn()
            .map_err(|e| io::Error::other(format!("launch {}: {e}", node.display())))?,
    );
    let stdout = child.0.stdout.take().expect("piped stdout");
    let (send, recv) = mpsc::channel();
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            eprintln!("[neow] {line}");
            if let Some(ports) = bound_ports(&line) {
                let _ = send.send(ports);
            }
        }
    });
    let deadline = Instant::now() + Duration::from_secs(45);
    loop {
        child.ensure_running()?;
        if Instant::now() >= deadline {
            return Err(io::Error::other(
                "timed out waiting for neow's bind confirmation; see Node stderr",
            ));
        }
        match recv.recv_timeout(Duration::from_millis(200)) {
            Ok(ports) => {
                child.ensure_running()?;
                return Ok((child, ports));
            }
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) => {
                return Err(io::Error::other(
                    "neow closed stdout before confirming both listeners; see Node stderr",
                ))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_only_bound_loopback_web_and_runtime() {
        let good = "neo web listening on http://127.0.0.1:51407, dist=/Contents/Resources/app/dist, runtime=http://127.0.0.1:52001/";
        assert_eq!(
            bound_ports(good),
            Some(Ports {
                web: 51407,
                runtime: 52001
            })
        );
        for bad in [
            good.replace("127.0.0.1", "0.0.0.0"),
            good.replace("52001", "51407"),
            good.replace("52001", "0"),
            good.replace("52001", "90000"),
            "neo web listening on http://127.0.0.1:51407".into(),
        ] {
            assert_eq!(bound_ports(&bad), None);
        }
    }
}
