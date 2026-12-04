use reqwest::{Method, StatusCode, blocking::Client};
use serde_json::{Value, json};
use std::time::Duration;

use crate::AppResult;

/// The OpenMesh account in the cloud (apps/server): sign-in, account and profile/limit sync.
/// The session token stays here; the dashboard only sees the answers.
pub struct Cloud {
    pub origin: String,
    pub token: Option<String>,
    pub http: Client,
}

/// Routes the dashboard may reach, as (method, name).
const ROUTES: [(&str, &str); 3] = [("GET", "account"), ("GET", "sync"), ("PUT", "sync")];

pub fn client() -> AppResult<Client> {
    Client::builder()
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "service")
}

impl Cloud {
    /// Signs in with e-mail and password and returns the bearer session token.
    pub fn sign_in(&self, email: &str, password: &str) -> AppResult<String> {
        let response = self
            .http
            .post(format!("{}/api/auth/sign-in/email", self.origin))
            .json(&json!({ "email": email, "password": password }))
            .send()
            .map_err(|_| "accountUnreachable")?;
        match response.status() {
            status if status.is_success() => response
                .headers()
                .get("set-auth-token")
                .and_then(|value| value.to_str().ok())
                .filter(|token| !token.is_empty())
                .map(str::to_owned)
                .ok_or("service"),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::BAD_REQUEST => {
                Err("accountCredentials")
            }
            _ => Err("service"),
        }
    }

    /// Ends the session on the server; the caller forgets the token either way.
    pub fn sign_out(&self) {
        if let Some(token) = &self.token {
            let _ = self
                .http
                .post(format!("{}/api/auth/sign-out", self.origin))
                .bearer_auth(token)
                .json(&json!({}))
                .send();
        }
    }

    pub fn call(&self, method: &str, name: &str, body: Option<&Value>) -> AppResult<Value> {
        if !ROUTES.contains(&(method, name)) {
            return Err("invalid");
        }
        let token = self.token.as_ref().ok_or("signedOut")?;
        let path = if name == "sync" {
            "/v1/account/sync"
        } else {
            "/v1/account"
        };
        let method = Method::from_bytes(method.as_bytes()).map_err(|_| "invalid")?;
        let mut request = self
            .http
            .request(method, format!("{}{path}", self.origin))
            .bearer_auth(token);
        if let Some(body) = body {
            request = request.json(body);
        }
        let response = request.send().map_err(|_| "accountUnreachable")?;
        match response.status() {
            status if status.is_success() => response.json().map_err(|_| "service"),
            StatusCode::UNAUTHORIZED => Err("signedOut"),
            StatusCode::BAD_REQUEST | StatusCode::PAYLOAD_TOO_LARGE => Err("invalid"),
            _ => Err("service"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn serve(reply: &'static str) -> (String, std::thread::JoinHandle<String>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = [0u8; 4096];
            let read = stream.read(&mut buffer).unwrap();
            stream.write_all(reply.as_bytes()).unwrap();
            String::from_utf8_lossy(&buffer[..read]).into_owned()
        });
        (origin, handle)
    }

    fn cloud(origin: String, token: Option<&str>) -> Cloud {
        Cloud {
            origin,
            token: token.map(str::to_owned),
            http: client().unwrap(),
        }
    }

    #[test]
    fn sign_in_returns_the_bearer_token() {
        let (origin, server) = serve(
            "HTTP/1.1 200 OK\r\nset-auth-token: tok_123\r\ncontent-type: application/json\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}",
        );
        assert_eq!(
            cloud(origin, None).sign_in("ana@example.com", "pw"),
            Ok("tok_123".into())
        );
        assert!(
            server
                .join()
                .unwrap()
                .starts_with("POST /api/auth/sign-in/email ")
        );
    }

    #[test]
    fn wrong_password_and_expired_sessions_map_to_dashboard_keys() {
        let (origin, _server) =
            serve("HTTP/1.1 401 Unauthorized\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}");
        assert_eq!(
            cloud(origin, None).sign_in("ana@example.com", "pw"),
            Err("accountCredentials")
        );
        let (origin, server) =
            serve("HTTP/1.1 401 Unauthorized\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}");
        assert_eq!(
            cloud(origin, Some("tok")).call("GET", "account", None),
            Err("signedOut")
        );
        let request = server.join().unwrap().to_ascii_lowercase();
        assert!(request.starts_with("get /v1/account "));
        assert!(request.contains("authorization: bearer tok"));
    }

    #[test]
    fn refuses_routes_outside_the_allowlist_and_calls_without_a_session() {
        let target = cloud("http://127.0.0.1:9".into(), Some("tok"));
        assert_eq!(target.call("DELETE", "sync", None), Err("invalid"));
        assert_eq!(target.call("GET", "../admin", None), Err("invalid"));
        let signed_out = cloud("http://127.0.0.1:9".into(), None);
        assert_eq!(signed_out.call("GET", "account", None), Err("signedOut"));
    }
}
