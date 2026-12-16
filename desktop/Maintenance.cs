using System.Diagnostics;
using System.Text.Json;

namespace InventoryDesktop;

internal sealed partial class InventoryWindow
{
    readonly ToolStripButton backups = new("Sao lưu") { Visible = false };
    string ScheduleFile => Path.Combine(profileRoot, "backup-hours.txt");
    int BackupHours() => File.Exists(ScheduleFile) && int.TryParse(File.ReadAllText(ScheduleFile), out int n)
        && n is 6 or 12 or 24 or 48 ? n : 24;

    void StartBackupTimer()
    {
        timer.Tick += async (_, _) => await RunBackup(false);
        timer.Start();
        _ = RunBackup(false);
    }

    Uri? backupOrigin;
    async void ManageBackups()
    {
        try
        {
            if (backupOrigin == null) return;
            var session = await AdminSession(view.CoreWebView2, backupOrigin, true);
            using var box = new Form { Text = "Sao lưu dữ liệu kho", ClientSize = new Size(685,435),
                StartPosition = FormStartPosition.CenterParent, FormBorderStyle = FormBorderStyle.FixedDialog,
                Font = new Font("Segoe UI",10), MaximizeBox = false, MinimizeBox = false };
            var folder = BackupFolder;
            var cycle = new ComboBox { Left = 185, Top = 15, Width = 75, DropDownStyle = ComboBoxStyle.DropDownList };
            cycle.Items.AddRange(new object[]{6,12,24,48});
            cycle.SelectedItem = BackupHours();
            var save = new Button { Left = 275, Top = 12, Width = 100, Height = 32, Text = "Lưu lịch" };
            var run = new Button { Left = 504, Top = 12, Width = 145, Height = 32, Text = "Sao lưu ngay" };
            var dir = new TextBox { Left = 18, Top = 86, Width = 650, ReadOnly = true, Text = folder };
            var list = new ListView { Left = 18, Top = 123, Width = 650, Height = 243, View = View.Details,
                FullRowSelect = true, MultiSelect = false, HideSelection = false };
            list.Columns.Add("Tên tệp",330);
            list.Columns.Add("Cập nhật",169);
            list.Columns.Add("Dung lượng",111);
            var refresh = new Button { Left = 18, Top = 381, Width = 145, Height = 34, Text = "Làm mới" };
            var export = new Button { Left = 180, Top = 381, Width = 156, Height = 34, Text = "Lưu bản chọn…" };
            var close = new Button { Left = 545, Top = 381, Width = 103, Height = 34, Text = "Đóng", DialogResult = DialogResult.Cancel };
            box.Controls.AddRange(new Control[]{cycle,save,run,dir,list,refresh,export,close,
                new Label { Left=18, Top=17, Width=164, Text="Chu kỳ sao lưu (giờ)" },
                new Label { Left=18, Top=52, Width=644, Text="Sao lưu khi ứng dụng chạy. Bản tự động luân phiên theo ngày, tuần và tháng." }});
            box.CancelButton = close;
            void RefreshList()
            {
                try
                {
                    list.Items.Clear();
                    var auto = Path.Combine(folder,"Auto-"+Environment.MachineName);
                    var files = new[]{folder,auto}.Where(Directory.Exists)
                        .SelectMany(d => new DirectoryInfo(d).GetFiles(d==folder?"Kho-*.db":"*.db"))
                        .OrderByDescending(f=>f.LastWriteTimeUtc);
                    foreach (var f in files)
                        list.Items.Add(new ListViewItem(new[]{f.Name,f.LastWriteTime.ToString("dd/MM/yyyy HH:mm"),$"{f.Length/1048576d:N2} MB"}){Tag=f.FullName});
                }
                catch(Exception ex) { MessageBox.Show(box,ex.Message,"Không đọc được thư mục"); }
            }
            save.Click += (_,_)=>{
                try { File.WriteAllText(ScheduleFile,cycle.SelectedItem!.ToString());MessageBox.Show(box,"Đã lưu chu kỳ sao lưu."); }
                catch(Exception ex){MessageBox.Show(box,ex.Message);}
            };
            run.Click += async (_,_)=>{
                if (copying) {MessageBox.Show(box,"Đang tạo bản sao.");return;}
                run.Enabled=false;
                await RunBackup(true);
                if (!box.IsDisposed){RefreshList();run.Enabled=true;}
            };
            refresh.Click += (_,_)=>RefreshList();
            export.Click += async (_,_)=>{
                if(list.SelectedItems.Count!=1){MessageBox.Show(box,"Vui lòng chọn một bản sao.");return;}
                string src=(string)list.SelectedItems[0].Tag!;
                using var picker=new SaveFileDialog { FileName="Kho-"+DateTime.Now.ToString("yyyyMMdd-HHmmss")+".db", Filter="SQLite|*.db" };
                if(picker.ShowDialog(box)!=DialogResult.OK)return;
                try {
                    if (session != await AdminSession(view.CoreWebView2,backupOrigin,true)) throw new UnauthorizedAccessException();
                    File.Copy(src,picker.FileName,false);MessageBox.Show(box,"Đã lưu bản sao.");
                }
                catch(Exception ex){MessageBox.Show(box,ex.Message);}
            };
            RefreshList();
            box.ShowDialog(this);
        }
        catch (Exception ex) when (ex is UnauthorizedAccessException or HttpRequestException)
        { MessageBox.Show(this,"Cần đăng nhập quản trị toàn kho trên máy lưu dữ liệu.","Quản lý sao lưu"); }
        catch (Exception ex) { MessageBox.Show(this,ex.Message,"Quản lý sao lưu"); }
    }

    async Task CheckUpdate(ToolStripButton button)
    {
        const string releases="https://github.com/bnt1993/LX02-Inventory/releases";
        const string api="https://api.github.com/repos/bnt1993/LX02-Inventory/releases/latest";
        button.Enabled=false;button.Text="Đang kiểm tra…";
        string prompt;
        try
        {
            using var http=new HttpClient {Timeout=TimeSpan.FromSeconds(12)};
            http.DefaultRequestHeaders.UserAgent.ParseAdd("LX02-Inventory/3.7.0");
            using var response=await http.GetAsync(api);
            if(!response.IsSuccessStatusCode)throw new IOException();
            using var doc=JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            if(!Version.TryParse(doc.RootElement.GetProperty("tag_name").GetString()?.TrimStart('v','V'),out var next))
                throw new IOException();
            var installed=typeof(InventoryWindow).Assembly.GetName().Version!;
            if(IsDisposed)return;
            if(next<=installed){MessageBox.Show(this,"Đang dùng bản "+installed.ToString(3)+". Chưa có bản mới hơn.","GitHub");return;}
            prompt=$"Đã có bản {next}. Mở GitHub để tải bản cập nhật? Hãy sao lưu kho và thoát bản cũ trước khi thay tệp.";
        }
        catch(Exception)
        {
            prompt="Không đọc được bản phát hành công khai. Mở GitHub Releases bằng tài khoản đã đăng nhập để kiểm tra?";
        }
        finally
        {
            if(!button.IsDisposed){button.Text="Cập nhật";button.Enabled=true;}
        }
        if(!IsDisposed && MessageBox.Show(this,prompt,"Cập nhật",MessageBoxButtons.YesNo)==DialogResult.Yes)
        {
            try { Process.Start(new ProcessStartInfo(releases){UseShellExecute=true}); }
            catch {MessageBox.Show(this,releases);}
        }
    }
}
