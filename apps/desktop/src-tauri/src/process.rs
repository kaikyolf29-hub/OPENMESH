use serde_json::Value;
use std::{
    io::{BufRead, BufReader, Write},
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

use crate::AppResult;

pub struct Sidecar(Child);

impl Sidecar {
    pub fn launch(
        command: &mut Command,
        input: Option<&Value>,
        on_message: impl Fn(Value) + Send + 'static,
    ) -> AppResult<(Self, Value)> {
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "service")?;
        let mut sidecar = Self(child);
        let stdout = sidecar.0.stdout.take().ok_or("service")?;
        let (ready_tx, ready_rx) = mpsc::sync_channel(1);
        thread::spawn(move || {
            let mut ready = Some(ready_tx);
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                let Ok(message) = serde_json::from_str(&line) else {
                    continue;
                };
                if let Some(tx) = ready.take() {
                    if tx.send(message).is_err() {
                        break;
                    }
                } else {
                    on_message(message);
                }
            }
        });
        if let Some(payload) = input {
            sidecar.send(payload)?;
        }
        let ready = ready_rx
            .recv_timeout(Duration::from_secs(12))
            .map_err(|_| "service")?;
        Ok((sidecar, ready))
    }

    pub fn pid(&self) -> u32 {
        self.0.id()
    }

    pub fn send(&mut self, payload: &Value) -> AppResult<()> {
        let stdin = self.0.stdin.as_mut().ok_or("service")?;
        serde_json::to_writer(&mut *stdin, payload).map_err(|_| "service")?;
        stdin.write_all(b"\n").map_err(|_| "service")
    }

    pub fn online(&mut self) -> bool {
        matches!(self.0.try_wait(), Ok(None))
    }
}

impl Drop for Sidecar {
    fn drop(&mut self) {
        drop(self.0.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(5);
        while self.online() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(30));
        }
        if self.online() {
            let _ = self.0.kill();
        }
        let _ = self.0.wait();
    }
}
