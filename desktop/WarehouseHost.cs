using System.Diagnostics;
using System.Security.Cryptography;
using Microsoft.Win32;

namespace InventoryDesktop;

internal static class WarehouseHost
{
    const string StartupName = "BNTWorksInventory";
    const string StartupKey = @"Software\Microsoft\Windows\CurrentVersion\Run";

    public static void SetStartup(bool enabled)
    {
        using var key = Registry.CurrentUser.CreateSubKey(StartupKey);
        if (enabled) key.SetValue(StartupName, "\"" + Application.ExecutablePath + "\" --background");
        else key.DeleteValue(StartupName, false);
    }

    public static async Task<string> Backup(string home, string destination, string profileRoot, bool automatic = false)
    {
        // SQLite operates only on local files. Publish the verified copy by renaming it on the share.
        string unique = Guid.NewGuid().ToString("N");
        string temp = Path.Combine(home, unique + ".db");
        string final = Path.Combine(destination, $"Kho-{Environment.MachineName}-{DateTime.Now:yyyyMMdd-HHmmss}-{unique[..8]}.db");
        var today = DateTime.Today;
        if (automatic) destination = Path.Combine(destination, "Auto-" + Environment.MachineName);
        var slots = automatic ? new[] {
            Path.Combine(destination, $"Ngay-{(int)today.DayOfWeek}.db"),
            Path.Combine(destination, $"Tuan-{(today - new DateTime(2000,1,3)).Days / 7 % 5}.db"),
            Path.Combine(destination, $"Thang-{today.Month:00}.db")
        } : new[] { final };
        string part = Path.Combine(destination, unique + ".part");
        var options = new ProcessStartInfo(Path.Combine(profileRoot, "bin", "TrungTamVatTu.Server.exe"))
        {
            UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = profileRoot
        };
        options.Environment["DB_FILE"] = Path.Combine(home, "data.db");
        options.ArgumentList.Add("--backup");
        options.ArgumentList.Add(temp);
        try
        {
            using var backup = Process.Start(options) ?? throw new IOException("Không mở được công cụ sao lưu.");
            using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(15));
            try { await backup.WaitForExitAsync(timeout.Token); }
            catch (OperationCanceledException) { backup.Kill(); throw new IOException("Sao lưu quá thời gian cho phép."); }
            if (backup.ExitCode != 0 || !File.Exists(temp)) throw new IOException("Không tạo được bản sao SQLite.");
            Directory.CreateDirectory(destination);
            if (Path.GetFullPath(destination).StartsWith(Path.Combine(home,"SaoLuu")+Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) ||
                Path.GetFullPath(destination).Equals(Path.Combine(home,"SaoLuu"),StringComparison.OrdinalIgnoreCase))
                WarehouseSecurity.Protect(destination);
            byte[] hash;
            using (var src = File.OpenRead(temp)) hash = SHA256.HashData(src);
            foreach (var slot in slots)
            {
                File.Copy(temp, part, false);
                using (var dst = File.OpenRead(part))
                    if (!hash.SequenceEqual(SHA256.HashData(dst))) throw new IOException("Bản sao không khớp dữ liệu nguồn.");
                File.Move(part, slot, automatic);
            }
            if (automatic) File.WriteAllText(Path.Combine(home, "last-backup.txt"), DateTime.UtcNow.Ticks.ToString());
            return slots[0];
        }
        finally
        {
            File.Delete(temp);
            try { File.Delete(part); } catch (IOException) { }
        }
    }
}

internal sealed partial class InventoryWindow
{
    readonly NotifyIcon tray = new();
    readonly System.Windows.Forms.Timer lanRefresh = new() { Interval = 15000 };
    bool diagnosing;
    readonly System.Windows.Forms.Timer timer = new() { Interval = 15 * 60 * 1000 };
    readonly System.Windows.Forms.Timer activate = new() { Interval = 600 };
    readonly EventWaitHandle signal;
    bool hosting, stopping, copying;
    string? secureOrigin;
    string BackupFile => Path.Combine(profileRoot, "backup-folder.txt");
    string CustomBackupFolder
    {
        get
        {
            string saved = File.Exists(BackupFile) ? File.ReadAllText(BackupFile).Trim() : "";
            return string.Equals(saved, Path.Combine(profileRoot, "SaoLuu"), StringComparison.OrdinalIgnoreCase) ? "" : saved;
        }
    }
    string BackupFolder => CustomBackupFolder is { Length: > 0 } custom ? custom : Path.Combine(home, "SaoLuu");

    void RestoreWindow()
    {
        Show();
        WindowState = FormWindowState.Maximized;
        Activate();
    }

    void HostNotice(string text, ToolTipIcon icon)
    {
        if (!stopping && tray.Visible) tray.ShowBalloonTip(6000, "Trung tâm Vật tư", text, icon);
    }

    async Task RunBackup(bool manual)
    {
        if (copying || stopping || movingData || recovering) return;
        copying = true;
        try
        {
            string last = Path.Combine(home, "last-backup.txt");
            if (!manual && File.Exists(last) && long.TryParse(File.ReadAllText(last), out long ticks)
                && DateTime.UtcNow.Ticks - ticks < TimeSpan.FromHours(BackupHours()).Ticks && DateTime.UtcNow.Ticks >= ticks) return;
            var dest = BackupFolder;
            var path = await Task.Run(() => WarehouseHost.Backup(home, dest, profileRoot, !manual));
            if (!stopping) backups.Text = "Sao lưu";
            if (manual && !hosting) MessageBox.Show(this, path, "Đã lưu bản sao");
            else if (manual) HostNotice("Đã lưu " + path, ToolTipIcon.Info);
            if (!stopping) tray.Text = "Kho · Sao lưu thành công " + DateTime.Now.ToString("dd/MM HH:mm");
        }
        catch (Exception ex)
        {
            if (!stopping) tray.Text = "Kho · Sao lưu thất bại, sẽ thử lại";
            if (!hosting && manual) MessageBox.Show(this,ex.Message,"Sao lưu thất bại");
            else HostNotice("Sao lưu thất bại. " + ex.Message, ToolTipIcon.Warning);
            if (!stopping) backups.Text = "Sao lưu ⚠";
        }
        finally { copying = false; }
    }

    void RefreshLanLabel()
    {
        if (lan == null || stopping || movingData) return;
        status.Text = server.Running
            ? "Máy chính · " + (server.WebPort > 0 ? lan.BrowserAddress : "EXE · " + lan.Endpoints.Split(',')[0]) +
              " · Mã " + WarehouseLan.Code(lan.Pin)
            : "Máy chủ đã dừng · Mở lại ứng dụng";
        status.ToolTipText = lan.Description;
    }

    async Task DiagnoseLan()
    {
        if (diagnosing || stopping || movingData || IsDisposed) return;
        if (server.WebPort == 0 || !server.Running)
        {
            string hint = !server.Running ? "Máy chủ đã dừng. Hãy mở lại ứng dụng." :
                secureOrigin != null ? "Đang dùng proxy HTTPS tại " + secureOrigin :
                "Chưa bật truy cập web. Chọn Đổi kết nối → Máy chính → Cho phép truy cập bằng trình duyệt rồi mở lại ứng dụng.";
            MessageBox.Show(hint, "Kiểm tra LAN");
            return;
        }
        diagnosing = true;
        try
        {
            using var box = new Form {
                Text = "Kiểm tra LAN · Máy chính", StartPosition = FormStartPosition.CenterScreen,
                Font = new Font("Segoe UI", 10), ClientSize = new Size(585, 404),
                FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false
            };
            var help = new Label { Left = 16, Top = 14, Width = 555, Height = 55,
                Text = "Giữ cửa sổ này mở. Trên máy khác, mở đường dẫn /health bên dưới rồi xem thời điểm kết nối có thay đổi không." };
            var report = new TextBox { Left = 16, Top = 74, Width = 552, Height = 263,
                ReadOnly = true, Multiline = true, ScrollBars = ScrollBars.Vertical, BackColor = SystemColors.Window };
            var copy = new Button { Text = "Sao chép kết quả", Left = 16, Top = 353, Width = 188, Height = 35 };
            var done = new Button { Text = "Đóng", DialogResult = DialogResult.OK, Left = 455, Top = 353, Width = 113, Height = 35 };
            copy.Click += (_, _) => {
                try { Clipboard.SetText(report.Text); }
                catch (System.Runtime.InteropServices.ExternalException) { MessageBox.Show(box, "Hãy chọn nội dung rồi nhấn Ctrl+C."); }
            };
            box.Controls.AddRange(new Control[] { help, report, copy, done });
            box.CancelButton = done;
            using var client = new System.Net.Http.HttpClient(new System.Net.Http.HttpClientHandler {
                UseProxy = false, AllowAutoRedirect = false
            }) { Timeout = TimeSpan.FromSeconds(3), MaxResponseContentBufferSize = 4096 };
            using var poll = new System.Windows.Forms.Timer { Interval = 2000 };
            bool busy = false;
            async Task ReadStatus()
            {
                if (busy || box.IsDisposed) return;
                busy = true;
                string message;
                try
                {
                    var addresses = WarehouseLan.LocalAddresses();
                    string links = addresses.Length == 0 ? "Chưa có IPv4 LAN riêng." :
                        string.Join("\r\n", addresses.Select(ip => $"http://{ip}:{WarehouseLan.TransportPort}/health"));
                    if (lan?.NameAddress is { } named) links += "\r\n" + named + "/health";
                    using var json = System.Text.Json.JsonDocument.Parse(
                        await client.GetStringAsync(new Uri(new Uri(LocalServer.Address), "/desktop/lan-status")));
                    long Read(string key) => json.RootElement.GetProperty(key).GetInt64();
                    string When(long ms) => ms <= 0 ? "chưa ghi nhận" :
                        DateTimeOffset.FromUnixTimeMilliseconds(ms).ToLocalTime().ToString("dd/MM HH:mm:ss");
                    long tcp = Read("tcp"), web = Read("web"), denied = Read("denied");
                    string hint = denied > Math.Max(tcp, web)
                        ? "Có địa chỉ ngoài dải IP nội bộ bị từ chối. Kiểm tra mạng hoặc proxy với IT."
                        : tcp == 0 && web == 0
                        ? "Nếu thời gian vẫn trống sau khi thử, nhờ IT kiểm tra TCP 3000 tới TrungTamVatTu.Server.exe và đường mạng giữa hai máy."
                        : web == 0 || tcp > web + 5000
                        ? "Đã nhận TCP. Kiểm tra đúng http://, IP hoặc tên máy, cổng 3000 và cấu hình proxy."
                        : "Đã nhận yêu cầu web hợp lệ. Đối chiếu thời gian với lần thử của bạn.";
                    message = links + "\r\n\r\nTừ thiết bị khác kể từ khi mở kho\r\n" +
                        $"TCP 3000 · {When(tcp)}\r\nWeb hợp lệ · {When(web)}\r\nIP bị từ chối · {When(denied)}\r\n\r\n{hint}";
                }
                catch (Exception) { message = "Không đọc được trạng thái máy chủ cục bộ. Kiểm tra Máy chính còn chạy."; }
                finally { busy = false; }
                if (!box.IsDisposed && report.Text != message) report.Text = message;
            }
            box.Shown += async (_, _) => await ReadStatus();
            poll.Tick += async (_, _) => await ReadStatus();
            poll.Start();
            box.ShowDialog();
        }
        finally { diagnosing = false; }
    }

    void StartTray(bool background)
    {
        hosting = true;
        var menu = new ContextMenuStrip();
        menu.Items.Add("Mở Trung tâm Vật tư", null, (_, _) => RestoreWindow());
        menu.Items.Add("Kiểm tra LAN", null, async (_, _) => await DiagnoseLan());
        menu.Items.Add("Địa chỉ máy chủ", null, (_, _) => MessageBox.Show(
            LanInfo, "Địa chỉ cho máy trạm"));
        if (lan != null && server.WebPort > 0)
        {
            void CopyAddress(string address)
            {
                if (!address.StartsWith("http://", StringComparison.Ordinal)) { MessageBox.Show(LanInfo); return; }
                try
                {
                    Clipboard.SetText(address);
                    HostNotice("Đã sao chép " + address, ToolTipIcon.Info);
                }
                catch (System.Runtime.InteropServices.ExternalException) { MessageBox.Show(LanInfo); }
            }
            menu.Items.Add("Sao chép địa chỉ web", null, (_, _) => CopyAddress(lan.BrowserAddress));
            if (lan.NameAddress is { } named)
                menu.Items.Add("Sao chép địa chỉ theo tên máy", null, (_, _) => CopyAddress(named));
        }
        menu.Items.Add("Sao lưu ngay", null, async (_, _) => await RunBackup(true));
        menu.Items.Add("Lịch và bản sao…", null, (_, _) => { RestoreWindow(); ManageBackups(); });
        menu.Items.Add("Chọn thư mục sao lưu…", null, async (_, _) =>
        {
            using var picker = new FolderBrowserDialog { Description = "Chọn thư mục được phân quyền cho bản sao dữ liệu kho", UseDescriptionForTitle = true };
            if (picker.ShowDialog() != DialogResult.OK) return;
            try
            {
                File.WriteAllText(BackupFile, picker.SelectedPath);
                File.Delete(Path.Combine(home, "last-backup.txt"));
                await RunBackup(true);
            }
            catch (Exception ex) { HostNotice(ex.Message, ToolTipIcon.Error); }
        });
        menu.Items.Add("Dừng máy chủ và thoát", null, (_, _) =>
        {
            if (MessageBox.Show("Các máy trạm sẽ mất kết nối. Dừng máy chủ?", "Dừng máy chủ",
                MessageBoxButtons.YesNo, MessageBoxIcon.Warning) == DialogResult.Yes) { stopping = true; Close(); }
        });
        tray.Icon = Icon ?? SystemIcons.Application;
        tray.Text = "Trung tâm Vật tư · Máy chính";
        tray.ContextMenuStrip = menu;
        tray.DoubleClick += (_, _) => RestoreWindow();
        tray.Visible = true;
        FormClosing += (_, e) =>
        {
            if (!stopping && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                Hide();
                HostNotice("Máy chủ vẫn chạy. Nhấp đúp biểu tượng để mở lại.", ToolTipIcon.Info);
            }
        };
        Resize += (_, _) => { if (WindowState == FormWindowState.Minimized) Hide(); };
        StartBackupTimer();
        if (background) Hide();
    }

    void StopTray()
    {
        stopping = true;
        lanRefresh.Dispose();
        timer.Dispose();
        activate.Dispose();
        tray.Visible = false;
        tray.ContextMenuStrip?.Dispose();
        tray.Dispose();
    }
}
