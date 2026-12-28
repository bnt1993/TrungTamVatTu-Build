using System.Diagnostics;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace InventoryDesktop;

internal static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        bool test = args.Contains("--smoke-test");
        string home = test
            ? Environment.GetEnvironmentVariable("INVENTORY_TEST_HOME") ?? Path.Combine(Path.GetTempPath(), "InventorySmoke")
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BNT Works", "TrungTamVatTu");
        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        if (args.Length==2 && args[0]=="--approve-warehouse")
            return RecoveryApproval.Confirm(args[1]);
        using var mutex = new Mutex(true, @"Local\BNTWorks.Inventory.34" + (test ? ".Test" : ""), out bool first);
        using var signal = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\BNTWorks.Inventory.Open" + (test ? ".Test" : ""));
        if (!first)
        {
            if (!test) signal.Set();
            return 2;
        }
        try
        {
            Directory.CreateDirectory(home);
            WarehouseSecurity.Protect(home);
            using var window = new InventoryWindow(home, test, signal);
            Application.Run(window);
            return window.Result;
        }
        catch (Exception ex)
        {
            if (test) Console.Error.WriteLine(ex.GetType().Name);
            else MessageBox.Show(ex.Message, "Không thể khởi động", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}

internal sealed class LocalServer : IDisposable
{
    public const string Address = "http://127.0.0.1:31734/";
    public const string TestAddress = "http://127.0.0.1:38199/";
    private Process? process;
    public int WebPort { get; private set; }
    public System.Net.Sockets.TcpListener? TlsReceiver { get; private set; }
    public bool Running => process is { HasExited: false };

    public async Task<string?> StartAsync(string home, string profileRoot, string? secureOrigin, bool smoke = false, bool browser = false)
    {
        using var source = Assembly.GetExecutingAssembly().GetManifestResourceStream("Inventory.Server.exe")
            ?? throw new IOException("Không tìm thấy máy chủ trong gói Desktop.");
        string bin = Path.Combine(profileRoot, "bin");
        Directory.CreateDirectory(bin);
        string file = Path.Combine(bin, "TrungTamVatTu.Server.exe");
        byte[] expected = await SHA256.HashDataAsync(source);
        bool update = true;
        if (File.Exists(file))
        {
            using var current = File.OpenRead(file);
            byte[] installed = await SHA256.HashDataAsync(current);
            update = !expected.SequenceEqual(installed);
        }
        if (update)
        {
            string staging = file + "." + Guid.NewGuid().ToString("N");
            try
            {
                source.Position = 0;
                using (var output = new FileStream(staging, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                    await source.CopyToAsync(output);
                File.Move(staging, file, true);
            }
            finally { File.Delete(staging); }
        }
        var start = new ProcessStartInfo(file, secureOrigin != null ? "--desktop-host" : smoke ? "--desktop-test" : "--desktop")
        {
            UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = profileRoot,
            RedirectStandardOutput = true, StandardOutputEncoding = Encoding.UTF8, RedirectStandardInput = true
        };
        foreach (string key in new[] { "HOST", "PORT", "TRUST_PROXY", "COOKIE_SECURE", "WEB_PUSH_KEY_FILE", "BNT_LAN_NAMES" })
            start.Environment.Remove(key);
        if (secureOrigin != null)
        {
            string keyFile = Path.Combine(home, "push-private.key");
            if (!File.Exists(keyFile))
            {
                var generate = new ProcessStartInfo(file) { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = profileRoot };
                generate.ArgumentList.Add("--generate-web-push-key");
                generate.ArgumentList.Add(keyFile);
                using var keygen = Process.Start(generate) ?? throw new IOException("Không thể tạo khóa Web Push.");
                await keygen.WaitForExitAsync();
                if (keygen.ExitCode != 0) throw new IOException("Không ghi được khóa Web Push.");
            }
            start.Environment["APP_ORIGIN"] = secureOrigin;
            start.Environment["COOKIE_SECURE"] = "1";
            start.Environment["TRUST_PROXY"] = "1";
            start.Environment["WEB_PUSH_KEY_FILE"] = keyFile;
        }
        else start.Environment["APP_ORIGIN"] = (smoke ? TestAddress : Address).TrimEnd('/');
        WebPort = 0;
        if (browser && secureOrigin == null)
        {
            // Keep the encrypted desktop endpoint private. Reserve its port
            // before the server starts so no other process can claim it.
            TlsReceiver = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, 0)
                { ExclusiveAddressUse = true };
            TlsReceiver.Start();
            int port = ((System.Net.IPEndPoint)TlsReceiver.LocalEndpoint).Port;
            start.Arguments += " --lan-browser " + port;
            start.Environment["BNT_LAN_NAMES"] = string.Join(',', WarehouseLan.HostNames());
        }
        start.Environment["DB_FILE"] = Path.Combine(home, "data.db");
        process = Process.Start(start) ?? throw new IOException("Không chạy được máy chủ cục bộ.");
        string? welcome = null;
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        while (await process.StandardOutput.ReadLineAsync(timeout.Token) is string line)
        {
            if (line.Contains("ID: admin")) welcome = line;
            if (line == "DESKTOP_WEB_BIND_FAILED")
                throw new IOException("Không mở được TCP 3000 trên Máy chính. Hãy dừng bản cũ ở khay hệ thống hoặc kiểm tra ứng dụng đang giữ cổng này.");
            const string webPrefix = "DESKTOP_WEB_PORT ";
            if (line.StartsWith(webPrefix, StringComparison.Ordinal) &&
                int.TryParse(line[webPrefix.Length..], out int webPort) && webPort is > 0 and <= 65535)
                WebPort = webPort;
            if (line == "DESKTOP_READY") return welcome;
        }
        throw new IOException("Không thể mở kho cục bộ. Kiểm tra cổng " + (secureOrigin != null ? "3000" : smoke ? "38199" : "31734") + " và quyền ghi tại " + home);
    }

    public async Task StopForMoveAsync()
    {
        var current = process ?? throw new IOException("Máy chủ chưa chạy.");
        TlsReceiver?.Stop();
        current.StandardInput.Close();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(90));
        await current.WaitForExitAsync(timeout.Token);
        if (current.ExitCode != 0) throw new IOException("Máy chủ không dừng bình thường.");
        current.Dispose();
        process = null;
    }

    public void Dispose()
    {
        TlsReceiver?.Stop();
        if (process == null) return;
        try
        {
            process.StandardInput.Close();
            if (!process.WaitForExit(10000)) process.Kill();
        }
        catch (InvalidOperationException) { }
        finally { process.Dispose(); process = null; }
    }
}

internal sealed partial class InventoryWindow : Form
{
    string home;
    readonly string profileRoot;
    readonly bool test;
    readonly string config;
    readonly LocalServer server = new();
    readonly WebView2 view = new() { Dock = DockStyle.Fill };
    readonly ToolStripLabel status = new("Đang khởi động…");
    readonly ToolStripButton settings = new("Đổi kết nối");
    readonly ToolStripButton network = new("Kiểm tra LAN") { Visible = false };
    readonly ToolStripButton reload = new("Tải lại");
    RequestPreview? preview;
    readonly System.Windows.Forms.Timer checkInbox = new() { Interval = 10000 };
    bool checkingInbox;
    int playingChime;

    // WebView2 can suspend Web Audio when minimized. Play the same four
    // notes on a worker thread and keep the stream alive through playback.
    void PlayRequestChime()
    {
        if (Interlocked.Exchange(ref playingChime, 1) != 0) return;
        _ = Task.Run(() =>
        {
            try
            {
                const int rate = 22050, samples = rate * 2, bytes = samples * 2;
                using var stream = new MemoryStream(44 + bytes);
                using var wav = new BinaryWriter(stream, Encoding.ASCII, true);
                wav.Write("RIFF"u8); wav.Write(36 + bytes); wav.Write("WAVEfmt "u8);
                wav.Write(16); wav.Write((short)1); wav.Write((short)1);
                wav.Write(rate); wav.Write(rate * 2); wav.Write((short)2); wav.Write((short)16);
                wav.Write("data"u8); wav.Write(bytes);
                var pcm = new short[samples];
                foreach (var (offset, hz) in new[] { (0.0, 659), (0.4, 880), (1.1, 659), (1.5, 988) })
                {
                    for (int i = 0; i < rate * 0.39; i++)
                    {
                        double t = (double)i / rate;
                        double envelope = Math.Min(1, t / 0.018) * Math.Min(1, (0.39 - t) / 0.17);
                        pcm[(int)(offset * rate) + i] = (short)(19000 * envelope * Math.Sin(2 * Math.PI * hz * t));
                    }
                }
                foreach (short sample in pcm) wav.Write(sample);
                wav.Flush();
                stream.Position = 0;
                using var player = new System.Media.SoundPlayer(stream);
                player.PlaySync();
            }
            catch (Exception ex) when (ex is InvalidOperationException or IOException or TimeoutException or System.ComponentModel.Win32Exception)
            {
                System.Media.SystemSounds.Exclamation.Play();
            }
            finally { Interlocked.Exchange(ref playingChime, 0); }
        });
    }

    void ConnectInbox(CoreWebView2 core, Uri serverUrl, bool local)
    {
        preview = new RequestPreview(() =>
        {
            RestoreWindow();
            core.PostWebMessageAsString("open-inbox");
        });
        core.NavigationStarting += (_, _) => preview.Dismiss();
        Activated += (_, _) => preview.Dismiss();
        core.WebMessageReceived += (_, e) =>
        {
            if (stopping || !Uri.TryCreate(e.Source, UriKind.Absolute, out var source) ||
                source.GetLeftPart(UriPartial.Authority) != serverUrl.GetLeftPart(UriPartial.Authority)) return;
            string message;
            try { message = e.TryGetWebMessageAsString(); }
            catch (ArgumentException) { return; }
            if (message == "choose-data-folder" && local && !choosingPhotoFolder && !choosingData)
            {
                choosingData = true;
                BeginInvoke(new Action(async () => await ChooseDataFolderAsync(core, serverUrl)));
                return;
            }
            if (message == "choose-photo-folder" && local && !choosingPhotoFolder && !choosingData)
            {
                choosingPhotoFolder = true;
                BeginInvoke(new Action(async () => await SelectFolderAsync(core, serverUrl, false)));
                return;
            }
            if (message == "choose-import-folder" && local && !choosingPhotoFolder && !choosingData)
            {
                choosingPhotoFolder = true;
                BeginInvoke(new Action(async () => await SelectFolderAsync(core, serverUrl, true)));
                return;
            }
            if (message == "clear-import-folder" && local && !choosingPhotoFolder && !choosingData)
            {
                choosingPhotoFolder = true;
                BeginInvoke(new Action(async () => await ClearImportFolderAsync(core, serverUrl)));
                return;
            }
            if (message == "end-inbox") { preview.Dismiss(); return; }
            bool fresh = message.StartsWith("new-request:", StringComparison.Ordinal);
            if ((!fresh && !message.StartsWith("refresh-list:", StringComparison.Ordinal)) || message.Length > 65536) return;
            RequestPreview.Payload? queue;
            try { queue = System.Text.Json.JsonSerializer.Deserialize<RequestPreview.Payload>(message[(fresh ? 12 : 13)..]); }
            catch (System.Text.Json.JsonException)
            {
                if (!fresh || message.Length > 512 || message[12..].TrimStart().StartsWith("{")) return;
                queue = new RequestPreview.Payload("Yêu cầu mới · Cần cập nhật máy chủ",
                    new[] { new[] { "—", message[12..], "—", "—", "—" } });
            }
            if (queue?.items == null || queue.items.Length > 10 || queue.items.Any(row => row == null || row.Length != 5)) return;
            if (fresh) PlayRequestChime();
            if (Visible && WindowState != FormWindowState.Minimized && ContainsFocus) return;
            preview.Present(queue, fresh);
        };
        // A native timer keeps the summary check independent of throttled web timers.
        checkInbox.Tick += async (_, _) =>
        {
            if (stopping || checkingInbox || (Visible && ContainsFocus && WindowState != FormWindowState.Minimized)) return;
            checkingInbox = true;
            try { await core.ExecuteScriptAsync("window.checkWarehouseInbox?.()"); }
            catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException) { }
            finally { checkingInbox = false; }
        };
        checkInbox.Start();
    }

    bool choosingPhotoFolder;
    static async Task<string> AdminSession(CoreWebView2 core, Uri serverUrl, bool global = false)
    {
        var endpoint = new Uri(serverUrl, "/api/me");
        var cookies = await core.CookieManager.GetCookiesAsync(endpoint.AbsoluteUri);
        var sid = cookies.FirstOrDefault(c => c.Name == "sid")?.Value;
        if (sid == null || sid.Length != 64 || !sid.All(Uri.IsHexDigit)) throw new UnauthorizedAccessException();
        using var client = new System.Net.Http.HttpClient(new System.Net.Http.HttpClientHandler
        {
            AllowAutoRedirect = false, UseCookies = false, UseProxy = false
        }) { Timeout = TimeSpan.FromSeconds(6) };
        client.DefaultRequestHeaders.Add("Cookie", "sid=" + sid);
        using var user = System.Text.Json.JsonDocument.Parse(await client.GetStringAsync(endpoint));
        if (user.RootElement.GetProperty("role").GetString() != "admin" ||
            (global && !string.IsNullOrEmpty(user.RootElement.GetProperty("scope").GetString())) ||
            user.RootElement.GetProperty("must").GetInt32() != 0) throw new UnauthorizedAccessException();
        return sid;
    }

    async Task ClearImportFolderAsync(CoreWebView2 core, Uri serverUrl)
    {
        string result = "cleared";
        try
        {
            await AdminSession(core, serverUrl, true);
            File.Delete(Path.Combine(home, "import-folder.txt"));
        }
        catch (UnauthorizedAccessException) { result = "denied"; }
        catch (Exception) { result = "failed"; }
        finally
        {
            choosingPhotoFolder = false;
            if (!stopping && !IsDisposed && !view.IsDisposed)
                core.PostWebMessageAsString("import-folder:" + result);
        }
    }

    // Photos can be set by any administrator. The LX02 folder changes stock
    // for the whole warehouse, so it needs an administrator without a scope.
    async Task SelectFolderAsync(CoreWebView2 core, Uri serverUrl, bool imports)
    {
        string result = "cancelled";
        try
        {
            string current = await AdminSession(core, serverUrl, imports);
            using var picker = new FolderBrowserDialog {
                Description = imports ? "Chọn thư mục chứa file LX02 xuất từ SAP" : "Chọn thư mục ảnh theo mã SAP dùng chung cho các máy trạm",
                UseDescriptionForTitle = true
            };
            if (picker.ShowDialog(this) != DialogResult.OK) return;
            string selected = picker.SelectedPath;
            if (!Path.IsPathFullyQualified(selected)) throw new IOException();
            await Task.Run(() => Directory.EnumerateFileSystemEntries(selected).FirstOrDefault());
            if (current != await AdminSession(core, serverUrl, imports)) throw new UnauthorizedAccessException();
            string file = Path.Combine(home, imports ? "import-folder.txt" : "photo-folder.txt");
            string part = file + "." + Guid.NewGuid().ToString("N");
            try
            {
                File.WriteAllText(part, selected);
                File.Move(part, file, true);
            }
            finally { File.Delete(part); }
            result = "saved";
        }
        catch (UnauthorizedAccessException) { result = "denied"; }
        catch (Exception) { result = "failed"; }
        finally
        {
            choosingPhotoFolder = false;
            if (!stopping && !IsDisposed && !view.IsDisposed)
                core.PostWebMessageAsString((imports ? "import-folder:" : "photo-folder:") + result);
        }
    }

    public int Result { get; private set; }

    public InventoryWindow(string directory, bool smoke, EventWaitHandle openSignal)
    {
        signal = openSignal;
        activate.Tick += (_, _) => { if (signal.WaitOne(0) && Enabled) RestoreWindow(); };
        activate.Start();
        profileRoot = home = directory;
        test = smoke;
        Result = test ? 1 : 0;
        config = Path.Combine(home, "connection.txt");
        Text = "Trung tâm Vật tư  ·  BNT Works  ·  V4.1.0";
        Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        MinimumSize = new Size(740, 540);
        Size = new Size(1280, 840);
        StartPosition = FormStartPosition.CenterScreen;
        WindowState = FormWindowState.Maximized;
        var bar = new ToolStrip { GripStyle = ToolStripGripStyle.Hidden, Padding = new Padding(10, 5, 10, 5) };
        settings.Alignment = reload.Alignment = ToolStripItemAlignment.Right;
        network.Click += async (_, _) => await DiagnoseLan();
        var updates = new ToolStripButton("Cập nhật");
        updates.Alignment = backups.Alignment = ToolStripItemAlignment.Right;
        updates.Click += (_, _) => CheckUpdate();
        backups.Click += (_, _) => ManageBackups();
        recovery.Click += (_, _) => ManageRecovery();
        bar.Items.AddRange(new ToolStripItem[] { status, network, settings, reload, updates, backups, recovery });
        Controls.Add(view);
        Controls.Add(bar);
        settings.Enabled = reload.Enabled = false;
        settings.Click += (_, _) =>
        {
            if (ChooseConnection())
            {
                stopping = true;
                MessageBox.Show(this, "Mở lại ứng dụng để dùng kết nối mới.", "Đã lưu kết nối");
                Close();
            }
        };
        reload.Click += (_, _) => view.Reload();
        Shown += async (_, _) => await InitializeAsync();
        FormClosing += (_, e) => { if (movingData || recovering) e.Cancel = true; };
        FormClosed += (_, _) => { checkInbox.Dispose(); preview?.Dispose(); StopTray(); view.Dispose(); lan?.Dispose(); server.Dispose(); serverOwner?.Dispose(); };
    }

    static bool WarehouseUrl(string? value) =>
        Uri.TryCreate(value, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps &&
        uri.UserInfo == "" && uri.AbsolutePath == "/" && uri.Query == "" && uri.Fragment == "" && uri.Host != "";

    // Old "host" profiles were local only. Enable a LAN listener only after
    // the operator selects and confirms sharing in the connection dialog.
    const string LanHost = "host-lan";
    const string BrowserHost = "host-lan-web";
    WarehouseLan? lan;
    string LanInfo => secureOrigin ?? lan?.Description ?? "Chưa chia sẻ LAN. Chọn Đổi kết nối → Máy chính, để trống địa chỉ và mở lại ứng dụng.";

    static string DirectFailure(Exception ex, bool paired)
    {
        return ex switch
        {
            System.Net.Sockets.SocketException { SocketErrorCode: System.Net.Sockets.SocketError.ConnectionRefused } =>
                "Máy đích từ chối kết nối. Kiểm tra Máy chính đã mở chia sẻ LAN bằng bản mới và cổng 3000 không bị ứng dụng khác chiếm.",
            System.Net.Sockets.SocketException { SocketErrorCode: System.Net.Sockets.SocketError.NetworkUnreachable or System.Net.Sockets.SocketError.HostUnreachable } =>
                "Không có đường mạng tới IP này. Kiểm tra IP Máy chính và kết nối mạng nội bộ.",
            OperationCanceledException => "Quá thời gian chờ. Kiểm tra IP, đường mạng và quyền truy cập TCP 3000 trên Máy chính.",
            System.Security.Authentication.AuthenticationException when paired =>
                "Không xác thực được Máy chính đã lưu. Kiểm tra IP và mã trên Máy chính. Chỉ chọn lại máy khi đã xác minh thay đổi.",
            System.Security.Authentication.AuthenticationException =>
                "Không xác thực được máy chủ. Hãy dùng cùng bản ứng dụng và kiểm tra đồng hồ trên hai máy.",
            _ => "Không kết nối được. Kiểm tra Máy chính đang chạy và mạng cho phép TCP 3000.\n" + ex.Message
        };
    }

    async Task<string?> ConnectLan(WarehouseLan.Target target)
    {
        while (!IsDisposed)
        {
            string? saved = target.Saved;
            bool direct = target.Address != null;
            string endpoint = $"{target.Address}:{WarehouseLan.TransportPort}";
            WarehouseLan.Peer[] matches = Array.Empty<WarehouseLan.Peer>();
            string problem;
            if (target.Address is { } ip)
            {
                status.Text = $"Đang kết nối {endpoint}…";
                try
                {
                    var peer = await WarehouseLan.DirectPeer(ip, saved);
                    await WarehouseLan.Verify(peer);
                    matches = new[] { peer };
                    problem = "Chưa xác nhận Máy chính.";
                }
                catch (Exception ex) { problem = DirectFailure(ex, saved != null); }
            }
            else
            {
                status.Text = "Đang tìm Máy chính trong mạng LAN…";
                var peers = await WarehouseLan.Discover(CancellationToken.None);
                matches = peers.Where(p => saved == null || p.Pin == saved).ToArray();
                problem = matches.Length > 0 ? "Chưa kết nối được với Máy chính đã chọn." :
                    saved != null ? "Không tìm thấy Máy chính đã lưu." : "Chưa tìm thấy Máy chính trong mạng LAN.";
                problem += "\nNếu mạng chặn tự tìm, chọn Hủy rồi nhập IP Máy chính. Hai máy cần cùng bản mới.";
            }
            if (IsDisposed) return null;
            foreach (var peer in matches)
            {
                if (saved == null)
                {
                    string name = direct ? endpoint : $"{peer.Name}  ({peer.Address}:3000)";
                    string question = $"Máy chính  {name}\nMã đối chiếu  {WarehouseLan.Code(peer.Pin)}\n\n" +
                        "Đối chiếu với mã trên thanh trên cùng của Máy chính. Chỉ chọn Yes khi mã trùng khớp." +
                        (direct ? "" : "\nNo để xem máy khác. Cancel để dừng.");
                    var answer = MessageBox.Show(this, question, "Xác nhận Máy chính",
                        direct ? MessageBoxButtons.YesNo : MessageBoxButtons.YesNoCancel,
                        MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
                    if (answer == DialogResult.Cancel) return null;
                    if (answer != DialogResult.Yes) continue;
                }
                if (!direct)
                {
                    try { await WarehouseLan.Verify(peer); }
                    catch (Exception) { continue; }
                }
                if (IsDisposed) return null;
                try { lan = WarehouseLan.Station(peer); }
                catch (System.Net.Sockets.SocketException)
                {
                    throw new IOException("Cổng nội bộ 31734 đang được dùng. Kiểm tra ứng dụng kho ở phiên Windows khác.");
                }
                string choice = (target with { Saved = peer.Pin }).Setting;
                if (File.ReadAllText(config).Trim() != choice) File.WriteAllText(config, choice);
                status.Text = $"Máy trạm · {peer.Address}:3000 · {WarehouseLan.Code(peer.Pin)}";
                // Keep the same WebView profile when only the route/IP changes.
                return "lan|" + peer.Pin;
            }
            string hint = direct ? $"{endpoint}\n{problem}\nChọn Hủy để đổi IP." : problem;
            if (MessageBox.Show(this, hint, "Kết nối kho", MessageBoxButtons.RetryCancel, MessageBoxIcon.Information) == DialogResult.Cancel)
            {
                if (!ChooseConnection()) return null;
                var next = WarehouseLan.Target.Read(File.ReadAllText(config).Trim());
                if (next == null)
                {
                    MessageBox.Show(this, "Mở lại ứng dụng để dùng chế độ mới.", "Đã lưu kết nối");
                    return null;
                }
                target = next;
            }
        }
        return null;
    }

    const string SharedHostPrefix = "host|";
    static bool IsHost(string value) => value == "host" || value == LanHost || value == BrowserHost || value.StartsWith(SharedHostPrefix, StringComparison.Ordinal);
    static string? SharedOrigin(string value)
    {
        if (!value.StartsWith(SharedHostPrefix, StringComparison.Ordinal)) return null;
        string address = value[SharedHostPrefix.Length..];
        if (!WarehouseUrl(address)) throw new IOException("Địa chỉ chia sẻ kho không hợp lệ. Hãy kiểm tra lại kết nối.");
        return new Uri(address).GetLeftPart(UriPartial.Authority);
    }

    bool ChooseConnection()
    {
        using var box = new Form
        {
            Text = "Kết nối kho vật tư · V4.1.0", Font = new Font("Segoe UI", 10),
            ClientSize = new Size(568, 534), AutoScroll = true, StartPosition = FormStartPosition.CenterParent,
            FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false
        };
        string old = File.Exists(config) ? File.ReadAllText(config).Trim() : "";
        bool wasRemote = old != "local" && !IsHost(old);
        RadioButton Mode(string label, int y, bool selected) => new RadioButton {
            Text = label, Left = 20, Top = y, Width = 520, Checked = selected, Height = 28
        };
        Label Help(string text, int y, int height) => new Label { Text = text, Left = 42, Top = y, Width = 500, Height = height };
        var remote = Mode("Máy trạm · Kết nối kho hiện có", 12, wasRemote);
        var previous = WarehouseLan.Target.Read(old);
        var address = new TextBox { Left = 42, Top = 48, Width = 498,
            Text = wasRemote && WarehouseUrl(old) ? old : previous?.Address?.ToString() ?? "",
            PlaceholderText = "IP Máy chính, ví dụ 192.168.1.20" };
        var hint = Help("Tự dùng cổng 3000. Để trống để tự tìm, hoặc nhập HTTPS.", 82, 28);
        var forget = new CheckBox { Left = 42, Top = 106, Width = 500, Height = 27, Visible = previous?.Saved != null,
            Text = previous?.Saved is { } pin ? "Chọn lại Máy chính (đã lưu mã " + WarehouseLan.Code(pin) + ")" : "" };
        var host = Mode("Máy chính · Chia sẻ kho qua LAN và sao lưu", 136, IsHost(old));
        var shareAddress = new TextBox {
            Left = 42, Top = 167, Width = 498,
            Text = old.StartsWith(SharedHostPrefix, StringComparison.Ordinal) ? old[SharedHostPrefix.Length..] : "",
            PlaceholderText = "Để trống để chia sẻ qua IP máy này, cổng 3000"
        };
        var browser = new CheckBox { Left = 42, Top = 201, Width = 505, Height = 35,
            Text = "Cho phép truy cập bằng trình duyệt (HTTP nội bộ)",
            Checked = old == BrowserHost };
        var auto = new CheckBox { Left = 42, Top = 239, Width = 500, Height = 30, Text = "Chạy nền khi đăng nhập Windows", Checked = !File.Exists(Path.Combine(profileRoot,"manual-start")) };
        var path = new TextBox { Left = 42, Top = 309, Width = 395, Text = CustomBackupFolder, PlaceholderText = "Mặc định lưu trong thư mục kho / SaoLuu" };
        var choose = new Button { Left = 444, Top = 305, Width = 96, Height = 33, Text = "Chọn…" };
        var local = Mode("Chạy riêng trên máy này", 358, old == "local");
        var info = Help("Mở cùng kho trên ổ đĩa máy này, không chia sẻ mạng. Mỗi máy chỉ cần một phiên chạy kho.", 395, 65);
        var ok = new Button { Text = "Tiếp tục", Left = 399, Top = 471, Width = 142, Height = 40 };
        box.Controls.AddRange(new Control[] { remote,address,hint,forget,host,shareAddress,browser,auto,Help("Thư mục sao lưu mỗi 24 giờ · có thể nhập đường dẫn mạng",275,30),path,choose,local,info,ok });
        box.AcceptButton = ok;
        void Toggle()
        {
            address.Enabled = forget.Enabled = remote.Checked;
            browser.Enabled = host.Checked && string.IsNullOrWhiteSpace(shareAddress.Text);
            shareAddress.Enabled = auto.Enabled = path.Enabled = choose.Enabled = host.Checked;
        }
        Toggle();
        remote.CheckedChanged += (_, _) => Toggle();
        host.CheckedChanged += (_, _) => Toggle();
        shareAddress.TextChanged += (_, _) => Toggle();
        choose.Click += (_, _) =>
        {
            using var picker = new FolderBrowserDialog { Description = "Chọn thư mục sao lưu được phân quyền", UseDescriptionForTitle = true };
            if (picker.ShowDialog(box) == DialogResult.OK) path.Text = picker.SelectedPath;
        };
        ok.Click += (_, _) =>
        {
            string choice = host.Checked ? LanHost : "local";
            if (remote.Checked)
            {
                string input = address.Text.Trim();
                var ip = WarehouseLan.DirectAddress(input);
                if (input.Length == 0 || ip != null)
                    choice = new WarehouseLan.Target(forget.Checked ? null : previous?.Saved, ip).Setting;
                else if (WarehouseUrl(input)) choice = new Uri(input).AbsoluteUri;
                else
                {
                    MessageBox.Show(box, "Nhập IPv4 nội bộ của Máy chính, ví dụ 192.168.1.20 hoặc 192.168.1.20:3000. Nếu dùng proxy, nhập địa chỉ HTTPS.");
                    return;
                }
            }
            try
            {
                if (host.Checked)
                {
                    string shared = shareAddress.Text.Trim();
                    if (shared.Length > 0)
                    {
                        if (!WarehouseUrl(shared))
                        {
                            MessageBox.Show(box, "Nhập địa chỉ gốc HTTPS của kho hoặc để trống để tự nhận IP LAN.");
                            return;
                        }
                        choice = SharedHostPrefix + new Uri(shared).GetLeftPart(UriPartial.Authority);
                    }
                    else if (browser.Checked) choice = BrowserHost;
                    string folder = path.Text.Trim();
                    if (folder.Length > 0 && !Path.IsPathFullyQualified(folder)) { MessageBox.Show(box,"Nhập đường dẫn thư mục sao lưu đầy đủ."); return; }
                    string notice = choice == BrowserHost
                        ? "Cho phép trình duyệt mở kho qua HTTP trên cổng 3000?\n\nHTTP không mã hóa mật khẩu, phiên đăng nhập và dữ liệu. Chỉ bật trên mạng nội bộ tin cậy được công ty cho phép. Máy trạm dùng EXE vẫn kết nối mã hóa."
                        : "Máy này sẽ chia sẻ kho cho máy trạm. Chỉ bật trên mạng nội bộ tin cậy và giới hạn quyền đọc bản sao lưu. Tiếp tục?";
                    if (MessageBox.Show(box, notice, "Máy chính", MessageBoxButtons.YesNo,
                        choice == BrowserHost ? MessageBoxIcon.Warning : MessageBoxIcon.Question,
                        MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
                    if (folder.Length > 0) Directory.CreateDirectory(folder);
                    if (folder != CustomBackupFolder) File.Delete(Path.Combine(home, "last-backup.txt"));
                    File.WriteAllText(BackupFile, folder);
                    string manual = Path.Combine(profileRoot,"manual-start");
                    if (auto.Checked) File.Delete(manual); else File.WriteAllText(manual,"1");
                }
                if (host.Checked || IsHost(old)) WarehouseHost.SetStartup(host.Checked && auto.Checked);
                File.WriteAllText(config, choice);
                box.DialogResult = DialogResult.OK;
            }
            catch (Exception ex) { MessageBox.Show(box, ex.Message); }
        };
        return box.ShowDialog(this) == DialogResult.OK;
    }

    async Task InitializeAsync()
    {
        try
        {
            bool background = !test && Environment.GetCommandLineArgs().Contains("--background");
            if (background && (!File.Exists(config) || !IsHost(File.ReadAllText(config).Trim()))) { Close(); return; }
            if (background) Hide();
            if (!test && !File.Exists(config) && !ChooseConnection()) { Close(); return; }
            string target = test ? (Environment.GetEnvironmentVariable("INVENTORY_TEST_HOST")=="1" ? "host" : "local") : File.ReadAllText(config).Trim();
            bool host=IsHost(target);
            bool local = target == "local" || host;
            var route = WarehouseLan.Target.Read(target);
            bool station = route != null;
            if (!local && !station && !WarehouseUrl(target))
                throw new IOException("Hãy chọn Máy trạm rồi nhập IP Máy chính, hoặc nhập HTTPS do IT cấp.");
            secureOrigin = SharedOrigin(target);
            if (local && !test)
            {
                try { ClaimServer(); }
                catch (IOException) when (background) { Close(); return; }
                string? selected = ResolveDataFolder();
                if (selected == null) { Close(); return; }
                home = selected;
            }
            if (station)
            {
                string? choice = await ConnectLan(route!);
                if (choice == null) { Close(); return; }
                target = choice;
            }
            var url = new Uri(secureOrigin ?? (local || station ? (test ? LocalServer.TestAddress : LocalServer.Address) : target));
            if (url.Scheme != "http" && url.Scheme != "https") throw new IOException("Địa chỉ máy chủ không hợp lệ.");
            if (!station) status.Text = host ? "Máy chính · "+(secureOrigin ?? "Đổi kết nối để bật LAN") : local ? "Kho cục bộ" : "Máy chủ · " + url.Authority;
            string profile = Path.Combine(profileRoot, "WebView2", Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(station ? target : url.AbsoluteUri)))[..16]);
            var env = await CoreWebView2Environment.CreateAsync(null, profile);
            await view.EnsureCoreWebView2Async(env);
            string? welcome = null;
            if (local)
            {
                bool fresh = !WarehouseStorage.CheckDatabaseFiles(home);
                if (fresh) WarehouseSecurity.Protect(home);
                if (secureOrigin != null) WarehouseSecurity.CheckPushKey(home);
                welcome = await server.StartAsync(home, profileRoot, secureOrigin, test, target == BrowserHost || (host && test));
                if (test && fresh != (welcome != null)) throw new IOException("Unexpected initial account state.");
                if (welcome != null && !test)
                {
                    MessageBox.Show(this, welcome + "\n\nLưu mật khẩu trước khi đóng hộp thoại. Nhấn Ctrl+C để sao chép thông báo.", "Tài khoản quản trị kho cục bộ");
                    if (fresh) WarehouseStorage.Publish(WarehouseStorage.LocationFile, home, false);
                }
            }
            if ((target == LanHost || target == BrowserHost) && !test)
            {
                try
                {
                    lan = WarehouseLan.Host(profileRoot, server);
                    RefreshLanLabel();
                    lanRefresh.Tick += (_, _) => RefreshLanLabel();
                    lanRefresh.Start();
                    status.Click += (_, _) => MessageBox.Show(this, LanInfo, "Địa chỉ cho máy trạm");
                }
                catch (Exception ex)
                {
                    status.Text = server.WebPort > 0 ? "Máy chính · Web đang bật · EXE chưa kết nối" : "Máy chính · Chưa chia sẻ LAN";
                    MessageBox.Show(this, "Không bật được kết nối EXE cho máy trạm. Kiểm tra cổng TCP 3000 và kho chứng chỉ cá nhân Windows.\n" + ex.Message, "Chia sẻ LAN");
                }
            }
            if (host && test)
            {
                lan = WarehouseLan.LoopbackTestHost(server);
                await WarehouseLan.SmokeTest(lan, welcome);
                // Exercise the web entry point in the same WebView2 engine used
                // by the desktop login screen, on an isolated loopback host.
                url = new Uri(lan.BrowserAddress);
                string snapshot = await WarehouseHost.Backup(home, BackupFolder, profileRoot);
                if (new FileInfo(snapshot).Length == 0) throw new IOException("Empty backup");
                for (int i = 0; i < 2; i++) await WarehouseHost.Backup(home, BackupFolder, profileRoot, true);
                if (Directory.GetFiles(Path.Combine(BackupFolder, "Auto-" + Environment.MachineName), "*.db").Length < 3)
                    throw new IOException("Missing automatic backups");
            }
            var core = view.CoreWebView2;
            await core.AddScriptToExecuteOnDocumentCreatedAsync("window.inventoryDesktopVersion='4.1.0';");
            if (local) await core.AddScriptToExecuteOnDocumentCreatedAsync("window.inventoryPhotoPicker=true;window.inventoryDataPicker=true;");
            if (!local)
            {
                using var client = new System.Net.Http.HttpClient(new System.Net.Http.HttpClientHandler { AllowAutoRedirect = false, UseProxy = !station })
                    { Timeout = TimeSpan.FromSeconds(4), MaxResponseContentBufferSize = 4096 };
                try
                {
                    using var info = System.Text.Json.JsonDocument.Parse(await client.GetStringAsync(new Uri(url, "/health")));
                    if (!info.RootElement.TryGetProperty("version", out var version) || version.GetString() != "4.1.0")
                        Text += " · Máy chủ khác phiên bản, hãy cập nhật";
                }
                catch (Exception) { Text += " · Chưa xác định được phiên bản máy chủ"; }
            }
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.ServerCertificateErrorDetected += (_, e) => e.Action = CoreWebView2ServerCertificateErrorAction.Cancel;
            core.NavigationStarting += (_, e) =>
            {
                if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out var to) ||
                    to.GetLeftPart(UriPartial.Authority) != url.GetLeftPart(UriPartial.Authority)) e.Cancel = true;
            };
            core.NewWindowRequested += (_, e) =>
            {
                e.Handled = true;
                if (e.Uri == "https://zalo.me/0336503962")
                    Process.Start(new ProcessStartInfo(e.Uri) { UseShellExecute = true });
            };
            core.DownloadStarting += (_, e) =>
            {
                string source = e.DownloadOperation.Uri;
                if (source.StartsWith("blob:", StringComparison.OrdinalIgnoreCase)) source = source[5..];
                e.Cancel = !Uri.TryCreate(source, UriKind.Absolute, out var from) ||
                    from.GetLeftPart(UriPartial.Authority) != url.GetLeftPart(UriPartial.Authority) ||
                    Path.GetExtension(e.ResultFilePath).ToLowerInvariant() is not (".xlsx" or ".csv");
            };
            settings.Enabled = reload.Enabled = true;
            ConnectInbox(core, url, local);
            if (test)
            {
                var loaded = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                core.NavigationCompleted += (_, e) => loaded.TrySetResult(e.IsSuccess);
                core.Navigate(url.AbsoluteUri);
                if (!await loaded.Task.WaitAsync(TimeSpan.FromSeconds(25))) throw new IOException("Navigation failed");
                for (int i=0;i<100;i++)
                {
                    if (await core.ExecuteScriptAsync("!!document.querySelector('#login:not([hidden]) #forgot')") == "true")
                    {
                        if (await core.ExecuteScriptAsync("window.inventoryDataPicker && !!document.querySelector('#choose-data-folder') && window.inventoryPhotoPicker === true && !!document.querySelector('#choose-photo-folder')") != "true")
                            throw new IOException("Missing photo folder picker");
                        // Validate the shipped header in WebView2, without a session or any inventory requests.
                        if (await core.ExecuteScriptAsync("""
                            (() => {
                              const byId = id => document.getElementById(id);
                              const app = byId('app'), profile = byId('mobile-account');
                              const account = byId('account-controls');
                              const visible = node => !!node.getClientRects().length;
                              const sample = {id:'demo', name:'Minh Anh', role:'admin', material_requests:true};
                              const hidden = app.hidden;
                              try {
                                app.hidden = false;
                                renderHeaderAccount(sample);
                                if (!byId('cart-open').closest('header') || byId('avatar').textContent !== 'MA' ||
                                    visible(account) || byId('nav-admin').parentElement.hidden) return false;
                                profile.click();
                                if (!visible(account) || !visible(byId('pw-btn')) || !visible(byId('out'))) return false;
                                document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'}));
                                if (visible(account) || profile.getAttribute('aria-expanded') !== 'false') return false;
                                const toggle = visible(byId('nav-more')) ? byId('nav-more') : byId('nav-admin');
                                toggle.click();
                                if (!visible(document.querySelector('#nav [data-t=audit]'))) return false;
                                toggle.click();
                                renderHeaderAccount({...sample, scope:'0101'});
                                if (!byId('nav-admin').parentElement.hidden) return false;
                                renderHeaderAccount({...sample, role:'viewer'});
                                return byId('nav-data').parentElement.hidden && byId('nav-admin').parentElement.hidden &&
                                    visible(document.querySelector('#nav [data-t=requests]')) &&
                                    !visible(document.querySelector('#nav [data-t=inbox]'));
                              } finally {
                                app.hidden = hidden;
                              }
                            })()
                            """) != "true")
                            throw new IOException("Header navigation smoke test failed.");
                        if (core.Settings.IsGeneralAutofillEnabled || core.Settings.IsPasswordAutosaveEnabled || core.Settings.AreDevToolsEnabled ||
                            !IsHost(BrowserHost) || SharedOrigin(BrowserHost) != null || !IsHost(LanHost) || SharedOrigin(LanHost) != null || !IsHost("host") || SharedOrigin("host") != null || IsHost("local") ||
                            !IsHost("host|https://warehouse.example") || SharedOrigin("host|https://warehouse.example/") != "https://warehouse.example" ||
                            WarehouseUrl("http://warehouse.example") || !WarehouseUrl("https://warehouse.example") ||
                            await core.ExecuteScriptAsync("!!document.querySelector('#u-scope') && !!document.querySelector('#issued-values')") != "true")
                            throw new IOException("Unexpected security settings");
                        if (!WarehouseStorage.CheckDatabaseFiles(home))
                            throw new IOException("Missing database after startup.");
                        if (host)
                        {
                            Hide();
                            await core.ExecuteScriptAsync("window.chrome.webview.postMessage('new-request:'+JSON.stringify({title:'2 yêu cầu',items:[['Ca 1','An-01','001','2 EA','A'],['Ca 2','An-02','002','1 EA','B']]}))");
                            for (int n=0; n<100 && preview?.Visible != true; n++) await Task.Delay(50);
                            if (preview?.Visible != true || preview.Count != 2) throw new IOException("Background request notification was not dispatched");
                        }
                        await TestRecoveryRefusal();
                        lan?.Dispose();
                        await server.StopForMoveAsync();
                        await TestDataMoveAsync();
                        Result = 0; Close(); return;
                    }
                    await Task.Delay(100);
                }
                throw new IOException("Missing login form");
            }
            if (!local)
            {
                var label = status.Text;
                int navigation = 0;
                core.NavigationStarting += (_, _) => navigation++;
                core.NavigationCompleted += async (_, result) =>
                {
                    if (result.IsSuccess) { status.Text = label; return; }
                    if (stopping || result.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;
                    int attempt = navigation;
                    status.Text = "Mất kết nối · Đang thử lại…";
                    await Task.Delay(6000);
                    if (!stopping && !IsDisposed && navigation == attempt) core.Navigate(url.AbsoluteUri);
                };
            }
            core.Navigate(url.AbsoluteUri);
            if (local) { backupOrigin = url; backups.Visible = recovery.Visible = true; }
            if (host) { network.Visible = true; StartTray(background); }
            else if (local) StartBackupTimer();
        }
        catch (Exception ex)
        {
            stopping=true;
            Result = 1;
            if (test) File.WriteAllText(Path.Combine(profileRoot, "startup-error.txt"), ex.GetType().Name + ": " + ex.Message);
            else
            {
                MessageBox.Show(this, ex is WebView2RuntimeNotFoundException
                    ? "Cần cài Microsoft Edge WebView2 Runtime để mở ứng dụng." : ex.Message, "Chưa mở được kho");
                if (File.Exists(config) && ex is not WebView2RuntimeNotFoundException) ChooseConnection();
            }
            Close();
        }
    }
}
