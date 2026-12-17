using System.Diagnostics;
using System.IO.Pipes;
using System.Security.Principal;
using System.Text;
using System.Text.Json;

namespace InventoryDesktop;

// UAC starts only this small confirmation dialog. Nothing from the user profile
// or warehouse is loaded by the elevated instance. It receives no credentials.
internal static class RecoveryApproval
{
    public static bool ValidName(string name) =>
        name.StartsWith("BNT.Admin.", StringComparison.Ordinal) && name.Length == 58 &&
        name[10..].All(Uri.IsHexDigit);

    public static int Confirm(string name)
    {
        try
        {
            using var identity = WindowsIdentity.GetCurrent();
            if (!ValidName(name) || !new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator))
                return 1;
            using var client = new NamedPipeClientStream(".", name, PipeDirection.InOut,
                PipeOptions.Asynchronous, TokenImpersonationLevel.Anonymous);
            client.Connect(10000);
            using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(12));
            var buffer = new byte[4096];
            int length = 0;
            while (length < buffer.Length)
            {
                int n = client.ReadAsync(buffer.AsMemory(length), stop.Token).AsTask().GetAwaiter().GetResult();
                if (n == 0) return 1;
                length += n;
                if (buffer[length-1] == 10) break;
            }
            if (length<2 || buffer[length-1]!=10) return 1;
            var db = new UTF8Encoding(false,true).GetString(buffer,0,length-1);
            if (!Path.IsPathFullyQualified(db) || db.StartsWith(@"\\") ||
                db.Any(char.IsControl) || !db.EndsWith(@"\data.db",StringComparison.OrdinalIgnoreCase)) return 1;
            if (MessageBox.Show($"Cho phép người đang sử dụng máy này đặt mật khẩu mới cho admin và nhận mã dự phòng?\n\nKho được yêu cầu\n{db}\n\nChỉ đồng ý sau khi xác minh người quản lý kho và đường dẫn. Quyền khôi phục lần đầu sẽ kết thúc.",
                "Xác nhận của quản trị viên Windows",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,
                MessageBoxDefaultButton.Button2) != DialogResult.Yes) return 1;
            byte[] actor=Encoding.UTF8.GetBytes(identity.Name);
            if (actor.Length is 0 or >512) return 1;
            using var writer=new BinaryWriter(client,Encoding.UTF8,true);
            writer.Write((ushort)actor.Length);
            writer.Write(actor);
            writer.Flush();
            using var ack = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            return client.ReadAsync(buffer.AsMemory(0,1),ack.Token).AsTask().GetAwaiter().GetResult()==1 && buffer[0]==1 ? 0 : 1;
        }
        catch (Exception) { return 1; }
    }
}

internal sealed partial class InventoryWindow
{
    readonly ToolStripButton recovery = new("Khôi phục admin") { Visible = false };
    bool recovering;

    static void ShowCode(IWin32Window parent, string code, string? backup)
    {
        using var box = new Form { Text="Lưu mã dự phòng", StartPosition=FormStartPosition.CenterParent,
            Font=new Font("Segoe UI",10), FormBorderStyle=FormBorderStyle.FixedDialog,
            MaximizeBox=false, MinimizeBox=false, ClientSize=new Size(595,254) };
        var note = new Label { Left=20,Top=16,Width=555,Height=51,
            Text=(backup==null ? "Đã tạo mã mới." : "Đã đổi mật khẩu. Hãy đăng nhập lại.")+
                " Mã chỉ hiển thị lần này. Lưu vào trình quản lý mật khẩu được công ty cho phép, tách khỏi thư mục kho." };
        var secret=new TextBox { Left=20,Top=76,Width=552,ReadOnly=true,
            Font=new Font("Consolas",12,FontStyle.Bold),Text=code };
        var receipt=new TextBox {Left=20,Top=122,Width=552,Height=58,ReadOnly=true,Multiline=true,
            BorderStyle=BorderStyle.None,Text=backup==null ? "Mã trước đây đã hết hiệu lực." : "Đã sao lưu trước khi đổi mật khẩu tại\r\n"+backup };
        var done=new Button { Left=405,Top=197,Width=168,Height=36,Text="Tôi đã lưu mã", DialogResult=DialogResult.OK };
        box.Controls.AddRange(new Control[] { note,secret,receipt,done });
        box.FormClosing += (_,e) => {
            if (box.DialogResult != DialogResult.OK && MessageBox.Show(box,"Đóng mà chưa lưu mã? Bạn có thể tạo lại sau khi đăng nhập.",
                "Mã dùng một lần",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)
                e.Cancel=true;
        };
        box.ShowDialog(parent);
        secret.Clear();
    }

    async Task<JsonElement> PerformRecovery(object input)
    {
        var options = new ProcessStartInfo(Path.Combine(profileRoot,"bin","TrungTamVatTu.Server.exe"),"--admin-maintenance") {
            UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=profileRoot,
            RedirectStandardInput=true,RedirectStandardOutput=true,StandardOutputEncoding=Encoding.UTF8,
            StandardInputEncoding=new UTF8Encoding(false)
        };
        options.Environment["DB_FILE"]=Path.Combine(home,"data.db");
        using var child=Process.Start(options) ?? throw new IOException("Không mở được công cụ khôi phục.");
        using var timeout=new CancellationTokenSource(TimeSpan.FromMinutes(20));
        try
        {
            await child.StandardInput.WriteAsync(JsonSerializer.Serialize(input));
            child.StandardInput.Close();
            string? line=await child.StandardOutput.ReadLineAsync(timeout.Token);
            if (line!=null && line.StartsWith("APPROVE ",StringComparison.Ordinal))
            {
                string name=line[8..];
                if (!RecoveryApproval.ValidName(name)) throw new IOException("Yêu cầu xác nhận không hợp lệ.");
                using var reviewed = WarehouseSecurity.ApprovedHelper();
                var uac=new ProcessStartInfo(Application.ExecutablePath) {
                    UseShellExecute=true,Verb="runas",WorkingDirectory=Environment.SystemDirectory
                };
                uac.ArgumentList.Add("--approve-warehouse");
                uac.ArgumentList.Add(name);
                using var helper=Process.Start(uac) ?? throw new IOException("Chưa có xác nhận của Windows.");
                line=await child.StandardOutput.ReadLineAsync(timeout.Token);
            }
            await child.WaitForExitAsync(timeout.Token);
            if (line==null) throw new IOException("Chưa nhận kết quả. Kiểm tra nhật ký và thử đăng nhập trước khi thao tác lại.");
            using var doc=JsonDocument.Parse(line);
            var result=doc.RootElement;
            if (result.TryGetProperty("error",out var error))
                throw new IOException(error.GetString());
            if (child.ExitCode!=0 || !result.TryGetProperty("code",out _)) throw new IOException("Không đọc được kết quả khôi phục.");
            return result.Clone();
        }
        finally { if (!child.HasExited) child.Kill(); }
    }

    async Task TestRecoveryRefusal()
    {
        if (!test) throw new InvalidOperationException();
        try { await PerformRecovery(new {mode="code",id="admin",code="invalid",password="TestOnly!1"}); }
        catch (IOException ex) when (ex.Message.Contains("Không thể xác minh")) { return; }
        throw new IOException("Unexpected recovery result.");
    }

    void ManageRecovery()
    {
        if (backupOrigin==null || recovering || movingData || choosingData || copying || stopping) {
            MessageBox.Show(this,"Đợi thao tác trên máy chính hoàn tất rồi thử lại."); return;
        }
        using var box=new Form {Text="Bảo vệ tài khoản quản trị",Font=new Font("Segoe UI",10),
            ClientSize=new Size(572,496),StartPosition=FormStartPosition.CenterParent,
            FormBorderStyle=FormBorderStyle.FixedDialog,MaximizeBox=false,MinimizeBox=false};
        Label Caption(string text,int top,int height=25) => new() { Left=20,Top=top,Width=532,Height=height,Text=text };
        TextBox Field(int top,bool secret=true) => new() { Left=20,Top=top,Width=530,MaxLength=96,UseSystemPasswordChar=secret };
        var mode=new ComboBox { Left=20,Top=41,Width=530,DropDownStyle=ComboBoxStyle.DropDownList };
        mode.Items.AddRange(new object[]{"Dùng mã dự phòng","Kho cũ chưa có mã · Xác nhận của IT","Tạo hoặc thay mã dự phòng"});
        var info=Caption("",81,64);
        var id=Field(167,false); id.Text="admin"; id.MaxLength=32;
        var code=Field(227);
        var codeLabel=Caption("Mã dự phòng dùng một lần",204);
        var pass=Field(287);
        var passLabel=Caption("",264);
        var repeat=Field(347);
        var repeatLabel=Caption("Nhập lại mật khẩu mới",324);
        var path=Caption("Kho hiện tại · "+home,385,40);path.AutoEllipsis=true;
        var go=new Button{Left=320,Top=440,Width=230,Height=36};
        var cancel=new Button{Left=202,Top=440,Width=105,Height=36,Text="Hủy",DialogResult=DialogResult.Cancel};
        box.Controls.AddRange(new Control[]{Caption("Phương thức",15),mode,info,Caption("ID quản trị toàn kho",144),
            id,codeLabel,code,passLabel,pass,repeatLabel,repeat,path,go,cancel});
        box.CancelButton=cancel;
        mode.SelectedIndexChanged+=(_,_)=>{
            int m=mode.SelectedIndex;
            pass.Clear(); repeat.Clear(); code.Clear();
            if(m==1) id.Text="admin";
            id.ReadOnly=m==1;
            code.Visible=codeLabel.Visible=m==0;
            repeat.Visible=repeatLabel.Visible=m!=2;
            passLabel.Text=m==2 ? "Mật khẩu hiện tại" : "Mật khẩu mới · Từ 8 ký tự, có chữ hoa, số và ký tự đặc biệt";
            go.Text=m==2?"Tạo mã mới":m==1?"Yêu cầu IT xác nhận":"Đặt lại mật khẩu";
            info.Text=m==2 ? "Đăng nhập tài khoản quản trị trên máy này trước. Tạo mã mới sẽ vô hiệu hóa mã cũ." :
                (m==1?"Chỉ dùng một lần khi nâng cấp kho có duy nhất admin. IT xác nhận trên máy này trong 3 phút. ":"Mỗi mã chỉ dùng được một lần. ")+
                "Ứng dụng sẽ sao lưu kho, kết thúc các phiên của tài khoản và cấp mã mới.";
        };
        mode.SelectedIndex=0;
        bool busy=false;
        box.FormClosing+=(_,e)=>{ if(busy)e.Cancel=true; };
        go.Click+=async (_,_)=>{
            if(busy)return;
            int m=mode.SelectedIndex;
            if(id.Text.Trim().Length<2 || pass.Text.Length<1 || (m==0 && code.Text.Trim().Length==0) ||
                (m!=2 && (pass.Text.Length<8 || pass.Text!=repeat.Text))) {
                MessageBox.Show(box,"Kiểm tra ID, thông tin xác minh và hai lần nhập mật khẩu."); return;
            }
            if (m!=2 && MessageBox.Show(box,$"Đặt lại mật khẩu cho {id.Text.Trim()} tại kho này?\n{home}",
                "Xác nhận kho",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes) return;
            busy=true; recovering=true;
            foreach(Control c in box.Controls) c.Enabled=false;
            info.Text="Đang xác minh và xử lý. Vui lòng không đóng ứng dụng.";
            try
            {
                string sid=m==2 ? await AdminSession(view.CoreWebView2,backupOrigin,true) : "";
                var result=await PerformRecovery(new {mode=m==2?"issue":m==1?"legacy":"code",
                    id=id.Text.Trim(),code=code.Text,password=pass.Text,sid});
                busy=false;
                ShowCode(box,result.GetProperty("code").GetString()!,result.GetProperty("backup").GetString());
                box.Close();
                if(m!=2) view.Reload();
            }
            catch(Exception ex)
            {
                string msg=ex is UnauthorizedAccessException or HttpRequestException ?
                    "Đăng nhập bằng tài khoản quản trị toàn kho trước khi tạo mã." :
                    ex is System.ComponentModel.Win32Exception ? "Windows chưa xác nhận. Liên hệ IT để phê duyệt." : ex.Message;
                MessageBox.Show(box,msg,"Kiểm tra khôi phục",MessageBoxButtons.OK,MessageBoxIcon.Warning);
                info.Text="Kiểm tra thông tin trước khi thử lại. Chỉ dùng trên máy lưu kho.";
            }
            finally
            {
                busy=false;recovering=false;
                if(!box.IsDisposed) {
                    code.Clear();pass.Clear();repeat.Clear();
                    foreach(Control c in box.Controls)c.Enabled=true;
                }
            }
        };
        box.ShowDialog(this);
    }
}
