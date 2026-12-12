using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Windows.Forms;

namespace Hayya
{
    using Values = Dictionary<string, object>;
    internal sealed class SettingOption { public object value { get; set; } public string label { get; set; } public override string ToString() { return label; } }
    internal sealed class SettingField
    {
        public string key { get; set; } public string label { get; set; } public string type { get; set; }
        public decimal min { get; set; } public decimal max { get; set; } public decimal step { get; set; }
        public string help { get; set; } public SettingOption[] options { get; set; }
    }
    internal sealed class SettingSection { public string[] keys { get; set; } }
    internal sealed class SettingCategory
    {
        public string title { get; set; } public string id { get; set; }
        public string[] essential { get; set; } public SettingSection[] sections { get; set; }
        public override string ToString() { return title; }
    }
    internal sealed class SettingCatalog
    {
        public Values defaults { get; set; } public SettingField[] fields { get; set; }
        public SettingCategory[] categories { get; set; }
    }
    internal sealed class NativeSettings : Form
    {
        [DllImport("user32.dll")] static extern bool IsWindow(IntPtr handle);
        sealed class DialogOwner : IWin32Window { public IntPtr Handle { get; set; } }
        readonly SettingsStore store;
        readonly SettingCatalog catalog;
        SettingsState state;
        Values draft = new Values();
        readonly Values changes = new Values();
        string modFile, modAction;
        readonly ComboBox category = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Width = 145 };
        readonly TextBox search = new TextBox { Width = 145, AccessibleName = "Search settings" };
        readonly CheckBox advanced = new CheckBox { Text = "Advanced", AutoSize = true };
        readonly FlowLayoutPanel rows = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown, WrapContents = false, AutoScroll = true, Padding = new Padding(12) };
        readonly Button apply = new Button { Text = "Apply", AutoSize = true };
        readonly Label status = new Label { Dock = DockStyle.Bottom, AutoSize = true, Padding = new Padding(12, 0, 0, 4) };
        readonly ToolTip help = new ToolTip();
        readonly Timer poll = new Timer { Interval = 750 };
        static Button ActionButton(string text, Action action)
        {
            var button = new Button { Text = text, AutoSize = true, MinimumSize = new Size(78, 28) };
            button.Click += delegate { action(); };
            return button;
        }
        static Label LabelFor(string text) { return new Label { Text = text, AutoSize = true, Anchor = AnchorStyles.Left }; }
        internal static int Run(Options options, string dataRoot)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (var form = new NativeSettings(new SettingsStore(dataRoot)))
            {
                if (options.SelfTest) form.Shown += delegate {
                    File.WriteAllText(options.Report, SettingsStore.Json().Serialize(new { ok = true, settingsOpen = true, runtime = "Windows Forms", fields = form.catalog.fields.Length }));
                    form.BeginInvoke(new Action(form.Close));
                };
                if (IsWindow(options.Parent)) form.ShowDialog(new DialogOwner { Handle = options.Parent });
                else form.ShowDialog();
            }
            return 0;
        }
        NativeSettings(SettingsStore storage)
        {
            store = storage;
            using (var reader = new StreamReader(Assembly.GetExecutingAssembly().GetManifestResourceStream("Hayya.Settings.json")))
                catalog = SettingsStore.Json().Deserialize<SettingCatalog>(reader.ReadToEnd());
            Text = "Hayya · Settings";
            Font = SystemFonts.MessageBoxFont;
            AutoScaleMode = AutoScaleMode.Dpi;
            StartPosition = FormStartPosition.CenterParent;
            MinimumSize = new Size(520, 360);
            Size = new Size(700, 550);
            var header = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, Padding = new Padding(10) };
            header.Controls.Add(LabelFor("Category")); header.Controls.Add(category);
            category.AccessibleName = "Category";
            header.Controls.Add(LabelFor("Search")); header.Controls.Add(search); header.Controls.Add(advanced);
            category.Items.AddRange(catalog.categories); category.SelectedIndex = 0;
            var footer = new FlowLayoutPanel { Dock = DockStyle.Bottom, AutoSize = true, Padding = new Padding(8), FlowDirection = FlowDirection.RightToLeft };
            var cancel = ActionButton("Cancel", Close);
            var ok = ActionButton("OK", delegate { if (Commit()) Close(); });
            AcceptButton = ok; CancelButton = cancel;
            footer.Controls.Add(cancel); footer.Controls.Add(apply); footer.Controls.Add(ok);
            var menu = new ContextMenuStrip();
            var actions = new Button { Text = "Actions ▾", AutoSize = true };
            actions.Click += delegate { menu.Show(actions, new Point(0, actions.Height)); };
            menu.Items.Add("Import settings…", null, delegate { Guard(Import); });
            menu.Items.Add("Export settings…", null, delegate { Guard(Export); });
            menu.Items.Add("Restore defaults", null, delegate { ReplaceDraft(catalog.defaults); });
            actions.ContextMenuStrip = menu;
            footer.Controls.Add(actions);
            Controls.Add(rows); Controls.Add(status); Controls.Add(footer); Controls.Add(header);
            Reload(store.Read());
            category.SelectedIndexChanged += delegate { Render(); };
            search.TextChanged += delegate { Render(); };
            advanced.CheckedChanged += delegate { Render(); };
            apply.Click += delegate { Commit(); };
            poll.Tick += delegate { try { var next = store.Read(); if (next.revision != state.revision) Reload(next); } catch (IOException error) { status.Text = error.Message; } };
            poll.Start();
            FormClosed += delegate { poll.Dispose(); help.Dispose(); menu.Dispose(); };
        }
        void Guard(Action action)
        {
            try { action(); } catch (Exception ex) { MessageBox.Show(this, ex.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Warning); }
        }
        void Reload(SettingsState next)
        {
            state = next;
            draft = new Values(catalog.defaults);
            SettingsStore.Merge(draft, state.values);
            SettingsStore.Merge(draft, changes);
            status.Text = state.error ?? (state.pending == null ? "" : "The next running scene will validate the selected design.");
            Render();
        }
        void Set(string key, object value)
        {
            draft[key] = value; changes[key] = value; apply.Enabled = true;
        }
        void Render()
        {
            rows.SuspendLayout();
            try {
                while (rows.Controls.Count > 0) rows.Controls[0].Dispose();
                var group = (SettingCategory)category.SelectedItem;
                string query = search.Text.Trim();
                bool searching = query.Length > 0;
                var keys = new HashSet<string>(group.essential);
                if (group.id == "overview") keys.UnionWith(new[] { "colorMode", "factionMode", "maxCells", "qualityMode", "playbackSpeed" });
                if (advanced.Checked) foreach (var section in group.sections) keys.UnionWith(section.keys);
                if (group.id == "designs" && !searching) {
                    rows.Controls.Add(LabelFor(modFile != null ? Path.GetFileName(modFile) : modAction == "" ? "Original Hayya design" : state.name ?? "Original Hayya design"));
                    rows.Controls.Add(ActionButton("Load .hymod…", ChooseMod));
                    rows.Controls.Add(ActionButton("Unload mod", delegate { modFile = null; modAction = ""; Render(); }));
                }
                foreach (var field in catalog.fields) {
                    if (field.key.StartsWith("light")) continue;
                    if (searching ? (field.label + " " + field.help).IndexOf(query, StringComparison.CurrentCultureIgnoreCase) < 0 : !keys.Contains(field.key)) continue;
                    string key = field.key;
                    if (Convert.ToString(draft["colorMode"]) == "light" && new[] { "backgroundColor", "islandColor", "levelColors", "factionColors" }.Contains(key))
                        key = "light" + Char.ToUpperInvariant(key[0]) + key.Substring(1);
                    AddField(field, key);
                }
                if (rows.Controls.Count == 0) rows.Controls.Add(LabelFor("No matching settings."));
                apply.Enabled = changes.Count > 0 || modFile != null || modAction != null;
            } finally { rows.ResumeLayout(); }
        }
        void AddField(SettingField f, string key)
        {
            object value = draft[key];
            var row = new FlowLayoutPanel { AutoSize = true, WrapContents = false, Margin = new Padding(2, 4, 2, 4) };
            var label = LabelFor(f.label); label.AutoSize = false; label.Width = 200; label.Height = 25; label.TextAlign = ContentAlignment.MiddleLeft;
            row.Controls.Add(label);
            Control control;
            if (f.type == "boolean") {
                var check = new CheckBox { Checked = Convert.ToBoolean(value), AutoSize = true, Anchor = AnchorStyles.Left };
                check.CheckedChanged += delegate { Set(key, check.Checked); }; control = check;
            } else if (f.type == "number") {
                decimal factor = f.min >= 0 && f.max <= 1 ? 100 : 1;
                decimal increment = f.step * factor;
                var number = new NumericUpDown { Minimum = f.min * factor, Maximum = f.max * factor, Increment = increment, DecimalPlaces = Math.Max(0, ((Decimal.GetBits(f.step)[3] >> 16) & 255) - (factor == 100 ? 2 : 0)) };
                number.Value = Math.Max(f.min, Math.Min(f.max, Convert.ToDecimal(value))) * factor;
                if (factor == 100 || key.StartsWith("minimumWalkable")) label.Text += " (%)";
                number.ValueChanged += delegate { Set(key, number.Value / factor); }; control = number;
            } else if (f.type == "select") {
                var list = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Width = 150 };
                list.Items.AddRange(f.options); list.SelectedItem = f.options.FirstOrDefault(o => Convert.ToString(o.value) == Convert.ToString(value));
                list.SelectionChangeCommitted += delegate {
                    Set(key, ((SettingOption)list.SelectedItem).value);
                    if (key == "colorMode") BeginInvoke(new Action(Render));
                }; control = list;
            } else {
                string[] colors = f.type == "colors" ? ((IEnumerable)value).Cast<object>().Select(Convert.ToString).ToArray() : new[] { (string)value };
                var palette = new FlowLayoutPanel { Width = 245, AutoSize = true, MaximumSize = new Size(245, 0) };
                for (int i = 0; i < colors.Length; i++) {
                    int index = i;
                    var swatch = new Button { Width = 36, Height = 26, BackColor = ColorTranslator.FromHtml(colors[i]), AccessibleName = f.label + " " + (i + 1) };
                    swatch.Click += delegate {
                        using (var picker = new ColorDialog { Color = swatch.BackColor, FullOpen = true }) {
                            if (picker.ShowDialog(this) != DialogResult.OK) return;
                            colors[index] = "#" + (picker.Color.ToArgb() & 0xFFFFFF).ToString("x6");
                            swatch.BackColor = picker.Color; Set(key, f.type == "colors" ? (object)colors.Clone() : colors[index]);
                        }
                    }; palette.Controls.Add(swatch);
                }
                control = palette;
            }
            control.AccessibleName = f.label; control.AccessibleDescription = f.help;
            help.SetToolTip(label, f.help); help.SetToolTip(control, f.help);
            row.Controls.Add(control); rows.Controls.Add(row);
        }
        void ChooseMod()
        {
            using (var dialog = new OpenFileDialog { Filter = "Hayya design|*.hymod;*.zip" })
                if (dialog.ShowDialog(this) == DialogResult.OK) { modFile = dialog.FileName; modAction = null; Render(); }
        }
        bool Commit()
        {
            try {
                var action = modAction;
                if (modFile != null) using (var input = File.OpenRead(modFile)) action = store.StageArchive(input);
                var next = store.Apply(changes, action);
                changes.Clear(); modFile = modAction = null; Reload(next); return true;
            } catch (Exception ex) { MessageBox.Show(this, ex.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Warning); return false; }
        }
        void ReplaceDraft(Values values)
        {
            foreach (var pair in values) Set(pair.Key, pair.Value);
            Render();
        }
        void Import()
        {
            using (var file = new OpenFileDialog { Filter = "Hayya settings|*.json" }) {
                if (file.ShowDialog(this) != DialogResult.OK) return;
                if (new FileInfo(file.FileName).Length > 1024 * 1024) throw new InvalidDataException("Settings file is too large.");
                var data = SettingsStore.Json().DeserializeObject(File.ReadAllText(file.FileName)) as Values;
                if (data != null && data.ContainsKey("settings")) data = data["settings"] as Values;
                if (data == null) throw new InvalidDataException("Choose a Hayya settings JSON object.");
                var result = new Values(catalog.defaults);
                foreach (var f in catalog.fields) {
                    object v;
                    if (!data.TryGetValue(f.key, out v)) continue;
                    if (f.type == "number" && (v is int || v is long || v is double || v is decimal))
                        result[f.key] = Math.Max(f.min, Math.Min(f.max, Convert.ToDecimal(v)));
                    else if (f.type == "boolean" && v is bool || f.type == "color" && IsColor(v) ||
                        f.type == "select" && f.options.Any(o => Convert.ToString(o.value) == Convert.ToString(v))) result[f.key] = v;
                    else if (f.type == "colors" && v is object[]) {
                        var palette = ((IEnumerable)result[f.key]).Cast<object>().ToArray();
                        var imported = (object[])v;
                        for (int i = 0; i < Math.Min(palette.Length, imported.Length); i++) if (IsColor(imported[i])) palette[i] = imported[i];
                        result[f.key] = palette;
                    }
                }
                ReplaceDraft(result);
            }
        }
        static bool IsColor(object value) { return value is string && Regex.IsMatch((string)value, @"\A#[a-fA-F0-9]{6}\z"); }
        void Export()
        {
            using (var file = new SaveFileDialog { Filter = "Hayya settings|*.json", FileName = "hayya-settings.json" })
                if (file.ShowDialog(this) == DialogResult.OK)
                    File.WriteAllText(file.FileName, SettingsStore.Json().Serialize(new { app = "Hayya", version = 1, settings = draft }));
        }
    }
}
