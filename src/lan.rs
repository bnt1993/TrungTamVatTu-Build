// Browser mode only. The Server process owns the public socket. HTTP stays in
// Axum, retaining the peer address. TLS bytes are opaque to this dispatcher.
use axum::{
    extract::{connect_info::Connected, ConnectInfo, Request},
    http::StatusCode,
    middleware::Next,
    response::{IntoResponse, Response},
    serve::{IncomingStream, Listener},
    Json,
};
use std::{
    io,
    net::{Ipv4Addr, SocketAddr},
    sync::atomic::{AtomicI64, Ordering},
    time::Duration,
};
use tokio::{
    net::{TcpListener, TcpStream},
    task::JoinSet,
    time::timeout,
};

static LAST_DENIED: AtomicI64 = AtomicI64::new(0);
static LAST_TCP: AtomicI64 = AtomicI64::new(0);
static LAST_WEB: AtomicI64 = AtomicI64::new(0);

// No addresses, cookies, account identifiers or request bodies are recorded.
pub async fn status() -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "denied": LAST_DENIED.load(Ordering::Relaxed),
        "tcp": LAST_TCP.load(Ordering::Relaxed),
        "web": LAST_WEB.load(Ordering::Relaxed)
    }))
}

pub struct BrowserListener {
    socket: TcpListener,
    tls_port: u16,
    smoke: bool,
    pending: JoinSet<Option<(TcpStream, SocketAddr)>>,
}

impl BrowserListener {
    pub async fn bind(smoke: bool, tls_port: u16) -> io::Result<Self> {
        let ip = if smoke { Ipv4Addr::LOCALHOST } else { Ipv4Addr::UNSPECIFIED };
        let socket = TcpListener::bind((ip, 3000)).await?;
        Ok(Self { socket, tls_port, smoke, pending: JoinSet::new() })
    }
}

fn permitted(addr: SocketAddr, smoke: bool) -> bool {
    match addr {
        SocketAddr::V4(v4) if smoke => v4.ip().is_loopback(),
        SocketAddr::V4(v4) => v4.ip().is_private(),
        _ => false,
    }
}

async fn classify(mut client: TcpStream, remote: SocketAddr, tls_port: u16) -> Option<(TcpStream, SocketAddr)> {
    let mut first = [0u8; 1];
    let delay = Duration::from_secs(6);
    if timeout(delay, client.peek(&mut first)).await.ok()?.ok()? != 1 {
        return None;
    }
    match first[0] {
        b'A'..=b'Z' => Some((client, remote)),
        0x16 => {
            let endpoint = (Ipv4Addr::LOCALHOST, tls_port);
            let mut tls = timeout(delay, TcpStream::connect(endpoint)).await.ok()?.ok()?;
            let _ = tls.set_nodelay(true);
            let _ = tokio::io::copy_bidirectional(&mut client, &mut tls).await;
            None
        }
        _ => None,
    }
}

impl Listener for BrowserListener {
    type Io = TcpStream;
    type Addr = SocketAddr;

    fn local_addr(&self) -> io::Result<SocketAddr> {
        self.socket.local_addr()
    }

    async fn accept(&mut self) -> (TcpStream, SocketAddr) {
        // Idle browser preconnects must not stall other workstations. Dropping
        // the listener also aborts outstanding handshakes and TLS relays.
        loop {
            tokio::select! {
                result = self.pending.join_next(), if !self.pending.is_empty() => {
                    if let Some(Ok(Some(http))) = result { return http; }
                }
                result = TcpListener::accept(&self.socket), if self.pending.len() < 256 => {
                    let Ok((client, remote)) = result else {
                        tokio::time::sleep(Duration::from_millis(100)).await;
                        continue;
                    };
                    let Ok(local) = client.local_addr() else { continue };
                    if !permitted(local, self.smoke) || !permitted(remote, self.smoke) {
                        LAST_DENIED.store(crate::common::ms(), Ordering::Relaxed);
                        continue;
                    }
                    if remote.ip() != local.ip() {
                        LAST_TCP.store(crate::common::ms(), Ordering::Relaxed);
                    }
                    let _ = client.set_nodelay(true);
                    self.pending.spawn(classify(client, remote, self.tls_port));
                }
            }
        }
    }
}

#[derive(Clone)]
pub struct BrowserPeer {
    remote: SocketAddr,
    local: Option<SocketAddr>,
}

impl Connected<IncomingStream<'_, BrowserListener>> for BrowserPeer {
    fn connect_info(stream: IncomingStream<'_, BrowserListener>) -> Self {
        Self { remote: *stream.remote_addr(), local: stream.io().local_addr().ok() }
    }
}

// Validate the actual destination of this TCP connection, even if DHCP changed
// the address after startup. Do not trust DNS names or proxy-supplied headers.
pub async fn guard(
    ConnectInfo(peer): ConnectInfo<BrowserPeer>,
    mut req: Request,
    next: Next,
) -> Response {
    let Some(local) = peer.local else { return StatusCode::FORBIDDEN.into_response() };
    let headers = req.headers();
    let host = crate::headerstr(headers, "host");
    if headers.get_all("host").iter().count() != 1 || host != local.to_string() {
        return (StatusCode::FORBIDDEN, "Địa chỉ không khớp với IP Máy chính.").into_response();
    }
    let write = !matches!(req.method().as_str(), "GET" | "HEAD" | "OPTIONS");
    if (write || headers.contains_key("origin")) &&
        (headers.get_all("origin").iter().count() != 1 || crate::headerstr(headers, "origin") != format!("http://{host}")) {
        return (StatusCode::FORBIDDEN, "Nguồn yêu cầu không khớp với Máy chính.").into_response();
    }
    if local.ip() != peer.remote.ip() {
        LAST_WEB.store(crate::common::ms(), Ordering::Relaxed);
    }
    req.extensions_mut().insert(ConnectInfo(peer.remote));
    next.run(req).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn private_lan_only() {
        for ip in ["10.1.2.3:3000", "192.168.10.88:3000", "172.20.1.4:3000"] {
            assert!(permitted(ip.parse().unwrap(), false));
            assert!(!permitted(ip.parse().unwrap(), true));
        }
        for ip in ["203.0.113.4:3000", "127.0.0.1:3000", "172.32.1.4:3000", "[::1]:3000"] {
            assert!(!permitted(ip.parse().unwrap(), false));
        }
    }
}
