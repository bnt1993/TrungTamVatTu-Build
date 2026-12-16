using System.Diagnostics;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32;

namespace InventoryDesktop;

internal static class WarehouseHost
{
    public const string Address = "http://127.0.0.1:3000/";
    const int Port = 31735;
    const string Prefix = "BNT-WORKS-INVENTORY/1 ";
    const string StartupName = "BNTWorksInventory";
    const string StartupKey = @"Software\Microsoft\Windows\CurrentVersion\Run";

    public static void SetStartup(bool enabled)
    {
        using var key = Registry.CurrentUser.CreateSubKey(StartupKey);
        if (enabled) key.SetValue(StartupName, "\"" + Application.ExecutablePath + "\" --background");
        else key.DeleteValue(StartupName, false);
    }

    public static IEnumerable<UnicastIPAddressInformation> Interfaces() =>
        NetworkInterface.GetAllNetworkInterfaces()
        .Where(i => i.OperationalStatus == OperationalStatus.Up && i.NetworkInterfaceType != NetworkInterfaceType.Loopback)
        .SelectMany(i => i.GetIPProperties().UnicastAddresses)
        .Where(a => a.Address.AddressFamily == AddressFamily.InterNetwork && a.PrefixLength is > 0 and < 31);

    public static async Task Advertise(CancellationToken token)
    {
        using var udp = new UdpClient(new IPEndPoint(IPAddress.Any, Port));
        while (!token.IsCancellationRequested)
        {
            try
            {
                var request = await udp.ReceiveAsync(token);
                if (request.Buffer.Length != Prefix.Length + 32) continue;
                string text = Encoding.ASCII.GetString(request.Buffer);
                if (!text.StartsWith(Prefix, StringComparison.Ordinal) || !text[Prefix.Length..].All(Uri.IsHexDigit)) continue;
                var reply = Encoding.ASCII.GetBytes("HOST " + text[Prefix.Length..]);
                await udp.SendAsync(reply, reply.Length, request.RemoteEndPoint);
            }
            catch (SocketException) { await Task.Delay(500, token); }
        }
    }

    public static async Task<string[]> Discover(bool test = false)
    {
        using var udp = new UdpClient(new IPEndPoint(IPAddress.Any, 0)) { EnableBroadcast = true };
        string nonce = Convert.ToHexString(RandomNumberGenerator.GetBytes(16));
        var bytes = Encoding.ASCII.GetBytes(Prefix + nonce);
        var destinations = test ? new[] { IPAddress.Loopback } : Interfaces().Select(a =>
            new IPAddress(a.Address.GetAddressBytes().Zip(a.IPv4Mask.GetAddressBytes(), (v,m) => (byte)(v | ~m)).ToArray())).Distinct().ToArray();
        foreach (var ip in destinations)
        {
            try { await udp.SendAsync(bytes, bytes.Length, new IPEndPoint(ip, Port)); }
            catch (SocketException) { }
        }
        using var timeout = new CancellationTokenSource(1800);
        var found = new HashSet<string>();
        try
        {
            while (found.Count < 20)
            {
                var result = await udp.ReceiveAsync(timeout.Token);
                if (result.RemoteEndPoint.Port == Port && Encoding.ASCII.GetString(result.Buffer) == "HOST " + nonce)
                    found.Add($"http://{result.RemoteEndPoint.Address}:3000/");
                if (test && found.Count > 0) break;
            }
        }
        catch (OperationCanceledException) { }
        return found.OrderBy(x => x).ToArray();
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
    readonly CancellationTokenSource shutdown = new();
    readonly NotifyIcon tray = new();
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

    async Task ListenForClients()
    {
        try { await WarehouseHost.Advertise(shutdown.Token); }
        catch (OperationCanceledException) { }
        catch (Exception ex) { HostNotice("Không bật được tìm máy chủ tự động. " + ex.Message, ToolTipIcon.Warning); }
    }

    void StartTray(bool background)
    {
        hosting = true;
        var menu = new ContextMenuStrip();
        menu.Items.Add("Mở Trung tâm Vật tư", null, (_, _) => RestoreWindow());
        menu.Items.Add("Địa chỉ máy chủ", null, (_, _) => MessageBox.Show(
            secureOrigin ?? string.Join(Environment.NewLine, WarehouseHost.Interfaces().Select(a => $"http://{a.Address}:3000")), "Địa chỉ cho máy trạm"));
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
        if (secureOrigin == null) _ = ListenForClients();
        StartBackupTimer();
        if (background) Hide();
    }

    void StopTray()
    {
        stopping = true;
        shutdown.Cancel();
        timer.Dispose();
        activate.Dispose();
        tray.Visible = false;
        tray.ContextMenuStrip?.Dispose();
        tray.Dispose();
        shutdown.Dispose();
    }
}
