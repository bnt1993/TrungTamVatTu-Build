using System.Net;
using System.Net.Http;
using System.Net.NetworkInformation;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;

namespace InventoryDesktop;

// Discovery carries a nonce, a public fingerprint and a display name only.
// Never use an address supplied in a packet or send credentials over UDP.
internal sealed class WarehouseLan : IDisposable
{
    const int DiscoveryPort = 31735;
    internal const int TransportPort = 3000;
    const string Protocol = "BNT-TTVT/1 ";
    static readonly SslApplicationProtocol AppProtocol = new("bnt-warehouse/1");
    static readonly IPAddress Loop = IPAddress.Loopback;

    internal sealed record Peer(IPAddress Address, string Pin, string Name, int Port = TransportPort, bool Direct = false);
    internal static string Code(string pin) => $"{pin[..4]}-{pin[4..8]}-{pin[8..12]}-{pin[12..16]}";
    static bool ValidPin(string value) => value.Length == 64 && value.All(Uri.IsHexDigit);
    static string Fingerprint(X509Certificate cert) => cert.GetCertHashString(HashAlgorithmName.SHA256);

    static bool Private(IPAddress ip)
    {
        var b = ip.GetAddressBytes();
        return b.Length == 4 && (b[0] == 10 || (b[0] == 172 && b[1] >= 16 && b[1] <= 31)
            || (b[0] == 192 && b[1] == 168));
    }

    // Accept only canonical private IPv4 literals. A pasted legacy URL is
    // address input only. It never selects plaintext transport.
    internal static IPAddress? DirectAddress(string input)
    {
        string text = input.Trim();
        if (text.StartsWith("http://", StringComparison.OrdinalIgnoreCase)) text = text[7..];
        if (text.EndsWith('/')) text = text[..^1];
        if (text.EndsWith(":3000", StringComparison.Ordinal)) text = text[..^5];
        return IPAddress.TryParse(text, out var ip) && Private(ip) && ip.ToString() == text ? ip : null;
    }

    // V3.8.0 used "lan" and "lan|fingerprint". Keep the same identity when
    // switching between discovery and direct mode, including after DHCP changes.
    internal sealed record Target(string? Saved, IPAddress? Address)
    {
        public string Setting => Address != null ? $"lan|{Saved}|{Address}" : Saved == null ? "lan" : "lan|" + Saved;
        public static Target? Read(string value)
        {
            if (value == "lan") return new(null, null);
            if (DirectAddress(value) is { } legacy) return new(null, legacy);
            var parts = value.Split('|');
            if (parts.Length is not (2 or 3) || parts[0] != "lan") return null;
            string? pin = parts[1].Length == 0 ? null : parts[1];
            if (pin != null && !ValidPin(pin)) return null;
            if (parts.Length == 2) return pin == null ? null : new Target(pin, null);
            return DirectAddress(parts[2]) is { } ip ? new Target(pin, ip) : null;
        }
    }

    sealed record Subnet(IPAddress Address, IPAddress Mask)
    {
        public bool Contains(IPAddress ip) => Private(ip) && !ip.Equals(Address) &&
            Address.GetAddressBytes().Zip(ip.GetAddressBytes(), (x,y) => x ^ y)
                .Zip(Mask.GetAddressBytes(), (diff,mask) => diff & mask).All(diff => diff == 0);
        public IPAddress Broadcast => new IPAddress(Address.GetAddressBytes()
            .Zip(Mask.GetAddressBytes(), (ip,mask) => (byte)(ip | ~mask)).ToArray());
    }

    static Subnet[] Networks()
    {
        try
        {
            return NetworkInterface.GetAllNetworkInterfaces()
                .Where(n => n.OperationalStatus == OperationalStatus.Up &&
                    n.NetworkInterfaceType is NetworkInterfaceType.Ethernet or NetworkInterfaceType.Wireless80211
                    or NetworkInterfaceType.GigabitEthernet or NetworkInterfaceType.FastEthernetFx or NetworkInterfaceType.FastEthernetT)
                .SelectMany(n => n.GetIPProperties().UnicastAddresses)
                .Where(u => Private(u.Address) && u.PrefixLength is >= 8 and <= 30)
                .Select(u => new Subnet(u.Address, u.IPv4Mask)).Distinct().ToArray();
        }
        catch (NetworkInformationException) { return Array.Empty<Subnet>(); }
    }

    // HTTP and direct TLS can also use a private adapter without broadcast
    // support. Enumerate current addresses separately from UDP discovery.
    internal static string[] LocalAddresses()
    {
        try
        {
            return NetworkInterface.GetAllNetworkInterfaces()
                .Where(n => n.OperationalStatus == OperationalStatus.Up && n.NetworkInterfaceType != NetworkInterfaceType.Loopback)
                .OrderByDescending(n => n.GetIPProperties().GatewayAddresses.Any(g => Private(g.Address)))
                .SelectMany(n => n.GetIPProperties().UnicastAddresses)
                .Where(u => Private(u.Address))
                .Select(u => u.Address.ToString()).Distinct().ToArray();
        }
        catch (NetworkInformationException) { return Array.Empty<string>(); }
    }
    // The server accepts these names besides its address, so a browser link
    // keeps working after DHCP changes. Ask Windows, never the network.
    internal static string[] HostNames()
    {
        var names = new List<string>();
        try
        {
            var computer = IPGlobalProperties.GetIPGlobalProperties();
            names.Add(computer.HostName);
            if (computer.DomainName.Length > 0) names.Add(computer.HostName + "." + computer.DomainName);
        }
        catch (NetworkInformationException) { }
        names.Add(Environment.MachineName);
        return names.Where(n => n.Length is > 0 and <= 253 && n.Any(char.IsAsciiLetter) &&
                n.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_' or '.'))
            .Select(n => n.ToLowerInvariant()).Distinct().ToArray();
    }
    public string? NameAddress => server is { WebPort: > 0 } && HostNames().FirstOrDefault() is { } name
        ? $"http://{name}:{TransportPort}" : null;
    public string Endpoints => LocalAddresses() is { Length: > 0 } ips
        ? string.Join(", ", ips.Select(ip => $"{ip}:{TransportPort}")) : "Chưa có IPv4 LAN riêng";
    string[] BrowserUrls => server is { WebPort: > 0 }
        ? (testing ? new[] { "127.0.0.1" } : LocalAddresses())
            .Select(ip => $"http://{ip}:{TransportPort}").ToArray()
        : Array.Empty<string>();
    public string BrowserAddress => BrowserUrls.FirstOrDefault() ?? "Đang chờ IP mạng nội bộ";
    public bool CanDiscover => discovery != null;
    public string Description => $"{Environment.MachineName} · Mã {Code(Pin)}\n\n" +
        (server is { WebPort: > 0 }
            ? (BrowserUrls is { Length: > 0 } urls
                ? "Trình duyệt · HTTP nội bộ\n" + string.Join("\n", urls) +
                  (NameAddress is { } named ? "\n\nTheo tên máy, không đổi khi IP đổi\n" + named : "")
                : "Chưa có địa chỉ IPv4 nội bộ. Kiểm tra Wi-Fi hoặc cáp mạng.")
            : "Trình duyệt đang tắt. Vào Đổi kết nối → Máy chính → Cho phép truy cập bằng trình duyệt.") +
        "\n\nMáy trạm EXE · chỉ cần nhập IP\n" + Endpoints +
        (CanDiscover ? "" : "\nKhông bật được tự tìm qua UDP. Hãy nhập IP trực tiếp.");
    public string Pin { get; }

    static X509Certificate2 Identity(string? profile)
    {
        // Personal store only. No root CA or machine-wide trust is installed.
        string? file = profile == null ? null : Path.Combine(profile, "lan-identity.txt");
        if (file != null && File.Exists(file))
        {
            string saved = File.ReadAllText(file).Trim();
            using var store = new X509Store(StoreName.My, StoreLocation.CurrentUser);
            store.Open(OpenFlags.ReadOnly);
            foreach (var cert in store.Certificates)
            {
                if (Fingerprint(cert) == saved && cert.HasPrivateKey && cert.NotAfter > DateTime.Now) return cert;
                cert.Dispose();
            }
        }
        using var rsa = RSA.Create(2048);
        var req = new CertificateRequest("CN=bnt-warehouse.local", rsa, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        req.CertificateExtensions.Add(new X509BasicConstraintsExtension(false, false, 0, true));
        req.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature | X509KeyUsageFlags.KeyEncipherment, true));
        req.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(new OidCollection { new Oid("1.3.6.1.5.5.7.3.1") }, false));
        using var issued = req.CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow.AddYears(5));
        byte[] pfx = issued.Export(X509ContentType.Pfx);
        try
        {
            var cert = new X509Certificate2(pfx, (string?)null, file == null ? X509KeyStorageFlags.UserKeySet :
                X509KeyStorageFlags.UserKeySet | X509KeyStorageFlags.PersistKeySet);
            if (file != null)
            {
                using var store = new X509Store(StoreName.My, StoreLocation.CurrentUser);
                store.Open(OpenFlags.ReadWrite);
                store.Add(cert);
                File.WriteAllText(file, Fingerprint(cert));
            }
            return cert;
        }
        finally { CryptographicOperations.ZeroMemory(pfx); }
    }

    static Peer? Parse(UdpReceiveResult reply, string query, int port)
    {
        if (reply.RemoteEndPoint.Port != port || reply.Buffer.Length > 200) return null;
        string text = Encoding.ASCII.GetString(reply.Buffer);
        if (!text.StartsWith(query + " ", StringComparison.Ordinal)) return null;
        string[] parts = text[(query.Length + 1)..].Split(' ');
        if (parts.Length != 2 || !ValidPin(parts[0]) || parts[1].Length is 0 or > 63 ||
            parts[1].Any(c => !char.IsAsciiLetterOrDigit(c) && c != '-' && c != '_')) return null;
        return new Peer(reply.RemoteEndPoint.Address, parts[0], parts[1]);
    }

    static async Task<List<Peer>> Query(Subnet? net, int port, CancellationToken ct)
    {
        var found = new List<Peer>();
        string query = Protocol + Convert.ToHexString(RandomNumberGenerator.GetBytes(16));
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(1800);
        try
        {
            using var udp = new UdpClient(new IPEndPoint(net?.Address ?? Loop, 0)) { EnableBroadcast = true };
            await udp.SendAsync(Encoding.ASCII.GetBytes(query), new IPEndPoint(net?.Broadcast ?? Loop, port), deadline.Token);
            while (found.Count < 32 && !deadline.IsCancellationRequested)
            {
                var reply = await udp.ReceiveAsync(deadline.Token);
                if (!(net?.Contains(reply.RemoteEndPoint.Address) ?? IPAddress.IsLoopback(reply.RemoteEndPoint.Address))) continue;
                var peer = Parse(reply, query, port);
                if (peer != null && !found.Contains(peer)) found.Add(peer);
                if (net == null && found.Count > 0) break;
            }
        }
        catch (OperationCanceledException) { }
        catch (SocketException) { }
        return found;
    }

    public static async Task<Peer[]> Discover(CancellationToken ct)
    {
        var replies = await Task.WhenAll(Networks().Select(net => Query(net, DiscoveryPort, ct)));
        ct.ThrowIfCancellationRequested();
        return replies.SelectMany(r => r).Distinct().OrderBy(r => r.Name).ToArray();
    }

    readonly CancellationTokenSource stop = new();
    readonly SemaphoreSlim capacity = new(128);
    readonly SemaphoreSlim refresh = new(1);
    readonly TcpListener listener;
    readonly UdpClient? discovery;
    readonly X509Certificate2? identity;
    readonly int backend;
    readonly bool testing;
    readonly LocalServer? server;
    volatile Peer? destination;
    long lastSearch;
    int Port => ((IPEndPoint)listener.LocalEndpoint).Port;

    WarehouseLan(Peer? peer, string? profile, bool test, LocalServer? localServer = null)
    {
        server = localServer;
        testing = test;
        backend = new Uri(test ? LocalServer.TestAddress : LocalServer.Address).Port;
        destination = peer;
        listener = localServer?.TlsReceiver ??
            new TcpListener(peer != null || test ? Loop : IPAddress.Any, peer == null ? TransportPort : test ? 0 : backend);
        try
        {
            if (peer == null)
            {
                identity = Identity(profile);
                // UDP discovery is optional. A busy/blocked UDP port must not
                // prevent direct TCP connections or stop the local warehouse.
                try
                {
                    discovery = new UdpClient(AddressFamily.InterNetwork) { ExclusiveAddressUse = true };
                    discovery.Client.Bind(new IPEndPoint(test ? Loop : IPAddress.Any, test ? 0 : DiscoveryPort));
                }
                catch (SocketException) when (!test)
                {
                    discovery?.Dispose();
                    discovery = null;
                }
                Pin = Fingerprint(identity);
            }
            else Pin = peer.Pin;
            if (localServer?.TlsReceiver == null)
            {
                listener.ExclusiveAddressUse = true;
                listener.Start();
            }
            if (discovery != null) _ = Task.Run(() => Answer(discovery, stop.Token));
            _ = Task.Run(() => Accept(stop.Token));
        }
        catch { Dispose(); throw; }
    }

    public static WarehouseLan Host(string profile, LocalServer server) => new(null, profile, false, server);
    public static WarehouseLan Station(Peer peer) => new(peer, null, false);

    async Task Answer(UdpClient udp, CancellationToken ct)
    {
        string name = new string(Environment.MachineName.Where(c => char.IsAsciiLetterOrDigit(c) || c == '-' || c == '_').Take(63).ToArray());
        if (name.Length == 0) name = "BNT";
        while (!ct.IsCancellationRequested)
        {
            try
            {
                var msg = await udp.ReceiveAsync(ct);
                if (msg.Buffer.Length != Protocol.Length + 32 || server?.Running == false) continue;
                string query = Encoding.ASCII.GetString(msg.Buffer);
                if (!query.StartsWith(Protocol, StringComparison.Ordinal) || !query[Protocol.Length..].All(Uri.IsHexDigit)) continue;
                var ip = msg.RemoteEndPoint.Address;
                if (!(testing ? IPAddress.IsLoopback(ip) : Networks().Any(n => n.Contains(ip)))) continue;
                await udp.SendAsync(Encoding.ASCII.GetBytes($"{query} {Pin} {name}"), msg.RemoteEndPoint, ct);
            }
            catch (ObjectDisposedException) { break; }
            catch (SocketException) { await Task.Delay(100); }
            catch (Exception) when (ct.IsCancellationRequested) { break; }
        }
    }

    async Task Accept(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                var incoming = await listener.AcceptTcpClientAsync(ct);
                if (!capacity.Wait(0)) { incoming.Dispose(); continue; }
                _ = Handle(incoming, ct);
            }
            catch (SocketException) { await Task.Delay(100); }
            catch (Exception) when (ct.IsCancellationRequested) { break; }
        }
    }

    // Request streams send a keep-alive every 15 seconds, so only abandoned
    // connections stay quiet this long. The browser engine reconnects itself.
    static readonly TimeSpan Idle = TimeSpan.FromMinutes(5);
    const int PerAddress = 48;
    readonly System.Collections.Concurrent.ConcurrentDictionary<IPAddress, int> open = new();

    // The warehouse service sees a separate loopback address for each station,
    // so failed sign-ins on one station do not block the others.
    // Keep the mapping identical to station_address in src/lan.rs.
    internal static IPAddress StationAddress(IPAddress ip)
    {
        if (IPAddress.IsLoopback(ip)) return ip;
        var b = ip.GetAddressBytes();
        var mapped = new IPAddress(new byte[] { 127, b[1], b[2], b[3] });
        return mapped.Equals(Loop) ? new IPAddress(new byte[] { 127, 0, 0, 2 }) : mapped;
    }

    static async Task Pump(Stream from, Stream to, CancellationTokenSource idle)
    {
        var buffer = new byte[32768];
        int size;
        while ((size = await from.ReadAsync(buffer, idle.Token)) > 0)
        {
            idle.CancelAfter(Idle);
            await to.WriteAsync(buffer.AsMemory(0, size), idle.Token);
            idle.CancelAfter(Idle);
        }
    }

    static async Task Relay(Stream a, Stream b, CancellationToken ct)
    {
        using var cancel = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cancel.CancelAfter(Idle);
        Task send = Pump(a, b, cancel), receive = Pump(b, a, cancel);
        await Task.WhenAny(send, receive);
        cancel.Cancel();
        await Task.WhenAll(send, receive);
    }

    // The first handshake only reads the public certificate. Reject it before
    // allowing any application traffic. Reconnect with the exact fingerprint
    // and ask the operator to compare it before starting the station listener.
    internal static async Task<Peer> DirectPeer(IPAddress address, string? saved, int port = TransportPort, bool test = false)
    {
        var peer = new Peer(address, saved ?? "", address.ToString(), port, true);
        if (saved != null) return peer;
        string? observed = null;
        try
        {
            using var unexpected = await Connect(peer, CancellationToken.None, test, value => observed = value);
        }
        catch (AuthenticationException) when (observed != null)
        {
            return peer with { Pin = observed };
        }
        throw new AuthenticationException("Không đọc được mã nhận diện Máy chính.");
    }

    static async Task<SslStream> Connect(Peer peer, CancellationToken ct, bool test, Action<string>? inspect = null)
    {
        if (test ? !IPAddress.IsLoopback(peer.Address) : !Private(peer.Address) ||
            (!peer.Direct && !Networks().Any(n => n.Contains(peer.Address))))
            throw new IOException("Cần địa chỉ IPv4 nội bộ của Máy chính.");
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(5000);
        var tcp = new TcpClient(AddressFamily.InterNetwork) { NoDelay = true };
        try
        {
            await tcp.ConnectAsync(peer.Address, peer.Port, timeout.Token);
            var tls = new SslStream(tcp.GetStream(), false, (_,cert,_,_) =>
            {
                if (cert == null) return false;
                string pin = Fingerprint(cert);
                if (inspect != null) { inspect(pin); return false; }
                return pin == peer.Pin;
            });
            try
            {
                await tls.AuthenticateAsClientAsync(new SslClientAuthenticationOptions {
                    TargetHost = "bnt-warehouse.local", ApplicationProtocols = new() { AppProtocol },
                    EnabledSslProtocols = SslProtocols.Tls12 | SslProtocols.Tls13
                }, timeout.Token);
                if (!tls.NegotiatedApplicationProtocol.Equals(AppProtocol)) throw new AuthenticationException();
                using var presented = new X509Certificate2(tls.RemoteCertificate ?? throw new AuthenticationException());
                if (Fingerprint(presented) != peer.Pin || presented.NotBefore > DateTime.Now || presented.NotAfter < DateTime.Now)
                    throw new AuthenticationException();
                return tls; // Disposing the stream also closes the underlying socket.
            }
            catch { tls.Dispose(); throw; }
        }
        catch { tcp.Dispose(); throw; }
    }

    public static async Task Verify(Peer peer)
    {
        using var session = await Connect(peer, CancellationToken.None, false);
    }

    async Task<SslStream> OpenRemote(CancellationToken ct)
    {
        var original = destination!;
        if (original.Direct) return await Connect(original, ct, testing);
        try { return await Connect(original, ct, testing); }
        catch (Exception) when (!testing && !ct.IsCancellationRequested) { }
        // Coalesce simultaneous WebView reconnects after a DHCP change.
        await refresh.WaitAsync(ct);
        try
        {
            if (destination == original && Environment.TickCount64 - lastSearch > 3000)
            {
                lastSearch = Environment.TickCount64;
                foreach (var peer in (await Discover(ct)).Where(p => p.Pin == Pin && !p.Address.Equals(original.Address)))
                {
                    try
                    {
                        var tls = await Connect(peer, ct, false);
                        destination = peer;
                        return tls;
                    }
                    catch (Exception) when (!ct.IsCancellationRequested) { }
                }
            }
        }
        finally { refresh.Release(); }
        return await Connect(destination!, ct, testing);
    }

    static async Task BrowserDisabled(NetworkStream stream, CancellationToken ct)
    {
        // Consume the request headers so a normal GET gets an explanation
        // instead of an empty connection reset when sharing is disabled.
        byte[] buffer = new byte[16384];
        int count = 0;
        while (count < buffer.Length)
        {
            int n = await stream.ReadAsync(buffer.AsMemory(count), ct);
            if (n == 0) return;
            count += n;
            if (Encoding.ASCII.GetString(buffer, 0, count).Contains("\r\n\r\n")) break;
        }
        byte[] body = Encoding.UTF8.GetBytes("Máy chính chưa bật truy cập web cho địa chỉ này.\r\n" +
            "Trên Máy chính, chọn Đổi kết nối → Máy chính → Cho phép truy cập bằng trình duyệt rồi mở lại ứng dụng.");
        byte[] headers = Encoding.ASCII.GetBytes("HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\n" +
            $"Cache-Control: no-store\r\nConnection: close\r\nContent-Length: {body.Length}\r\n\r\n");
        await stream.WriteAsync(headers, ct);
        await stream.WriteAsync(body, ct);
    }

    async Task Handle(TcpClient incoming, CancellationToken ct)
    {
        IPAddress? counted = null;
        using (incoming)
        try
        {
            incoming.NoDelay = true;
            if (identity == null)
            {
                using var remote = await OpenRemote(ct);
                await Relay(incoming.GetStream(), remote, ct);
                return;
            }
            var ip = ((IPEndPoint)incoming.Client.RemoteEndPoint!).Address;
            var local = ((IPEndPoint)incoming.Client.LocalEndPoint!).Address;
            // With web sharing enabled, Server.exe owns port 3000 and passes
            // TLS only to the already reserved loopback socket.
            if (server?.TlsReceiver != null || testing)
            {
                if (!IPAddress.IsLoopback(local) || !IPAddress.IsLoopback(ip)) return;
            }
            else if (!Private(local) || !Private(ip)) return;
            counted = ip;
            if (open.AddOrUpdate(ip, 1, (_, n) => n + 1) > PerAddress) return;
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(6000);
            if (server?.TlsReceiver == null)
            {
                byte[] first = new byte[1];
                if (await incoming.Client.ReceiveAsync(first.AsMemory(), SocketFlags.Peek, timeout.Token) != 1) return;
                if (first[0] != 0x16)
                {
                    if (first[0] >= 'A' && first[0] <= 'Z')
                        await BrowserDisabled(incoming.GetStream(), timeout.Token);
                    return;
                }
            }
            using var secure = new SslStream(incoming.GetStream());
            await secure.AuthenticateAsServerAsync(new SslServerAuthenticationOptions {
                ServerCertificate = identity, ApplicationProtocols = new() { AppProtocol },
                EnabledSslProtocols = SslProtocols.Tls12 | SslProtocols.Tls13
            }, timeout.Token);
            if (!secure.NegotiatedApplicationProtocol.Equals(AppProtocol) || server?.Running == false) return;
            using var upstream = new TcpClient(new IPEndPoint(StationAddress(ip), 0)) { NoDelay = true };
            await upstream.ConnectAsync(Loop, backend, timeout.Token);
            await Relay(secure, upstream.GetStream(), ct);
        }
        catch (Exception ex) when (ex is IOException or OperationCanceledException or AuthenticationException or SocketException or ObjectDisposedException) { }
        finally
        {
            if (counted != null) open.AddOrUpdate(counted, 0, (_, n) => n - 1);
            capacity.Release();
        }
    }

    public void Dispose()
    {
        stop.Cancel();
        listener.Stop();
        discovery?.Dispose();
        identity?.Dispose();
    }

    static async Task BrowserSmokeTest(string? welcome)
    {
        const string origin = "http://127.0.0.1:3000";
        using var browser = new HttpClient(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false })
            { BaseAddress = new Uri(origin), Timeout = TimeSpan.FromSeconds(12) };
        string html = await browser.GetStringAsync("/");
        if (!html.Contains("id=\"login\"") || !(await browser.GetStringAsync("/app.js")).Contains("/api/login"))
            throw new IOException("Missing web login");
        using var spoof = new HttpRequestMessage(HttpMethod.Get, "/health");
        spoof.Headers.Host = "warehouse.invalid:3000";
        using var rejected = await browser.SendAsync(spoof);
        if (rejected.StatusCode != HttpStatusCode.Forbidden) throw new IOException("Unexpected Host accepted");

        async Task ExpectPost(string path, string json, string? source, HttpStatusCode status, string? name = null)
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, path) {
                Content = new StringContent(json, Encoding.UTF8, "application/json")
            };
            if (name != null) request.Headers.Host = name + ":3000";
            request.Headers.Add("X-LX02-Request", "1");
            if (source != null) request.Headers.Add("Origin", source);
            using var result = await browser.SendAsync(request);
            if (result.StatusCode != status) throw new IOException($"Browser test {path} returned {result.StatusCode}");
        }
        await ExpectPost("/api/logout", "{}", "http://127.0.0.1:3001", HttpStatusCode.Forbidden);
        await ExpectPost("/api/logout", "{}", null, HttpStatusCode.Forbidden);
        // The computer name works like the address, and only with its own origin.
        string named = HostNames().First();
        await ExpectPost("/api/logout", "{}", $"http://{named}:3000", HttpStatusCode.OK, named);
        await ExpectPost("/api/logout", "{}", origin, HttpStatusCode.Forbidden, named);
        await ExpectPost("/api/logout", "{}", $"http://{named}.invalid:3000", HttpStatusCode.Forbidden, named + ".invalid");
        // The smoke process owns a fresh disposable database. Never log the secret.
        var temp = System.Text.RegularExpressions.Regex.Match(welcome ?? "", @"\b[0-9a-f]{24}\b");
        if (!temp.Success) throw new IOException("Missing disposable login");
        await ExpectPost("/api/login", System.Text.Json.JsonSerializer.Serialize(new { id = "admin", password = temp.Value }),
            origin, HttpStatusCode.OK);
        using var account = System.Text.Json.JsonDocument.Parse(await browser.GetStringAsync("/api/me"));
        if (account.RootElement.GetProperty("id").GetString() != "admin") throw new IOException("Web session missing");
        await ExpectPost("/api/logout", "{}", origin, HttpStatusCode.OK);
        using var hidden = await browser.GetAsync("/desktop/lan-status");
        if (hidden.StatusCode != HttpStatusCode.NotFound) throw new IOException("LAN status must stay local");
        using var expired = await browser.GetAsync("/api/me");
        if (expired.StatusCode != HttpStatusCode.Unauthorized) throw new IOException("Web session not revoked");
    }

    internal static WarehouseLan LoopbackTestHost(LocalServer server) => new(null, null, true, server);

    internal static async Task SmokeTest(WarehouseLan host, string? welcome)
    {
        var subnet = new Subnet(IPAddress.Parse("192.168.5.2"), IPAddress.Parse("255.255.255.0"));
        if (!subnet.Contains(IPAddress.Parse("192.168.5.3")) || subnet.Contains(IPAddress.Parse("192.168.6.3")) ||
            subnet.Contains(Loop) || Private(IPAddress.Parse("8.8.8.8")) || subnet.Broadcast.ToString() != "192.168.5.255")
            throw new IOException("LAN subnet check failed");
        var sample = IPAddress.Parse("10.12.34.56");
        foreach (var text in new[] { "10.12.34.56", " 10.12.34.56:3000 ", "http://10.12.34.56:3000/" })
            if (!sample.Equals(DirectAddress(text))) throw new IOException("Direct address parsing failed");
        foreach (var text in new[] { "10.0.0.1:80", "8.8.8.8", "127.0.0.1", "10.1", "10.0.0.1/x", "user@10.0.0.1", "10.0.0.256" })
            if (DirectAddress(text) != null) throw new IOException("Accepted invalid IP");
        if (StationAddress(sample).ToString() != "127.12.34.56" || StationAddress(IPAddress.Parse("10.0.0.1")).Equals(Loop) ||
            !StationAddress(Loop).Equals(Loop)) throw new IOException("Station address mapping failed");
        // Windows must accept a mapped loopback source address.
        using (var mapped = new TcpClient(new IPEndPoint(StationAddress(sample), 0)))
            await mapped.ConnectAsync(Loop, new Uri(LocalServer.TestAddress).Port);
        if (host.BrowserAddress != "http://127.0.0.1:3000") throw new IOException("Missing browser URL");
        // An idle browser tab must not block other clients.
        using (var idle = new TcpClient(AddressFamily.InterNetwork))
        {
            await idle.ConnectAsync(Loop, TransportPort);
            await BrowserSmokeTest(welcome);
        }
        using (var local = new HttpClient(new HttpClientHandler { UseProxy = false }))
        {
            string stats = await local.GetStringAsync(new Uri(new Uri(LocalServer.TestAddress), "/desktop/lan-status"));
            if (!stats.Contains("\"web\":0") || !stats.Contains("\"tcp\":0"))
                throw new IOException("Local traffic was counted as a workstation");
        }
        var config = new Target(host.Pin, sample);
        if (Target.Read(config.Setting) != config || Target.Read("lan|" + host.Pin)?.Saved != host.Pin ||
            Target.Read("lan||10.12.34.56")?.Address?.Equals(sample) != true || Target.Read("lan|bad|10.12.34.56") != null ||
            (await DirectPeer(sample, host.Pin)).Port != 3000)
            throw new IOException("Direct configuration failed");
        int udpPort = ((IPEndPoint)host.discovery!.Client.LocalEndPoint!).Port;
        var found = await Query(null, udpPort, CancellationToken.None);
        if (found.Count != 1 || found[0].Pin != host.Pin) throw new IOException("LAN discovery failed");
        var stale = new UdpReceiveResult(Encoding.ASCII.GetBytes("old " + host.Pin + " PC"), new IPEndPoint(Loop, udpPort));
        if (Parse(stale, "new", udpPort) != null || Parse(stale, "old", 0) != null)
            throw new IOException("Accepted an unrelated discovery response");
        // Exercise the direct path with UDP deliberately shut down.
        host.discovery.Dispose();
        var peer = await DirectPeer(Loop, null, test: true);
        if (!peer.Direct || peer.Port != 3000 || host.Port == 3000 || host.server?.WebPort != 3000 || peer.Pin != host.Pin) throw new IOException("Direct host lookup failed");
        using var station = new WarehouseLan(peer, null, true);
        using var http = new System.Net.Http.HttpClient(new System.Net.Http.HttpClientHandler { UseProxy = false })
            { Timeout = TimeSpan.FromSeconds(12) };
        string body = await http.GetStringAsync($"http://127.0.0.1:{station.Port}/health");
        using var resumed = new WarehouseLan(await DirectPeer(Loop, config.Saved, test: true), null, true);
        if (body != await http.GetStringAsync($"http://127.0.0.1:{resumed.Port}/health"))
            throw new IOException("Reopening the saved host failed");
        if (!body.Contains("version")) throw new IOException("LAN health failed");
        try
        {
            using var invalid = await Connect(peer with { Pin = new string('0', 64) }, CancellationToken.None, true);
            throw new IOException("Accepted a mismatched host");
        }
        catch (AuthenticationException) { }
    }
}
