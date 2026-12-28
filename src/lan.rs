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
    collections::HashMap,
    future::Future,
    io,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    pin::Pin,
    sync::{atomic::{AtomicI64, Ordering}, Arc, LazyLock, Mutex},
    task::{Context, Poll},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf},
    net::{TcpListener, TcpSocket, TcpStream},
    task::JoinSet,
    time::{timeout, Instant, Sleep},
};

// Request streams send a keep-alive every 15 seconds, so an open page is
// never idle. A browser or station reconnects by itself after a close.
const IDLE: Duration = Duration::from_secs(300);
const PER_ADDRESS: usize = 48;
type Counts = Arc<Mutex<HashMap<IpAddr, usize>>>;

struct Slot {
    ip: IpAddr,
    counts: Counts,
}

impl Slot {
    fn take(counts: &Counts, ip: IpAddr) -> Option<Self> {
        let mut map = counts.lock().unwrap_or_else(|e| e.into_inner());
        let open = map.entry(ip).or_insert(0);
        if *open >= PER_ADDRESS {
            return None;
        }
        *open += 1;
        Some(Self { ip, counts: counts.clone() })
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        let mut map = self.counts.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(open) = map.get_mut(&self.ip) {
            *open -= 1;
            if *open == 0 {
                map.remove(&self.ip);
            }
        }
    }
}

// An accepted browser connection. It gives its slot back when it closes and
// fails after a quiet period, including one inside an unfinished request.
pub struct WebStream {
    inner: TcpStream,
    idle: Pin<Box<Sleep>>,
    _slot: Slot,
}

impl WebStream {
    fn new(inner: TcpStream, slot: Slot) -> Self {
        Self { inner, idle: Box::pin(tokio::time::sleep(IDLE)), _slot: slot }
    }
    fn touch(&mut self) {
        self.idle.as_mut().reset(Instant::now() + IDLE);
    }
    fn expired(&mut self, cx: &mut Context<'_>) -> bool {
        self.idle.as_mut().poll(cx).is_ready()
    }
}

impl AsyncRead for WebStream {
    fn poll_read(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        match Pin::new(&mut this.inner).poll_read(cx, buf) {
            Poll::Pending if this.expired(cx) => Poll::Ready(Err(io::ErrorKind::TimedOut.into())),
            Poll::Pending => Poll::Pending,
            ready => {
                this.touch();
                ready
            }
        }
    }
}

impl AsyncWrite for WebStream {
    fn poll_write(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<io::Result<usize>> {
        let this = self.get_mut();
        match Pin::new(&mut this.inner).poll_write(cx, buf) {
            Poll::Pending if this.expired(cx) => Poll::Ready(Err(io::ErrorKind::TimedOut.into())),
            Poll::Pending => Poll::Pending,
            ready => {
                this.touch();
                ready
            }
        }
    }
    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().inner).poll_flush(cx)
    }
    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().inner).poll_shutdown(cx)
    }
}

// Each station reaches the warehouse service from its own loopback address,
// so the sign-in limit counts stations separately. 10.1.2.3 uses 127.1.2.3.
// WarehouseLan.StationAddress in the desktop must use the same mapping.
fn station_address(ip: IpAddr) -> Ipv4Addr {
    let IpAddr::V4(ip) = ip else { return Ipv4Addr::LOCALHOST };
    if ip.is_loopback() {
        return ip;
    }
    let [_, a, b, c] = ip.octets();
    let mapped = Ipv4Addr::new(127, a, b, c);
    if mapped == Ipv4Addr::LOCALHOST { Ipv4Addr::new(127, 0, 0, 2) } else { mapped }
}

async fn relay(client: &mut TcpStream, tls: &mut TcpStream) -> io::Result<()> {
    let (mut client_in, mut client_out) = client.split();
    let (mut tls_in, mut tls_out) = tls.split();
    let mut up = vec![0u8; 32 * 1024];
    let mut down = vec![0u8; 32 * 1024];
    loop {
        tokio::select! {
            read = client_in.read(&mut up) => {
                let size = read?;
                if size == 0 { return Ok(()); }
                timeout(IDLE, tls_out.write_all(&up[..size])).await??;
            }
            read = tls_in.read(&mut down) => {
                let size = read?;
                if size == 0 { return Ok(()); }
                timeout(IDLE, client_out.write_all(&down[..size])).await??;
            }
            _ = tokio::time::sleep(IDLE) => return Ok(()),
        }
    }
}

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
    pending: JoinSet<Option<(WebStream, SocketAddr)>>,
    counts: Counts,
}

impl BrowserListener {
    pub async fn bind(smoke: bool, tls_port: u16) -> io::Result<Self> {
        let ip = if smoke { Ipv4Addr::LOCALHOST } else { Ipv4Addr::UNSPECIFIED };
        let socket = TcpListener::bind((ip, 3000)).await?;
        Ok(Self { socket, tls_port, smoke, pending: JoinSet::new(), counts: Counts::default() })
    }
}

fn permitted(addr: SocketAddr, smoke: bool) -> bool {
    match addr {
        SocketAddr::V4(v4) if smoke => v4.ip().is_loopback(),
        SocketAddr::V4(v4) => v4.ip().is_private(),
        _ => false,
    }
}

async fn classify(mut client: TcpStream, remote: SocketAddr, tls_port: u16, slot: Slot) -> Option<(WebStream, SocketAddr)> {
    let mut first = [0u8; 1];
    let delay = Duration::from_secs(6);
    if timeout(delay, client.peek(&mut first)).await.ok()?.ok()? != 1 {
        return None;
    }
    match first[0] {
        b'A'..=b'Z' => Some((WebStream::new(client, slot), remote)),
        0x16 => {
            let _slot = slot;
            let source = TcpSocket::new_v4().ok()?;
            source.bind((station_address(remote.ip()), 0).into()).ok()?;
            let endpoint = SocketAddr::from((Ipv4Addr::LOCALHOST, tls_port));
            let mut tls = timeout(delay, source.connect(endpoint)).await.ok()?.ok()?;
            let _ = tls.set_nodelay(true);
            let _ = relay(&mut client, &mut tls).await;
            None
        }
        _ => None,
    }
}

impl Listener for BrowserListener {
    type Io = WebStream;
    type Addr = SocketAddr;

    fn local_addr(&self) -> io::Result<SocketAddr> {
        self.socket.local_addr()
    }

    async fn accept(&mut self) -> (WebStream, SocketAddr) {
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
                    // One workstation must not use up the connections of the others.
                    let Some(slot) = Slot::take(&self.counts, remote.ip()) else { continue };
                    let _ = client.set_nodelay(true);
                    self.pending.spawn(classify(client, remote, self.tls_port, slot));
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
        Self { remote: *stream.remote_addr(), local: stream.io().inner.local_addr().ok() }
    }
}

// This computer's own names, given by the desktop at startup. They stay valid
// when DHCP changes the address.
static NAMES: LazyLock<Vec<String>> = LazyLock::new(|| parse_names(&std::env::var("BNT_LAN_NAMES").unwrap_or_default()));

fn parse_names(list: &str) -> Vec<String> {
    list.split(',').map(str::trim)
        .filter(|name| name.len() <= 253 && name.bytes().any(|c| c.is_ascii_alphabetic())
            && name.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.')))
        .map(str::to_ascii_lowercase).collect()
}

// Accept the exact address or an exact own name. Any other name may be a
// foreign site that points at this computer (DNS rebinding).
fn own_host(host: &str, local: SocketAddr, names: &[String]) -> bool {
    host == local.to_string() || host.rsplit_once(':').is_some_and(|(name, port)|
        port == local.port().to_string() && names.iter().any(|own| own.eq_ignore_ascii_case(name)))
}

// Validate the actual destination of this TCP connection, even if DHCP changed
// the address after startup. Do not trust proxy-supplied headers.
pub async fn guard(
    ConnectInfo(peer): ConnectInfo<BrowserPeer>,
    mut req: Request,
    next: Next,
) -> Response {
    let Some(local) = peer.local else { return StatusCode::FORBIDDEN.into_response() };
    let headers = req.headers();
    let host = crate::headerstr(headers, "host");
    if headers.get_all("host").iter().count() != 1 || !own_host(host, local, &NAMES) {
        return (StatusCode::FORBIDDEN, "Địa chỉ không khớp với IP hoặc tên Máy chính.").into_response();
    }
    let write = !matches!(req.method().as_str(), "GET" | "HEAD" | "OPTIONS");
    if (write || headers.contains_key("origin")) &&
        (headers.get_all("origin").iter().count() != 1 || !crate::headerstr(headers, "origin").eq_ignore_ascii_case(&format!("http://{host}"))) {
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
    fn stations_have_separate_addresses_and_limits() {
        let ip = |s: &str| s.parse::<IpAddr>().unwrap();
        assert_eq!(station_address(ip("10.1.2.3")).to_string(), "127.1.2.3");
        assert_eq!(station_address(ip("127.1.2.3")).to_string(), "127.1.2.3");
        assert_ne!(station_address(ip("10.0.0.1")), Ipv4Addr::LOCALHOST);
        let counts = Counts::default();
        let mut open: Vec<_> = (0..PER_ADDRESS).map(|_| Slot::take(&counts, ip("10.1.2.3")).unwrap()).collect();
        assert!(Slot::take(&counts, ip("10.1.2.3")).is_none());
        assert!(Slot::take(&counts, ip("10.1.2.4")).is_some());
        open.pop();
        assert!(Slot::take(&counts, ip("10.1.2.3")).is_some());
        drop(open);
        assert!(counts.lock().unwrap().is_empty());
    }
    #[test]
    fn only_the_address_and_own_names() {
        let names = parse_names("KHO-LX02, kho-lx02.congty.local,,10.1.2.3,bad name,a/b,kho:80");
        assert_eq!(names, ["kho-lx02", "kho-lx02.congty.local"]);
        let local = "10.1.2.3:3000".parse().unwrap();
        for host in ["10.1.2.3:3000", "kho-lx02:3000", "KHO-LX02:3000", "kho-lx02.congty.local:3000"] {
            assert!(own_host(host, local, &names), "{host}");
        }
        for host in ["10.1.2.4:3000", "kho-lx02", "kho-lx02:80", "kho-lx02:03000", "kho-lx02.evil.example:3000", "kho:3000", ":3000", ""] {
            assert!(!own_host(host, local, &names), "{host}");
        }
        assert!(!own_host("kho-lx02:3000", local, &parse_names("")));
    }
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
