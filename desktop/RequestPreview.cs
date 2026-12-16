
namespace InventoryDesktop;

// A Windows balloon truncates long messages. This window shows the actual queue
// without taking the keyboard away from the user's current application.
internal sealed class RequestPreview : Form
{
    protected override bool ShowWithoutActivation => true;
    readonly Label heading = new() { Dock = DockStyle.Top, Height = 42, ForeColor = Color.White,
        BackColor = Color.FromArgb(56, 67, 202), TextAlign = ContentAlignment.MiddleLeft, Padding = new Padding(12,0,0,0) };
    readonly ListView list = new() { Dock = DockStyle.Fill, View = View.Details, FullRowSelect = true,
        MultiSelect = false, BorderStyle = BorderStyle.None, HeaderStyle = ColumnHeaderStyle.Nonclickable, ShowItemToolTips = true };
    readonly System.Windows.Forms.Timer timeout = new() { Interval = 25000 };
    internal int Count => list.Items.Count;
    internal sealed record Payload(string title, string[][] items);

    public RequestPreview(Action open)
    {
        Text = "Yêu cầu vật tư";
        FormBorderStyle = FormBorderStyle.FixedToolWindow;
        ControlBox = false;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        TopMost = true;
        BackColor = Color.White;
        Font = SystemFonts.MessageBoxFont;
        var footer = new FlowLayoutPanel { Dock = DockStyle.Bottom, Height = 42, FlowDirection = FlowDirection.RightToLeft };
        var close = new Button { Text = "Đóng", Width = 85, Height = 34 };
        var view = new Button { Text = "Xem tất cả", Width = 120, Height = 34, BackColor = heading.BackColor, ForeColor = Color.White, FlatStyle = FlatStyle.Flat };
        close.Click += (_, _) => Dismiss();
        view.Click += (_, _) => { Dismiss(); open(); };
        list.DoubleClick += (_, _) => view.PerformClick();
        footer.Controls.AddRange(new Control[]{close,view});
        Controls.Add(list);
        Controls.Add(footer);
        Controls.Add(heading);
        foreach (var name in new[]{"Ca","Người yêu cầu","SAP","Số lượng","Bin"}) list.Columns.Add(name);
        timeout.Tick += (_, _) => { if (!Bounds.Contains(System.Windows.Forms.Cursor.Position)) Dismiss(); };
        FormClosing += (_, e) => { if (e.CloseReason==CloseReason.UserClosing) { e.Cancel=true; Dismiss(); } };
    }

    public void Dismiss()
    {
        timeout.Stop();
        Hide();
        list.Items.Clear();
    }

    public void Present(Payload queue, bool fresh)
    {
        if (queue.items.Length==0) { Dismiss(); return; }
        if (!fresh && !Visible) return;
        var area = Screen.FromPoint(System.Windows.Forms.Cursor.Position).WorkingArea;
        var unit = Math.Max(20, Font.Height+6);
        ClientSize = new Size(Math.Min(area.Width-32,unit*30),
            Math.Min(area.Height-32,84+unit*(Math.Min(queue.items.Length,6)+2)));
        Location = new Point(area.Right-Width-12, area.Bottom-Height-12);
        heading.Text = queue.title;
        list.BeginUpdate();
        list.Items.Clear();
        int[] widths = {15,27,23,18,17};
        for (int i=0;i<widths.Length;i++)
            list.Columns[i].Width = (ClientSize.Width-SystemInformation.VerticalScrollBarWidth-6)*widths[i]/100;
        foreach(var row in queue.items)
            list.Items.Add(new ListViewItem(row) { ToolTipText = string.Join(" · ", row),
                BackColor = list.Items.Count%2==0 ? Color.FromArgb(233,241,255) : Color.White });
        list.EndUpdate();
        if (!Visible) Show();
        if (fresh) { timeout.Stop(); timeout.Start(); }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) timeout.Dispose();
        base.Dispose(disposing);
    }
}
