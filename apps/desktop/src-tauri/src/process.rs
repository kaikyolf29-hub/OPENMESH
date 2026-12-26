use serde_json::Value;
use std::{
    io::{BufRead, BufReader, Write},
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

use crate::AppResult;

pub struct Sidecar(Child, mpsc::Receiver<Value>);

impl Sidecar {
    pub fn launch(
        command: &mut Command,
        input: Option<&Value>,
        log: Stdio,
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
            .stderr(log)
            .spawn()
            .map_err(|_| "service")?;
        let (reply_tx, reply_rx) = mpsc::channel::<Value>();
        let mut sidecar = Self(child, reply_rx);
        let stdout = sidecar.0.stdout.take().ok_or("service")?;
        let (ready_tx, ready_rx) = mpsc::sync_channel(1);
        thread::spawn(move || {
            let mut ready = Some(ready_tx);
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                let Ok(message) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if let Some(tx) = ready.take() {
                    if tx.send(message).is_err() {
                        break;
                    }
                } else if message["openmesh"] == "reply" {
                    let _ = reply_tx.send(message);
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

    pub fn request(&mut self, mut payload: Value) -> AppResult<Value> {
        let id = crate::storage::random_id("control-")?;
        payload["id"] = Value::String(id.clone());
        self.send(&payload)?;
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            let reply = self
                .1
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .map_err(|_| "service")?;
            if reply["id"] == id {
                return reply.get("data").cloned().ok_or("engine");
            }
        }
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
