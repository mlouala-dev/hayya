using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("Hayya")]
[assembly: AssemblyDescription("Contemplative artificial life screensaver")]
[assembly: AssemblyCompany("Hayya")]
[assembly: AssemblyProduct("Hayya")]
[assembly: AssemblyVersion("0.1.0.0")]
[assembly: AssemblyFileVersion("0.1.0.0")]

namespace Hayya
{
    internal static class Bootstrap
    {
        internal static string RuntimeRoot;
        internal static string DiagnosticReport;
        [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr LoadLibrary(string fileName);

        [STAThread]
        private static int Main(string[] args)
        {
            bool panelPreview = false;
            try
            {
                var options = Options.Parse(args);
                panelPreview = options.Preview;
                DiagnosticReport = options.Report;
                string dataRoot = options.DataRoot ?? Environment.GetEnvironmentVariable("HAYYA_DATA_ROOT") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Hayya");
                if (options.Settings)
                {
                    try { return NativeSettings.Run(options, dataRoot); }
                    catch (Exception error) {
                        if (DiagnosticReport != null) File.WriteAllText(DiagnosticReport, new JavaScriptSerializer().Serialize(new { ok = false, error = error.ToString(), phase = "native-settings" }));
                        else MessageBox.Show(error.Message, "Hayya settings", MessageBoxButtons.OK, MessageBoxIcon.Error);
                        return 1;
                    }
                }
                RuntimeRoot = Path.Combine(dataRoot, "runtime", BuildInfo.AssetHash);
                Directory.CreateDirectory(RuntimeRoot);
                ExtractResource("Hayya.Core.dll", "Microsoft.Web.WebView2.Core.dll");
                ExtractResource("Hayya.WinForms.dll", "Microsoft.Web.WebView2.WinForms.dll");
                ExtractResource("Hayya.Loader.dll", "WebView2Loader.dll");
                AppDomain.CurrentDomain.AssemblyResolve += delegate(object sender, ResolveEventArgs eventArgs)
                {
                    string candidate = Path.Combine(RuntimeRoot, new AssemblyName(eventArgs.Name).Name + ".dll");
                    return File.Exists(candidate) ? Assembly.LoadFrom(candidate) : null;
                };
                if (LoadLibrary(Path.Combine(RuntimeRoot, "WebView2Loader.dll")) == IntPtr.Zero)
                    throw new InvalidOperationException("The bundled WebView2 loader could not be loaded. Error " + Marshal.GetLastWin32Error());
                string webRoot = options.WebRoot;
                if (webRoot == null)
                {
                    webRoot = Path.Combine(RuntimeRoot, "web");
                    if (!File.Exists(Path.Combine(webRoot, ".complete")))
                    {
                        Directory.CreateDirectory(webRoot);
                        using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("Hayya.Web.zip"))
                        using (var archive = new ZipArchive(stream, ZipArchiveMode.Read))
                        {
                            foreach (var entry in archive.Entries)
                            {
                                if (String.IsNullOrEmpty(entry.Name)) continue;
                                string destination = Path.GetFullPath(Path.Combine(webRoot, entry.FullName));
                                if (!destination.StartsWith(Path.GetFullPath(webRoot) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                                    throw new InvalidDataException("Invalid bundled asset path.");
                                Directory.CreateDirectory(Path.GetDirectoryName(destination));
                                using (var input = entry.Open())
                                using (var output = File.Create(destination)) input.CopyTo(output);
                            }
                        }
                        File.WriteAllText(Path.Combine(webRoot, ".complete"), BuildInfo.AssetHash);
                    }
                }
                if (!File.Exists(Path.Combine(webRoot, "index.html"))) throw new FileNotFoundException("Hayya's web/index.html is missing.");
                return Run(options, webRoot, dataRoot);
            }
            catch (Exception error)
            {
                if (DiagnosticReport != null)
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(DiagnosticReport));
                    File.WriteAllText(DiagnosticReport, new JavaScriptSerializer().Serialize(new { ok = false, error = error.ToString(), phase = "native-startup" }));
                    return 1;
                }
                if (!panelPreview) MessageBox.Show(error.Message + "\n\nHayya requires Windows 10/11, .NET Framework 4.7.2 or newer, and Microsoft Edge WebView2 Runtime.\nhttps://developer.microsoft.com/microsoft-edge/webview2/", "Hayya", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
        }

        private static void ExtractResource(string resource, string fileName)
        {
            string path = Path.Combine(RuntimeRoot, fileName);
            if (File.Exists(path)) return;
            using (var input = Assembly.GetExecutingAssembly().GetManifestResourceStream(resource))
            using (var output = File.Create(path)) input.CopyTo(output);
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static int Run(Options options, string webRoot, string dataRoot)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            var runner = new Runner(options, webRoot, dataRoot);
            Application.Run(runner);
            return runner.ExitCode;
        }
    }

    internal sealed class Options
    {
        public bool Debug, Settings, Preview, SelfTest, BenchmarkFullscreen;
        public IntPtr Parent;
        public string WebRoot, DataRoot, Report, BenchmarkSpec;
        public int BenchmarkWidth = 1920, BenchmarkHeight = 1080;
        public static Options Parse(string[] args)
        {
            var result = new Options();
            for (int i = 0; i < args.Length; i++)
            {
                string argument = args[i].ToLowerInvariant();
                if (argument == "-debug" || argument == "--debug" || argument == "/d") result.Debug = true;
                else if (argument == "--web-root" && i + 1 < args.Length) result.WebRoot = Path.GetFullPath(args[++i]);
                else if (argument == "--data-root" && i + 1 < args.Length) result.DataRoot = Path.GetFullPath(args[++i]);
                else if (argument == "--self-test" && i + 1 < args.Length) { result.SelfTest = true; result.Report = Path.GetFullPath(args[++i]); }
                else if (argument == "--benchmark" && i + 1 < args.Length) result.BenchmarkSpec = Path.GetFullPath(args[++i]);
                else if (argument == "--report" && i + 1 < args.Length) result.Report = Path.GetFullPath(args[++i]);
                else if (argument == "--width" && i + 1 < args.Length) result.BenchmarkWidth = Math.Max(320, Math.Min(16384, Int32.Parse(args[++i])));
                else if (argument == "--height" && i + 1 < args.Length) result.BenchmarkHeight = Math.Max(240, Math.Min(16384, Int32.Parse(args[++i])));
                else if (argument == "--benchmark-fullscreen") result.BenchmarkFullscreen = true;
                else if (argument == "/c" || argument.StartsWith("/c:") || argument == "--settings") {
                    result.Settings = true;
                    long handle;
                    if (argument.StartsWith("/c:") && Int64.TryParse(argument.Substring(3), out handle)) result.Parent = new IntPtr(handle);
                    else if (argument == "/c" && i + 1 < args.Length && Int64.TryParse(args[i+1], out handle)) { result.Parent = new IntPtr(handle); i++; }
                }
                else if (argument.StartsWith("/p"))
                {
                    string handle = argument.Length > 3 && argument[2] == ':' ? argument.Substring(3) : (i + 1 < args.Length ? args[++i] : "0");
                    long value;
                    if (!Int64.TryParse(handle, out value) || value == 0) throw new ArgumentException("/p requires a preview window handle.");
                    result.Preview = true; result.Parent = new IntPtr(value);
                }
                else if (argument != "/s" && argument != "-s") throw new ArgumentException("Unknown argument: " + args[i]);
            }
            if (result.BenchmarkSpec != null && result.Report == null) throw new ArgumentException("--benchmark requires --report PATH.");
            if (result.BenchmarkSpec != null && result.SelfTest) throw new ArgumentException("Choose either --benchmark or --self-test.");
            return result;
        }
    }

    internal sealed class Runner : ApplicationContext
    {
        [DllImport("kernel32.dll")] private static extern uint SetThreadExecutionState(uint flags);
        internal readonly Options Options;
        internal readonly string WebRoot;
        internal readonly SettingsStore Store;
        internal readonly Task<CoreWebView2Environment> EnvironmentTask;
        internal readonly List<SceneForm> Scenes = new List<SceneForm>();
        internal int ExitCode;
        internal bool DisplaySleepInhibited;
        private bool exiting;
        internal Runner(Options options, string webRoot, string dataRoot)
        {
            Options = options; WebRoot = webRoot;
            Store = new SettingsStore(dataRoot);
            if (options.Report != null) Directory.CreateDirectory(Path.GetDirectoryName(options.Report));
            if (options.BenchmarkSpec != null) DisplaySleepInhibited = SetThreadExecutionState(0x80000003) != 0;
            var environmentOptions = options.BenchmarkSpec == null ? null : new CoreWebView2EnvironmentOptions("--enable-precise-memory-info --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows");
            EnvironmentTask = CoreWebView2Environment.CreateAsync(null, Path.Combine(dataRoot, "profile"), environmentOptions);
            if (options.Preview || options.Debug || options.Settings || options.SelfTest || options.BenchmarkSpec != null)
                ShowScene(Screen.PrimaryScreen.Bounds);
            else foreach (var screen in Screen.AllScreens) ShowScene(screen.Bounds);
        }
        private void ShowScene(Rectangle bounds)
        {
            var form = new SceneForm(this, bounds);
            Scenes.Add(form);
            form.FormClosed += delegate { if (!exiting) CloseAll(); };
            form.Show();
        }
        internal void CloseAll()
        {
            if (exiting) return;
            exiting = true;
            if (DisplaySleepInhibited) SetThreadExecutionState(0x80000000);
            foreach (var form in Scenes.ToArray()) if (!form.IsDisposed) form.Close();
            ExitThread();
        }
        internal void Fail(Exception error)
        {
            ExitCode = 1;
            if (Options.SelfTest || Options.BenchmarkSpec != null) File.WriteAllText(Options.Report, new JavaScriptSerializer().Serialize(new { ok = false, error = error.ToString(), phase = "native-runtime" }));
            else if (!Options.Preview) MessageBox.Show(error.Message + "\n\nInstall Microsoft Edge WebView2 Runtime if it is missing.", "Hayya", MessageBoxButtons.OK, MessageBoxIcon.Error);
            CloseAll();
        }
    }

    internal sealed class SceneForm : Form
    {
        private readonly Runner runner;
        private readonly WebView2 view;
        private Timer parentTimer;
        private Timer testTimer;
        private Timer settingsTimer;
        private MemoryStream legacyMod;
        private const int MaxModBytes = 32 * 1024 * 1024;
        private const int ModChunkBytes = 64 * 1024;
        private bool modImportBusy;
        private int modNavigationGeneration;
        [DllImport("user32.dll")] private static extern IntPtr SetParent(IntPtr child, IntPtr parent);
        [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr window, int index);
        [DllImport("user32.dll")] private static extern int SetWindowLong(IntPtr window, int index, int value);
        [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr window, out RECT rectangle);
        [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr window);
        [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
        [StructLayout(LayoutKind.Sequential)] private struct RECT { public int Left, Top, Right, Bottom; }

        internal SceneForm(Runner runner, Rectangle bounds)
        {
            this.runner = runner;
            Text = runner.Options.Settings ? "Hayya · Settings" : "Hayya";
            BackColor = Color.FromArgb(9, 10, 13);
            StartPosition = FormStartPosition.Manual;
            AutoScaleMode = AutoScaleMode.Dpi;
            if (runner.Options.BenchmarkSpec != null && runner.Options.BenchmarkFullscreen)
            {
                FormBorderStyle = FormBorderStyle.None; Bounds = bounds; ShowInTaskbar = false;
            }
            else if (runner.Options.Debug || runner.Options.Settings || runner.Options.SelfTest || runner.Options.BenchmarkSpec != null)
            {
                Size = runner.Options.BenchmarkSpec == null ? new Size(1100, 760) : new Size(runner.Options.BenchmarkWidth, runner.Options.BenchmarkHeight);
                Location = new Point(bounds.Left + Math.Max(0, (bounds.Width - Width) / 2), bounds.Top + Math.Max(0, (bounds.Height - Height) / 2));
            }
            else { FormBorderStyle = FormBorderStyle.None; Bounds = bounds; TopMost = !runner.Options.Preview; ShowInTaskbar = false; }
            if (runner.Options.BenchmarkSpec != null) TopMost = true;
            view = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = BackColor };
            Controls.Add(view);
            Shown += async delegate { await InitializeView(); };
            FormClosed += delegate
            {
                modNavigationGeneration++;
                if (parentTimer != null) parentTimer.Dispose();
                if (testTimer != null) testTimer.Dispose();
                if (settingsTimer != null) settingsTimer.Dispose();
                if (legacyMod != null) legacyMod.Dispose();
                view.Dispose();
                if (!runner.Options.Debug && !runner.Options.Settings && !runner.Options.Preview && runner.Options.BenchmarkSpec == null) Cursor.Show();
            };
        }
        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            if (!runner.Options.Preview) return;
            SetParent(Handle, runner.Options.Parent);
            SetWindowLong(Handle, -16, (GetWindowLong(Handle, -16) | 0x40000000) & ~unchecked((int)0x80000000));
            parentTimer = new Timer { Interval = 250 };
            parentTimer.Tick += delegate
            {
                if (!IsWindow(runner.Options.Parent)) { runner.CloseAll(); return; }
                RECT rectangle;
                if (GetClientRect(runner.Options.Parent, out rectangle)) Bounds = new Rectangle(0, 0, rectangle.Right, rectangle.Bottom);
            };
            parentTimer.Start();
        }
        private async Task InitializeView()
        {
            try
            {
                await view.EnsureCoreWebView2Async(await runner.EnvironmentTask);
                var core = view.CoreWebView2;
                core.SetVirtualHostNameToFolderMapping("hayya.local", runner.WebRoot, CoreWebView2HostResourceAccessKind.Deny);
                core.Settings.AreDevToolsEnabled = runner.Options.Debug;
                core.Settings.AreDefaultContextMenusEnabled = runner.Options.Debug;
                core.Settings.AreBrowserAcceleratorKeysEnabled = runner.Options.Debug;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.IsZoomControlEnabled = runner.Options.Debug;
                core.Settings.IsBuiltInErrorPageEnabled = false;
                core.Settings.IsPasswordAutosaveEnabled = false;
                core.Settings.IsGeneralAutofillEnabled = false;
                core.NewWindowRequested += delegate(object sender, CoreWebView2NewWindowRequestedEventArgs e) { e.Handled = true; };
                core.PermissionRequested += delegate(object sender, CoreWebView2PermissionRequestedEventArgs e) { e.State = CoreWebView2PermissionState.Deny; };
                core.DownloadStarting += delegate(object sender, CoreWebView2DownloadStartingEventArgs e) { e.Cancel = true; };
                core.NavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs e)
                {
                    Uri uri;
                    e.Cancel = !Uri.TryCreate(e.Uri, UriKind.Absolute, out uri) || uri.Host != "hayya.local" || uri.Scheme != "https";
                    if (!e.Cancel) modNavigationGeneration++;
                };
                core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
                core.WebResourceRequested += delegate(object sender, CoreWebView2WebResourceRequestedEventArgs e)
                {
                    Uri uri;
                    if (!Uri.TryCreate(e.Request.Uri, UriKind.Absolute, out uri) || (uri.Scheme != "data" && uri.Scheme != "blob" && !(uri.Scheme == "https" && uri.Host == "hayya.local")))
                        e.Response = core.Environment.CreateWebResourceResponse(new MemoryStream(new byte[0]), 403, "Offline only", "Content-Type: text/plain");
                };
                core.WebMessageReceived += async delegate(object sender, CoreWebView2WebMessageReceivedEventArgs e)
                {
                    try
                    {
                        var serializer = new JavaScriptSerializer { MaxJsonLength = 64 * 1024 * 1024 };
                        object payload = serializer.DeserializeObject(e.WebMessageAsJson);
                        if (payload is string) { if ((string)payload == "hayya-close") runner.CloseAll(); return; }
                        var message = payload as Dictionary<string, object>;
                        if (message == null || !message.ContainsKey("type")) return;
                        string type = Convert.ToString(message["type"]);
                        if (type == "native-settings" && runner.Options.BenchmarkSpec == null && new Uri(e.Source).GetLeftPart(UriPartial.Authority) == "https://hayya.local") {
                            ReplySettings(core, message);
                            return;
                        }
                        if (runner.Options.BenchmarkSpec != null && type == "hayya-benchmark-progress")
                        {
                            File.WriteAllText(runner.Options.Report + ".progress.json", serializer.Serialize(message.ContainsKey("progress") ? message["progress"] : message));
                            return;
                        }
                        if (runner.Options.BenchmarkSpec != null && type == "hayya-benchmark-error")
                        {
                            runner.Fail(new InvalidOperationException(Convert.ToString(message.ContainsKey("error") ? message["error"] : "Benchmark JavaScript failed.")));
                            return;
                        }
                        if (runner.Options.BenchmarkSpec != null && type == "hayya-benchmark-result")
                        {
                            var report = message.ContainsKey("report") ? message["report"] as Dictionary<string, object> : null;
                            if (report == null) { runner.Fail(new InvalidDataException("Benchmark returned no report.")); return; }
                            report["nativeHost"] = new { runtime = "WebView2", version = core.Environment.BrowserVersionString, operatingSystem = Environment.OSVersion.ToString(), logicalProcessors = Environment.ProcessorCount, process64Bit = Environment.Is64BitProcess, physicalWindowWidth = Width, physicalWindowHeight = Height, fullscreen = runner.Options.BenchmarkFullscreen, foregroundRequested = true, topMost = TopMost, displaySleepInhibitedDuringBenchmark = runner.DisplaySleepInhibited, backgroundThrottlingDisabledForBenchmark = true };
                            serializer.MaxJsonLength = Int32.MaxValue;
                            File.WriteAllText(runner.Options.Report, serializer.Serialize(report));
                            if (!report.ContainsKey("ok") || !Convert.ToBoolean(report["ok"])) runner.ExitCode = 1;
                            if (testTimer != null) testTimer.Stop();
                            runner.CloseAll();
                            return;
                        }
                        if (type == "importMod")
                        {
                            if (runner.Options.BenchmarkSpec == null) await ImportModAsync(core);
                        }
                        else if (type == "importSettings")
                        {
                            using (var dialog = new OpenFileDialog { Title = "Import Hayya settings", Filter = "Hayya settings (*.json)|*.json", CheckFileExists = true })
                            {
                                if (dialog.ShowDialog(this) != DialogResult.OK) return;
                                if (new FileInfo(dialog.FileName).Length > 1024 * 1024) throw new InvalidDataException("Settings file is too large.");
                                string json = File.ReadAllText(dialog.FileName);
                                await core.ExecuteScriptAsync("window.hayyaImportSettings(" + serializer.Serialize(json) + ")");
                            }
                        }
                        else if ((type == "exportSettings" || type == "exportBenchmark") && message.ContainsKey("json"))
                        {
                            bool benchmarkExport = type == "exportBenchmark";
                            using (var dialog = new SaveFileDialog { Title = benchmarkExport ? "Export Hayya benchmark" : "Export Hayya settings", Filter = benchmarkExport ? "Hayya benchmark (*.json)|*.json" : "Hayya settings (*.json)|*.json", FileName = benchmarkExport ? "hayya-benchmark.json" : "hayya-settings.json", DefaultExt = "json", AddExtension = true })
                            {
                                if (dialog.ShowDialog(this) == DialogResult.OK) File.WriteAllText(dialog.FileName, Convert.ToString(message["json"]));
                            }
                        }
                    }
                    catch (Exception error) { if (runner.Options.BenchmarkSpec != null) runner.Fail(error); else MessageBox.Show(this, error.Message, "Hayya settings", MessageBoxButtons.OK, MessageBoxIcon.Warning); }
                };
                bool passiveSaver = !runner.Options.Debug && !runner.Options.Settings && !runner.Options.Preview && !runner.Options.SelfTest && runner.Options.BenchmarkSpec == null;
                string bridge = "window.HayyaNative={close:function(){chrome.webview.postMessage('hayya-close')},isDream:function(){return false}};";
                if (runner.Options.BenchmarkSpec == null) {
                    bridge += "window.HayyaNative.windowsSettings=true;";
                    var lastWrite = File.GetLastWriteTimeUtc(runner.Store.StatePath);
                    settingsTimer = new Timer { Interval = 750 };
                    settingsTimer.Tick += delegate {
                        var updated = File.GetLastWriteTimeUtc(runner.Store.StatePath);
                        if (updated != lastWrite) {
                            lastWrite = updated;
                            if (core.Source.StartsWith("https://hayya.local/")) core.PostWebMessageAsString("hayya-settings-changed");
                        }
                    };
                    settingsTimer.Start();
                }
                if (passiveSaver) bridge += "(()=>{const start=performance.now();let origin=null;const close=()=>{if(performance.now()-start>1200)chrome.webview.postMessage('hayya-close')};addEventListener('keydown',close,true);addEventListener('pointerdown',close,true);addEventListener('wheel',close,true);addEventListener('pointermove',e=>{if(!origin){origin={x:e.screenX,y:e.screenY};return}if(Math.hypot(e.screenX-origin.x,e.screenY-origin.y)>6)close()},true)})();";
                await core.AddScriptToExecuteOnDocumentCreatedAsync(bridge);
                if (passiveSaver) Cursor.Hide();
                if (runner.Options.BenchmarkSpec != null)
                {
                    var serializer = new JavaScriptSerializer { MaxJsonLength = Int32.MaxValue };
                    string specification = File.ReadAllText(runner.Options.BenchmarkSpec);
                    var specificationObject = serializer.DeserializeObject(specification) as Dictionary<string, object>;
                    int timeout = specificationObject != null && specificationObject.ContainsKey("timeoutMs") ? Convert.ToInt32(specificationObject["timeoutMs"]) : 300000;
                    testTimer = new Timer { Interval = Math.Max(1000, Math.Min(Int32.MaxValue, timeout)) };
                    testTimer.Tick += delegate { runner.Fail(new TimeoutException("Native benchmark deadline exceeded. Inspect " + runner.Options.Report + ".progress.json and .status.txt.")); };
                    testTimer.Start();
                    File.WriteAllText(runner.Options.Report + ".status.txt", "WebView2 initialized " + DateTime.UtcNow.ToString("o") + "\n");
                    string diagnosticBridge = "(()=>{const send=error=>chrome.webview.postMessage({type:'hayya-benchmark-error',error:String(error)});addEventListener('error',e=>send(e.message+' at '+e.filename+':'+e.lineno));addEventListener('unhandledrejection',e=>send(e.reason?.stack||e.reason));addEventListener('keydown',e=>{if(e.key==='Escape')send('Benchmark cancelled with Escape')});addEventListener('hayya-benchmark-progress',e=>chrome.webview.postMessage({type:'hayya-benchmark-progress',progress:e.detail}));})();";
                    await core.AddScriptToExecuteOnDocumentCreatedAsync(diagnosticBridge);
                    core.NavigationCompleted += async delegate(object sender, CoreWebView2NavigationCompletedEventArgs e)
                    {
                        if (!e.IsSuccess) { runner.Fail(new InvalidOperationException("Benchmark navigation failed: " + e.WebErrorStatus)); return; }
                        File.AppendAllText(runner.Options.Report + ".status.txt", "Navigation completed " + DateTime.UtcNow.ToString("o") + "\n");
                        BringToFront(); Activate(); view.Focus();
                        await Task.Delay(300);
                        view.Focus();
                        string script = "(()=>{const specification=" + specification + ";const deadline=performance.now()+15000;function start(){const api=window.hayya?.benchmark;if(api?.run){chrome.webview.postMessage({type:'hayya-benchmark-progress',progress:{phase:'controller-ready',at:Date.now()}});api.run(specification).then(report=>chrome.webview.postMessage({type:'hayya-benchmark-result',report}),error=>chrome.webview.postMessage({type:'hayya-benchmark-error',error:error?.stack||String(error)}));}else if(performance.now()<deadline)setTimeout(start,50);else chrome.webview.postMessage({type:'hayya-benchmark-error',error:'Benchmark controller did not load within 15 seconds'});}start();})()";
                        await core.ExecuteScriptAsync(script);
                    };
                }
                if (runner.Options.SelfTest)
                {
                    testTimer = new Timer { Interval = 20000 };
                    testTimer.Tick += delegate { runner.Fail(new TimeoutException("WebView smoke test timed out.")); };
                    testTimer.Start();
                    core.NavigationCompleted += async delegate(object sender, CoreWebView2NavigationCompletedEventArgs e)
                    {
                        if (!e.IsSuccess) { runner.Fail(new InvalidOperationException("Navigation failed: " + e.WebErrorStatus)); return; }
                        await Task.Delay(1500);
                        await core.ExecuteScriptAsync("window.__hayyaSmoke={start:performance.now(),simulationStart:window.hayya?.simulation?.time||0,frames:0};requestAnimationFrame(function sample(){if(!window.__hayyaSmoke)return;window.__hayyaSmoke.frames++;requestAnimationFrame(sample)});");
                        await Task.Delay(4000);
                        string expectedSettings = runner.Options.Settings ? "true" : "false";
                        string result = await core.ExecuteScriptAsync("(()=>{const sample=window.__hayyaSmoke,elapsed=performance.now()-sample.start,settingsOpen=!!document.querySelector('#settings-dialog[open]');const report={ok:!!document.querySelector('canvas')&&!!window.hayya&&settingsOpen===" + expectedSettings + ",title:document.title,origin:location.origin,modules:document.querySelectorAll('script[type=module]').length,width:innerWidth,height:innerHeight,runtime:'WebView2',visibility:document.visibilityState,focused:document.hasFocus(),settingsOpen,fps:Number(window.hayya?.performance?.fps||(document.querySelector('#stats')?.textContent||'').match(/(\\d+) fps/)?.[1]||0),rafFps:Math.round(sample.frames*10000/elapsed)/10,simulationSeconds:window.hayya?.simulation?.time||0,simulationDelta:Math.round(((window.hayya?.simulation?.time||0)-sample.simulationStart)*100)/100,cells:window.hayya?.simulation?.cells?.length||0};delete window.__hayyaSmoke;return report})()");
                        File.WriteAllText(runner.Options.Report, result);
                        testTimer.Stop();
                        if (!result.Contains("\"ok\":true")) runner.ExitCode = 1;
                        runner.CloseAll();
                    };
                }
                string query = "?native=windows";
                if (runner.Options.BenchmarkSpec != null) query += "&benchmark=1&screensaver=1";
                else
                {
                    if (runner.Options.Debug) query += "&debug=1";
                    if (runner.Options.Settings) query += "&settings=1";
                    else if (!runner.Options.Debug) query += "&screensaver=1";
                }
                if (runner.Options.Preview) query += "&preview=1";
                core.Navigate("https://hayya.local/index.html" + query);
                view.Focus();
            }
            catch (Exception error) { runner.Fail(error); }
        }

        private void ReplySettings(CoreWebView2 core, Dictionary<string, object> message)
        {
            object result = null;
            string error = null;
            var store = runner.Store;
            object body;
            message.TryGetValue("body", out body);
            try {
                switch ((string)message["action"]) {
                    case "read": result = store.Read(); break;
                    case "update": result = store.FromScene((Dictionary<string, object>)body); break;
                    case "size":
                        long length = new FileInfo(store.ArchivePath((string)body)).Length;
                        if (length > MaxModBytes) throw new InvalidDataException("Design exceeds 32 MiB.");
                        result = length;
                        break;
                    case "chunk":
                        var request = (Dictionary<string, object>)body;
                        using (var stream = File.OpenRead(store.ArchivePath((string)request["archive"]))) {
                            stream.Position = Convert.ToInt32(request["offset"]);
                            using (var reader = new BinaryReader(stream))
                                result = Convert.ToBase64String(reader.ReadBytes(48 * 1024));
                        }
                        break;
                    case "begin":
                        if (legacyMod != null) legacyMod.Dispose();
                        legacyMod = new MemoryStream(); break;
                    case "append":
                        byte[] bytes = Convert.FromBase64String((string)body);
                        if (legacyMod == null || bytes.Length > 48 * 1024 || legacyMod.Length + bytes.Length > MaxModBytes)
                            throw new InvalidDataException("Invalid design transfer.");
                        legacyMod.Write(bytes, 0, bytes.Length); break;
                    case "finish":
                        if (legacyMod == null) throw new InvalidDataException("Missing design transfer.");
                        using (var input = legacyMod) {
                            legacyMod = null; input.Position = 0; result = store.StageArchive(input);
                        }
                        break;
                    default: throw new InvalidDataException("Unknown settings request.");
                }
            } catch (Exception ex) { error = ex.Message; }
            core.PostWebMessageAsJson(SettingsStore.Json().Serialize(new { id = message["id"], result = result, error = error }));
        }

        private bool CurrentModTransfer(int generation)
        {
            return modImportBusy && generation == modNavigationGeneration && !IsDisposed && !Disposing && !view.IsDisposed;
        }

        private async Task ModScriptAsync(CoreWebView2 core, int generation, string function, string arguments)
        {
            if (!CurrentModTransfer(generation)) throw new OperationCanceledException("The mod transfer was cancelled.");
            var serializer = new JavaScriptSerializer();
            string script = "(()=>{try{const fn=window[" + serializer.Serialize(function)
                + "];return typeof fn==='function'&&fn(" + arguments + ")!==false}catch(error){return false}})()";
            string accepted = await core.ExecuteScriptAsync(script);
            if (!CurrentModTransfer(generation)) throw new OperationCanceledException("The mod transfer was cancelled.");
            if (accepted != "true") throw new InvalidDataException("The app could not accept this mod transfer.");
        }

        private async Task ImportModAsync(CoreWebView2 core)
        {
            if (modImportBusy || IsDisposed || Disposing) return;
            modImportBusy = true;
            int generation = modNavigationGeneration;
            string id = Guid.NewGuid().ToString("N");
            bool started = false;
            var serializer = new JavaScriptSerializer();
            try
            {
                Exception transferError = null;
                try
                {
                using (var dialog = new OpenFileDialog { Title = "Load a Hayya graphical mod", Filter = "Hayya mod (*.hymod)|*.hymod|ZIP archive (*.zip)|*.zip|All files (*.*)|*.*", CheckFileExists = true })
                {
                    if (dialog.ShowDialog(this) != DialogResult.OK) return;
                    // Read asynchronously in bounded chunks. Do not materialize
                    // a large base64 string or extract files onto the computer.
                    using (var input = new FileStream(dialog.FileName, FileMode.Open, FileAccess.Read, FileShare.Read,
                        ModChunkBytes, FileOptions.Asynchronous | FileOptions.SequentialScan))
                    {
                        if (input.Length <= 0 || input.Length > MaxModBytes)
                            throw new InvalidDataException("Choose a nonempty Hayya mod no larger than 32 MiB.");
                        long expectedSize = input.Length;
                        await ModScriptAsync(core, generation, "hayyaBeginModImport", serializer.Serialize(new { id = id, name = Path.GetFileName(dialog.FileName), size = expectedSize }));
                        started = true;
                        byte[] buffer = new byte[ModChunkBytes];
                        long transferred = 0;
                        int count;
                        while ((count = await input.ReadAsync(buffer, 0, buffer.Length)) > 0)
                        {
                            transferred += count;
                            if (transferred > MaxModBytes || transferred > expectedSize)
                                throw new InvalidDataException("The mod changed size while it was being read.");
                            string chunk = Convert.ToBase64String(buffer, 0, count);
                            await ModScriptAsync(core, generation, "hayyaAppendModImport", serializer.Serialize(id) + "," + serializer.Serialize(chunk));
                        }
                        if (transferred != expectedSize) throw new InvalidDataException("The mod could not be read completely.");
                        await ModScriptAsync(core, generation, "hayyaFinishModImport", serializer.Serialize(id));
                    }
                }
                }
                catch (Exception error) { transferError = error; }
                // The Framework compiler does not support await in catch;
                // report asynchronously after leaving the handler instead.
                if (transferError != null && CurrentModTransfer(generation))
                {
                    if (started)
                    {
                        try { await core.ExecuteScriptAsync("if(window.hayyaAbortModImport)window.hayyaAbortModImport(" + serializer.Serialize(id) + "," + serializer.Serialize(transferError.Message) + ")"); }
                        catch (Exception) { /* The view may have closed while transferring. */ }
                    }
                    if (!IsDisposed && !Disposing)
                        MessageBox.Show(this, transferError.Message, "Hayya graphical mod", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                }
            }
            finally { modImportBusy = false; }
        }
    }
}
