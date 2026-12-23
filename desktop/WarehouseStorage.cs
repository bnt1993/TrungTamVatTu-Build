using System.Security.Cryptography;
using Microsoft.Web.WebView2.Core;

namespace InventoryDesktop;

// One machine-wide pointer, separate Windows profiles for cookies and program files.
internal static class WarehouseStorage
{
    public static string LocationFile => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
        "BNT Works", "TrungTamVatTu", "data-folder.txt");

    public static string? Read(string location)
    {
        string value;
        try { value = File.ReadAllText(location).Trim(); }
        catch (FileNotFoundException) { return null; }
        catch (DirectoryNotFoundException) { return null; }
        string path = LocalDisk(value);
        var database = new FileInfo(Path.Combine(path, "data.db"));
        if (!database.Exists || database.Length == 0)
            throw new IOException($"Không tìm thấy data.db tại {path}. Kiểm tra ổ đĩa và quyền thư mục. Không tạo kho mới.");
        return path;
    }

    static string LocalDisk(string path)
    {
        if (!Path.IsPathFullyQualified(path) || path.StartsWith(@"\\") || path.StartsWith("//"))
            throw new IOException("Hãy chọn thư mục trên ổ đĩa cục bộ của máy chủ.");
        string full = Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
        string root = Path.GetPathRoot(full)!;
        if (new DriveInfo(root).DriveType != DriveType.Fixed || full == root)
            throw new IOException("Hãy chọn thư mục riêng trên ổ đĩa cố định, không dùng ổ mạng.");
        for (var dir = new DirectoryInfo(full); dir != null; dir = dir.Parent)
            if (!dir.Exists || (dir.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new IOException($"Không truy cập được thư mục cục bộ {dir.FullName}. Kiểm tra kết nối và quyền truy cập.");
        return full;
    }

    public static void CheckWrite(string folder)
    {
        string probe = Path.Combine(folder, Guid.NewGuid().ToString("N") + ".tmp");
        using var file = new FileStream(probe, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 1, FileOptions.DeleteOnClose);
        file.WriteByte(1);
    }

    public static string Destination(string folder)
    {
        string path = LocalDisk(folder);
        string users = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        if (path.Equals(users, StringComparison.OrdinalIgnoreCase) || path.StartsWith(users + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            throw new IOException("Chọn thư mục ngoài hồ sơ Windows, ví dụ D:\\KhoVatTu.");
        if (Directory.EnumerateFileSystemEntries(path).Any())
            throw new IOException("Thư mục có dữ liệu. Hãy chọn một thư mục trống để tránh ghi đè.");
        CheckWrite(path);
        return path;
    }

    public static void CheckSeparateFolder(string source, string target)
    {
        string oldRoot = Path.TrimEndingDirectorySeparator(Path.GetFullPath(source));
        for (var dir = new DirectoryInfo(target); dir != null; dir = dir.Parent)
            if (dir.FullName.Equals(oldRoot, StringComparison.OrdinalIgnoreCase))
                throw new IOException("Hãy chọn thư mục nằm ngoài kho đang dùng để có thể lưu trữ kho cũ riêng biệt.");
    }

    public static void Publish(string location, string path, bool replace)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(location)!);
        WarehouseSecurity.Protect(Path.GetDirectoryName(location)!);
        string part = location + "." + Guid.NewGuid().ToString("N");
        try
        {
            File.WriteAllText(part, path);
            File.Move(part, location, replace);
        }
        finally { File.Delete(part); }
    }

    static void CopyVerified(string source, string destination)
    {
        string part = destination + "." + Guid.NewGuid().ToString("N") + ".part";
        try
        {
            using (var input = File.OpenRead(source))
            {
                using (var output = new FileStream(part, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    input.CopyTo(output);
                    output.Flush(true);
                }
                input.Position = 0;
                using var copy = File.OpenRead(part);
                if (!SHA256.HashData(input).SequenceEqual(SHA256.HashData(copy)))
                    throw new IOException("Nội dung bản sao không khớp dữ liệu nguồn.");
            }
            File.Move(part, destination);
        }
        finally { File.Delete(part); }
    }

    // File.Exists also returns false on access errors. Only a missing file is optional.
    static bool HasEntry(string path, bool directory = false)
    {
        FileAttributes attributes;
        try { attributes = File.GetAttributes(path); }
        catch (FileNotFoundException) { return false; }
        catch (DirectoryNotFoundException) { return false; }
        if (attributes.HasFlag(FileAttributes.ReparsePoint) || attributes.HasFlag(FileAttributes.Directory) != directory)
            throw new IOException($"Kiểm tra loại tệp hoặc liên kết tại {path}.");
        return true;
    }

    // Preserve manual snapshots and nested automatic rotations. Never follow links.
    static void CopyBackups(string source, string target)
    {
        if (!HasEntry(source, true)) return;
        if (Directory.Exists(target) || File.Exists(target))
            throw new IOException("Thư mục đích đã thay đổi. Hãy chọn thư mục trống.");
        Directory.CreateDirectory(target);
        foreach (var entry in new DirectoryInfo(source).EnumerateFileSystemInfos())
        {
            if ((entry.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new IOException("Thư mục sao lưu có liên kết. Kiểm tra trước khi chuyển.");
            var dest=Path.Combine(target, entry.Name);
            if (entry is DirectoryInfo) CopyBackups(entry.FullName,dest);
            else CopyVerified(entry.FullName,dest);
        }
    }

    public static bool ExistingWarehouse(string root)
    {
        string db = Path.Combine(root,"data.db");
        try { if (!HasEntry(db)) return false; }
        catch (DirectoryNotFoundException) { return false; }
        if (new FileInfo(db).Length == 0)
            throw new IOException($"Tệp {db} trống. Kiểm tra dữ liệu trước khi mở.");
        return true;
    }

    // Existing shared databases can inherit permissions from the operator's
    // folder. Leave those ACLs intact and let Windows enforce actual access.
    public static bool CheckDatabaseFiles(string root)
    {
        bool existing = ExistingWarehouse(root);
        foreach (string name in new[] { "data.db-wal", "data.db-shm", "data.db-journal" })
            HasEntry(Path.Combine(root, name));
        return existing;
    }

    // Called only after the embedded server exits. Never copy a live SQLite file.
    public static async Task MoveOffline(string source, string destination, string profile, string location, bool smoke = false)
    {
        string target = smoke ? LocalDisk(destination) : Destination(destination);
        CheckSeparateFolder(source, target);
        if (Directory.EnumerateFileSystemEntries(target).Any()) throw new IOException("Thư mục đích đã có dữ liệu.");
        string? previous = Read(location);
        if (previous != null && !string.Equals(previous, source, StringComparison.OrdinalIgnoreCase))
            throw new IOException("Cấu hình đã thay đổi. Hãy mở lại ứng dụng.");
        if (!ExistingWarehouse(source)) throw new IOException("Không tìm thấy kho nguồn.");
        WarehouseSecurity.Protect(target);
        CopyBackups(Path.Combine(source,"SaoLuu"),Path.Combine(target,"SaoLuu"));
        string snapshot = await WarehouseHost.Backup(source, Path.Combine(target, "SaoLuu"), profile);
        string key = Path.Combine(source, "push-private.key");
        if (HasEntry(key)) CopyVerified(key, Path.Combine(target, "push-private.key"));
        string photos = Path.Combine(source, "photo-folder.txt");
        string original = Path.Combine(source, "AnhVatTu");
        if (HasEntry(photos) && !string.Equals(Path.TrimEndingDirectorySeparator(File.ReadAllText(photos).Trim()), original, StringComparison.OrdinalIgnoreCase))
            CopyVerified(photos, Path.Combine(target, "photo-folder.txt"));
        string imports = Path.Combine(source, "import-folder.txt");
        if (HasEntry(imports)) CopyVerified(imports, Path.Combine(target, "import-folder.txt"));
        if (HasEntry(original, directory: true))
        {
            string images = Directory.CreateDirectory(Path.Combine(target, "AnhVatTu")).FullName;
            foreach (var file in new DirectoryInfo(original).EnumerateFiles())
            {
                if (file.Extension.ToLowerInvariant() is not (".jpg" or ".jpeg")) continue;
                if ((file.Attributes & FileAttributes.ReparsePoint) != 0) continue;
                CopyVerified(file.FullName, Path.Combine(images, file.Name));
            }
        }
        CopyVerified(snapshot, Path.Combine(target, "data.db"));
        if (!string.Equals(Read(location), previous, StringComparison.OrdinalIgnoreCase))
            throw new IOException("Cấu hình kho đã thay đổi trong lúc sao lưu. Hãy kiểm tra rồi mở lại ứng dụng.");
        Publish(location, target, previous != null);
    }

    // Validate and clean a private copy. The selected backup is never changed.
    public static async Task<string> PrepareRestore(string backup, string root, string profile)
    {
        string candidate = Path.Combine(root, "restore-" + Guid.NewGuid().ToString("N") + ".db");
        try
        {
            File.Copy(backup, candidate, false);
            var options = new System.Diagnostics.ProcessStartInfo(Path.Combine(profile, "bin", "TrungTamVatTu.Server.exe"))
            {
                UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = profile
            };
            options.ArgumentList.Add("--prepare-restore");
            options.ArgumentList.Add(candidate);
            using var check = System.Diagnostics.Process.Start(options) ?? throw new IOException("Không mở được công cụ khôi phục.");
            using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(15));
            try { await check.WaitForExitAsync(timeout.Token); }
            catch (OperationCanceledException) { check.Kill(); throw new IOException("Kiểm tra bản sao quá thời gian cho phép."); }
            if (check.ExitCode != 0)
                throw new IOException("Bản sao bị lỗi, không phải kho vật tư hoặc không có quản trị toàn kho đang hoạt động.");
            return candidate;
        }
        catch { File.Delete(candidate); throw; }
    }

    // Called only after the embedded server exits. Returns the safety copy of
    // the current warehouse, made before anything is replaced.
    public static async Task<string> RestoreOffline(string root, string candidate, string profile)
    {
        string database = Path.Combine(root, "data.db");
        if (!CheckDatabaseFiles(root)) throw new IOException("Không tìm thấy kho đang dùng.");
        string saved = await WarehouseHost.Backup(root, Path.Combine(root, "SaoLuu"), profile);
        // A closed SQLite database leaves no pending log. Never pair an old log with the restored file.
        var log = new FileInfo(database + "-wal");
        if (log.Exists && log.Length > 0)
            throw new IOException("Kho chưa đóng hoàn tất. Mở lại ứng dụng rồi khôi phục lại.");
        File.Delete(database + "-wal");
        File.Delete(database + "-shm");
        File.Move(candidate, database, true);
        return saved;
    }
}

internal sealed partial class InventoryWindow
{
    Mutex? serverOwner;
    bool movingData, choosingData;

    void ClaimServer()
    {
        try { serverOwner = new Mutex(true, @"Global\BNTWorks.TrungTamVatTu.Server", out bool first);
              if (first) return; }
        catch (UnauthorizedAccessException) { }
        serverOwner?.Dispose();
        serverOwner = null;
        throw new IOException("Máy chủ đang chạy trong phiên Windows khác. Chọn Máy trạm và kết nối địa chỉ HTTPS của máy chính. Nếu muốn đổi người chạy, hãy dừng máy chủ cũ trước.");
    }

    static string? PickDisk(IWin32Window owner, string label)
    {
        using var picker = new FolderBrowserDialog { Description = label, UseDescriptionForTitle = true };
        if (picker.ShowDialog(owner) != DialogResult.OK) return null;
        return WarehouseStorage.Destination(picker.SelectedPath);
    }

    string? ResolveDataFolder()
    {
        string pointer = WarehouseStorage.LocationFile;
        string? shared = WarehouseStorage.Read(pointer);
        if (shared != null)
        {
            WarehouseStorage.CheckWrite(shared);
            return shared;
        }
        string common = Path.GetDirectoryName(pointer)!;
        bool oldProfile = WarehouseStorage.ExistingWarehouse(profileRoot);
        if (WarehouseStorage.ExistingWarehouse(common))
        {
            if (oldProfile)
                throw new IOException("Có hai kho cũ ở ProgramData và LocalAppData. Liên hệ IT để xác định kho đang dùng trước khi chuyển.");
            WarehouseStorage.CheckWrite(common);
            return common;
        }
        if (oldProfile) return profileRoot;
        if (MessageBox.Show(this, "Chưa thiết lập kho chung trên máy này. Nếu đã có dữ liệu V3.6, hãy mở ứng dụng bằng tài khoản Windows giữ kho cũ rồi chuyển dữ liệu trong mục Nhập dữ liệu. Tạo kho mới trên ổ đĩa cục bộ?",
                "Thiết lập kho", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return null;
        string? selected = PickDisk(this, "Chọn thư mục trống dành cho kho chung trên ổ đĩa cục bộ");
        if (selected != null)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(pointer)!);
            WarehouseStorage.CheckWrite(Path.GetDirectoryName(pointer)!);
        }
        return selected;
    }

    async Task TestDataMoveAsync()
    {
        string target = Directory.CreateDirectory(Path.Combine(home, "Test-" + Guid.NewGuid().ToString("N"))).FullName;
        string pointer = Path.Combine(target, "config", "data-folder.txt");
        string disk = Directory.CreateDirectory(Path.Combine(target, "Dữ liệu dùng chung")).FullName;
        string source = Directory.CreateDirectory(Path.Combine(target, "Kho cũ")).FullName;
        File.Move(await WarehouseHost.Backup(home, source, profileRoot), Path.Combine(source, "data.db"));
        string nested = Directory.CreateDirectory(Path.Combine(source, "Kho con")).FullName;
        bool nestedRefused = false;
        try { await WarehouseStorage.MoveOffline(source, nested, profileRoot, pointer, true); }
        catch (IOException) { nestedRefused = true; }
        if (!nestedRefused || File.Exists(pointer) || Directory.EnumerateFileSystemEntries(nested).Any())
            throw new IOException("Nested destination must be rejected before copying");

        string photos = Directory.CreateDirectory(Path.Combine(source, "AnhVatTu")).FullName;
        const string image = "000123_01.JPG";
        File.WriteAllText(Path.Combine(photos, image), "test photo");
        File.WriteAllText(Path.Combine(photos, "notes.txt"), "skip");
        File.WriteAllText(Path.Combine(source, "push-private.key"), "test key");
        string oldBackups = Directory.CreateDirectory(Path.Combine(source,"SaoLuu","Auto-TEST")).FullName;
        File.WriteAllText(Path.Combine(oldBackups,"Ngay-1.db"), "snapshot");
        await WarehouseStorage.MoveOffline(source, disk, profileRoot, pointer, true);
        if (WarehouseStorage.Read(pointer) != disk || !File.Exists(Path.Combine(source, "data.db")))
            throw new IOException("Shared data folder not selected");
        if (File.ReadAllText(Path.Combine(disk,"SaoLuu","Auto-TEST","Ngay-1.db"))!="snapshot" ||
            File.ReadAllText(Path.Combine(disk, "AnhVatTu", image)) != "test photo" ||
            File.Exists(Path.Combine(disk, "AnhVatTu", "notes.txt")) ||
            File.ReadAllText(Path.Combine(disk, "push-private.key")) != "test key")
            throw new IOException("Warehouse attachments were not preserved correctly");
        // A second Windows profile extracts its own binary but opens the same database.
        string second = Directory.CreateDirectory(Path.Combine(target, "Profile2")).FullName;
        using (var restart = new LocalServer())
        {
            if (await restart.StartAsync(WarehouseStorage.Read(pointer)!, second, null) != null ||
                File.Exists(Path.Combine(second, "data.db"))) throw new IOException("Unexpected second database");
            await restart.StopForMoveAsync();
        }
        string restored = await WarehouseHost.Backup(disk, target, second);
        if (new FileInfo(restored).Length == 0) throw new IOException("Invalid migrated database");
        bool refused = false;
        try { await WarehouseStorage.MoveOffline(source, disk, profileRoot, pointer, true); }
        catch (IOException) { refused = true; }
        if (!refused || WarehouseStorage.Read(pointer) != disk)
            throw new IOException("Must not overwrite an existing warehouse");

        string custom = Directory.CreateDirectory(Path.Combine(target, "Ảnh riêng")).FullName;
        File.WriteAllText(Path.Combine(disk, "photo-folder.txt"), custom);
        string next = Directory.CreateDirectory(Path.Combine(target, "Kho mới")).FullName;
        await WarehouseStorage.MoveOffline(disk, next, second, pointer, true);
        if (WarehouseStorage.Read(pointer) != next ||
            File.ReadAllText(Path.Combine(next, "photo-folder.txt")) != custom ||
            !File.Exists(Path.Combine(next, "AnhVatTu",image)))
            throw new IOException("Custom photo location was not preserved");
        // Restore a checked copy, keep the previous state, and refuse other files.
        string junk = Path.Combine(target, "junk.db");
        File.WriteAllText(junk, "not a warehouse");
        bool junkRefused = false;
        try { await WarehouseStorage.PrepareRestore(junk, next, second); }
        catch (IOException) { junkRefused = true; }
        if (!junkRefused || Directory.GetFiles(next, "restore-*").Length != 0) throw new IOException("Accepted an invalid backup");
        string candidate = await WarehouseStorage.PrepareRestore(restored, next, second);
        string safety = await WarehouseStorage.RestoreOffline(next, candidate, second);
        if (!File.Exists(safety) || File.Exists(candidate) || !WarehouseStorage.CheckDatabaseFiles(next))
            throw new IOException("Restoring a backup failed");
        using (var reopened = new LocalServer())
        {
            if (await reopened.StartAsync(next, second, null) != null) throw new IOException("Restored database has no accounts");
            await reopened.StopForMoveAsync();
        }
        File.Move(Path.Combine(next, "data.db"), Path.Combine(next, "unavailable.db"));
        try { _ = WarehouseStorage.Read(pointer); }
        catch (IOException) { return; }
        throw new IOException("Missing database should stop startup");
    }

    async Task RestoreBackupAsync(string backup)
    {
        string? candidate = null;
        bool stopped = false;
        string? label = status.Text;
        try
        {
            if (copying || recovering || movingData || choosingData || stopping) throw new IOException("Đợi thao tác trên máy chính hoàn tất rồi thử lại.");
            movingData = true;
            timer.Stop();
            settings.Enabled = reload.Enabled = view.Enabled = recovery.Enabled = backups.Enabled = false;
            status.Text = "Đang kiểm tra bản sao. Vui lòng không tắt máy…";
            candidate = await WarehouseStorage.PrepareRestore(backup, home, profileRoot);
            status.Text = "Đang dừng máy chủ và khôi phục kho. Vui lòng không tắt máy…";
            stopped = true;
            checkInbox.Stop();
            tray.Visible = false;
            lan?.Dispose();
            await server.StopForMoveAsync();
            string saved = await WarehouseStorage.RestoreOffline(home, candidate, profileRoot);
            MessageBox.Show(this, $"Đã khôi phục kho từ {Path.GetFileName(backup)}.\n\nTrạng thái trước khi khôi phục được lưu tại\n{saved}\n\nMở lại ứng dụng để sử dụng.", "Khôi phục kho");
        }
        catch (Exception ex)
        {
            MessageBox.Show(this, ex.Message + "\nKho hiện tại được giữ nguyên." + (stopped ? " Mở lại ứng dụng để tiếp tục." : ""),
                "Chưa khôi phục được", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
        finally
        {
            try { if (candidate != null) File.Delete(candidate); } catch (IOException) { }
            movingData = false;
            if (stopped) { stopping = true; Close(); }
            else
            {
                settings.Enabled = reload.Enabled = view.Enabled = recovery.Enabled = backups.Enabled = true;
                timer.Start();
                status.Text = label;
                RefreshLanLabel();
            }
        }
    }

    async Task ChooseDataFolderAsync(CoreWebView2 core, Uri serverUrl)
    {
        try
        {
            if (copying || recovering) throw new IOException("Đang sao lưu. Hãy đợi sao lưu hoàn tất rồi thử lại.");
            string current = await AdminSession(core, serverUrl, true);
            string? target = PickDisk(this, "Chọn thư mục trống trên ổ đĩa máy chủ, ví dụ D:\\KhoVatTu");
            if (target == null) return;
            WarehouseStorage.CheckSeparateFolder(home, target);
            string pointer = WarehouseStorage.LocationFile;
            Directory.CreateDirectory(Path.GetDirectoryName(pointer)!);
            WarehouseStorage.CheckWrite(Path.GetDirectoryName(pointer)!);
            if (MessageBox.Show(this,
                $"Chuyển kho từ {home} sang {target}?\n\nMáy trạm sẽ tạm ngắt kết nối. Ứng dụng sẽ dừng máy chủ, sao lưu và kiểm tra bản sao trước khi đổi đường dẫn cho mọi tài khoản Windows. Giữ kho cũ và sao chép cả lịch sử SaoLuu. Thư mục ảnh hoặc sao lưu riêng bên ngoài vẫn ở đường dẫn cũ.\n\nĐảm bảo hai tài khoản Windows có quyền sửa thư mục đích và chỉ người được phép mới đọc được dữ liệu.",
                "Chuyển dữ liệu kho", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
            if (current != await AdminSession(core, serverUrl,true)) throw new UnauthorizedAccessException();
            if (copying || recovering) throw new IOException("Đang sao lưu. Hãy thử lại sau.");
            recovery.Enabled=false;
            movingData = true;
            timer.Stop();
            checkInbox.Stop();
            tray.Visible = false;
            settings.Enabled = reload.Enabled = view.Enabled = false;
            status.Text = "Đang dừng máy chủ và chuyển dữ liệu. Vui lòng không tắt máy…";
            lan?.Dispose();
            await server.StopForMoveAsync();
            await Task.Run(() => WarehouseStorage.MoveOffline(home, target, profileRoot, pointer));
            MessageBox.Show(this, $"Đã lưu kho tại {target}. Mở lại ứng dụng để sử dụng. Bản sao nằm trong thư mục SaoLuu tại nơi mới.", "Đã chuyển dữ liệu");
        }
        catch (Exception ex)
        {
            MessageBox.Show(this, ex.Message + (movingData ? "\nChưa chuyển sang thư mục mới. Giữ nguyên kho cũ và mở lại ứng dụng." : ""),
                "Không thể chuyển dữ liệu", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
        finally
        {
            choosingData = false;
            if (movingData) { movingData = false; stopping = true; Close(); }
        }
    }
}
