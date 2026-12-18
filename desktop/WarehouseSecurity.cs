using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;

namespace InventoryDesktop;

internal static class WarehouseSecurity
{
    // Keep explicit operator groups, SYSTEM, admins and all deny entries. Never
    // change a drive root, user-selected external backup share or photo library.
    static bool BroadAllow(FileSystemAccessRule rule) =>
        rule.AccessControlType == AccessControlType.Allow &&
        rule.IdentityReference is SecurityIdentifier sid &&
        (sid.IsWellKnown(WellKnownSidType.WorldSid) ||
         sid.IsWellKnown(WellKnownSidType.BuiltinUsersSid) ||
         sid.IsWellKnown(WellKnownSidType.AuthenticatedUserSid) ||
         sid.IsWellKnown(WellKnownSidType.BuiltinGuestsSid));

    static IEnumerable<FileSystemAccessRule> Broad(FileSystemSecurity acl) =>
        acl.GetAccessRules(true, true, typeof(SecurityIdentifier)).Cast<FileSystemAccessRule>().Where(BroadAllow);

    public static void Protect(string path)
    {
        var dir = new DirectoryInfo(path);
        if (dir.Parent == null || dir.Attributes.HasFlag(FileAttributes.ReparsePoint))
            throw new IOException("Thư mục dữ liệu cần là thư mục riêng, không phải liên kết.");
        var acl = dir.GetAccessControl(AccessControlSections.Access);
        if (!Broad(acl).Any()) return;
        acl.SetAccessRuleProtection(true, true);
        foreach (var rule in Broad(acl).ToArray()) acl.RemoveAccessRuleSpecific(rule);
        using var identity = WindowsIdentity.GetCurrent();
        foreach (var sid in new[] { identity.User!, new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null),
                                    new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null) })
            acl.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.Modify,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                PropagationFlags.None, AccessControlType.Allow));
        dir.SetAccessControl(acl);
        if (Broad(dir.GetAccessControl()).Any()) throw new IOException("IT cần kiểm tra quyền thư mục " + path);
    }

    public static void CheckPushKey(string home)
    {
        var file = new FileInfo(Path.Combine(home, "push-private.key"));
        if (file.Exists && (file.Attributes.HasFlag(FileAttributes.ReparsePoint) || Broad(file.GetAccessControl()).Any()))
            throw new IOException("Hãy kiểm tra quyền và đường dẫn khóa riêng Web Push trước khi chia sẻ qua HTTPS.");
    }

    // For legacy, code-less recovery, IT pins the reviewed binary and digest
    // together in Program Files. A checksum in Downloads is not a trust anchor.
    public static FileStream ApprovedHelper()
    {
        string folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                                     "BNT Works", "TrungTamVatTu");
        string exe = Path.Combine(folder, "TrungTamVatTu.Desktop.exe");
        string digest = Path.Combine(folder, "SHA256.txt");
        if (!string.Equals(exe, Application.ExecutablePath, StringComparison.OrdinalIgnoreCase) ||
            !File.Exists(digest))
            throw new IOException(@"IT cần kiểm tra và cài EXE cùng SHA256.txt vào Program Files\BNT Works\TrungTamVatTu trước khi xác nhận UAC.");
        foreach (var path in new[] { Path.GetDirectoryName(folder)!, folder, exe, digest })
            if (File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint)) throw new IOException("Không chạy xác nhận qua liên kết.");
        var stream = File.Open(exe, FileMode.Open, FileAccess.Read, FileShare.Read);
        try
        {
            string expected = File.ReadLines(digest).FirstOrDefault()?.Trim().Split(' ')[0] ?? "";
            if (!Convert.ToHexString(SHA256.HashData(stream)).Equals(expected, StringComparison.OrdinalIgnoreCase))
                throw new IOException("SHA-256 của ứng dụng không khớp. Dừng xác nhận và liên hệ IT.");
            return stream;
        }
        catch { stream.Dispose(); throw; }
    }
}
