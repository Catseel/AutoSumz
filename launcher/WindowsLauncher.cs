using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

[assembly: AssemblyTitle("AutoSumz")]
[assembly: AssemblyDescription("AutoSumz local novel analysis launcher")]
[assembly: AssemblyProduct("AutoSumz")]

internal static class Program
{
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AttachConsole(uint processId);

    [STAThread]
    private static int Main(string[] arguments)
    {
        if (arguments.Length != 0)
        {
            AttachConsole(uint.MaxValue); // Attach to an existing parent console, never create one.
            if (arguments.Length <= 2 && arguments[0] == "--verify")
                return Verify(arguments.Length == 2 ? arguments[1] : null);
            Console.Error.WriteLine("Usage: AutoSumz-Windows-x64.exe [--verify [report-file]]");
            return 2;
        }

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (var window = new LauncherWindow()) Application.Run(window);
        return 0;
    }

    private static int Verify(string reportPath)
    {
        int code;
        string message;
        try
        {
            using (var runtime = LocalRuntime.Start(CancellationToken.None, true))
            {
                var html = Read(runtime.Url, "text/html");
                var script = Regex.Match(html, "<script\\b[^>]*\\bsrc=[\"'](/assets/[^\"']+)[\"']", RegexOptions.IgnoreCase);
                if (!html.Contains("AutoSumz") || !script.Success)
                    throw new InvalidDataException("The packaged AutoSumz UI or client entry is missing.");
                var js = Read(new Uri(runtime.Url, script.Groups[1].Value), "javascript");
                var history = Read(new Uri(runtime.Url, "/api/history"), "application/json");
                if (js.Length == 0 || !history.TrimStart().StartsWith("{"))
                    throw new InvalidDataException("The packaged client or history returned an unexpected body.");
            }
            message = "Verified packaged AutoSumz UI, client JavaScript and local history API (each HTTP 200).";
            code = 0;
        }
        catch (Exception error)
        {
            message = "Package verification failed: " + error.Message;
            code = 1;
        }
        var console = code == 0 ? Console.Out : Console.Error;
        console.WriteLine(message);
        if (reportPath != null)
        {
            try
            {
                using (var stream = new FileStream(reportPath, FileMode.CreateNew))
                using (var report = new StreamWriter(stream, new UTF8Encoding(false))) report.WriteLine(message);
            }
            catch (Exception error)
            {
                Console.Error.WriteLine("Could not create the verification report: " + error.Message);
                return 1;
            }
        }
        return code;
    }

    private static string Read(Uri url, string contentType)
    {
        var request = (HttpWebRequest) WebRequest.Create(url);
        request.Proxy = null;
        request.AllowAutoRedirect = false;
        request.Timeout = 8000;
        request.ReadWriteTimeout = 8000;
        using (var response = (HttpWebResponse) request.GetResponse())
        {
            if (response.StatusCode != HttpStatusCode.OK || !response.ContentType.Contains(contentType))
                throw new InvalidDataException("Unexpected response at " + url.AbsolutePath + ": " + response.StatusCode + " " + response.ContentType);
            using (var reader = new StreamReader(response.GetResponseStream())) return reader.ReadToEnd();
        }
    }
}

internal sealed class LocalRuntime : IDisposable
{
    private const string UrlPrefix = "AUTOSUMZ_URL=";
    private readonly string folder;
    private Process child;
    private bool childStarted;
    internal Uri Url { get; private set; }
    internal string LicenseFolder { get { return Path.Combine(folder, "licenses"); } }
    internal bool IsRunning { get { return childStarted && !child.HasExited; } }

    private LocalRuntime()
    {
        folder = Path.Combine(Path.GetTempPath(), "AutoSumz-runtime-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
    }

    internal static LocalRuntime Start(CancellationToken cancellation, bool verify)
    {
        var runtime = new LocalRuntime();
        try
        {
            runtime.Unpack();
            cancellation.ThrowIfCancellationRequested();
            runtime.StartChild(cancellation, verify);
            return runtime;
        }
        catch
        {
            runtime.Dispose();
            throw;
        }
    }

    private void Unpack()
    {
        var archive = Path.Combine(folder, "payload.zip");
        using (var payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("AutoSumz.Payload.zip"))
        {
            if (payload == null) throw new InvalidDataException("Embedded runtime is missing.");
            using (var copy = File.Create(archive)) payload.CopyTo(copy);
        }
        ZipFile.ExtractToDirectory(archive, folder);
        File.Delete(archive);
    }

    private void StartChild(CancellationToken cancellation, bool verify)
    {
        var settings = new ProcessStartInfo
        {
            FileName = Path.Combine(folder, "node.exe"),
            Arguments = "server.mjs --port 0",
            WorkingDirectory = folder,
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            RedirectStandardInput = true
        };
        settings.EnvironmentVariables.Remove("NODE_OPTIONS");
        settings.EnvironmentVariables.Remove("NODE_PATH");
        settings.EnvironmentVariables["AUTOSUMZ_LAUNCHED"] = "1";
        if (verify) settings.EnvironmentVariables["AUTOSUMZ_DATA_DIR"] = Path.Combine(folder, "verification-data");

        var ready = new TaskCompletionSource<string>();
        child = new Process { StartInfo = settings, EnableRaisingEvents = true };
        child.OutputDataReceived += delegate(object sender, DataReceivedEventArgs received)
        {
            if (received.Data != null && received.Data.StartsWith(UrlPrefix, StringComparison.Ordinal))
                ready.TrySetResult(received.Data.Substring(UrlPrefix.Length).Trim());
        };
        child.ErrorDataReceived += delegate { }; // Drain stderr without exposing runtime data.
        child.Exited += delegate { ready.TrySetResult(null); };
        childStarted = child.Start();
        if (!childStarted) throw new InvalidOperationException("Unable to start embedded Node.js.");
        child.BeginOutputReadLine();
        child.BeginErrorReadLine();

        if (!ready.Task.Wait(20000, cancellation))
            throw new TimeoutException("The local server did not become ready in time.");
        Uri url;
        if (!Uri.TryCreate(ready.Task.Result, UriKind.Absolute, out url) || url.Scheme != "http" ||
            url.Host != "127.0.0.1" || url.IsDefaultPort || url.Port <= 0 || url.UserInfo.Length != 0 ||
            url.AbsolutePath != "/" || url.Query.Length != 0 || url.Fragment.Length != 0)
        {
            throw new InvalidDataException("The local server exited before reporting a valid loopback URL.");
        }
        Url = url;
    }

    public void Dispose()
    {
        try
        {
            if (IsRunning)
            {
                try { child.StandardInput.Close(); } catch (IOException) { }
                if (!child.WaitForExit(2500))
                {
                    try { child.Kill(); } catch (InvalidOperationException) { }
                    child.WaitForExit(2500);
                }
            }
        }
        finally
        {
            if (child != null) child.Dispose();
            // Only this process's GUID-named extraction directory, never the user's data directory.
            try { Directory.Delete(folder, true); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }
}

internal sealed class LauncherWindow : Form
{
    private readonly CancellationTokenSource cancellation = new CancellationTokenSource();
    private readonly Label status = new Label();
    private readonly Button open = new Button();
    private readonly Button license = new Button();
    private readonly System.Windows.Forms.Timer watch = new System.Windows.Forms.Timer();
    private bool starting;
    private LocalRuntime runtime;

    internal LauncherWindow()
    {
        Text = "AutoSumz 窗口";
        ClientSize = new Size(450, 212);
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        Font = new Font("Microsoft YaHei UI", 10F);

        var title = new Label { Text = "AutoSumz 本地精读", AutoSize = true, Font = new Font(Font, FontStyle.Bold), Location = new Point(24, 23) };
        var description = new Label { Text = "浏览器用于显示界面；关闭此窗口将停止本地服务。", AutoSize = true, Location = new Point(24, 56) };
        status.Text = "正在启动…";
        status.SetBounds(24, 86, 402, 52);
        open.Text = "打开界面";
        open.Enabled = false;
        open.SetBounds(24, 150, 116, 34);
        open.Click += delegate { OpenBrowser(); };
        license.Text = "开源许可证";
        license.Enabled = false;
        license.SetBounds(153, 150, 128, 34);
        license.Click += delegate { OpenItem(runtime.LicenseFolder); };
        var quit = new Button { Text = "退出" };
        quit.SetBounds(300, 150, 126, 34);
        quit.Click += delegate { Close(); };
        Controls.AddRange(new Control[] { title, description, status, open, license, quit });

        watch.Interval = 500;
        watch.Tick += delegate
        {
            if (runtime == null || runtime.IsRunning) return;
            watch.Stop();
            open.Enabled = false;
            status.Text = "本地服务已停止。请退出后重新启动。";
        };
    }

    protected override async void OnShown(EventArgs e)
    {
        base.OnShown(e);
        starting = true;
        try
        {
            runtime = await Task.Run(() => LocalRuntime.Start(cancellation.Token, false));
            if (!cancellation.IsCancellationRequested)
            {
                open.Enabled = true;
                license.Enabled = true;
                status.Text = "本地地址：" + runtime.Url.AbsoluteUri;
                watch.Start();
                OpenBrowser();
            }
        }
        catch (Exception error)
        {
            if (!cancellation.IsCancellationRequested) status.Text = "启动失败：" + error.Message;
        }
        finally
        {
            starting = false;
            if (cancellation.IsCancellationRequested) Close();
        }
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        base.OnFormClosing(e);
        if (starting)
        {
            cancellation.Cancel();
            status.Text = "正在停止…";
            e.Cancel = true;
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            watch.Dispose();
            if (runtime != null) runtime.Dispose();
            cancellation.Dispose();
        }
        base.Dispose(disposing);
    }

    private void OpenBrowser()
    {
        if (runtime != null && runtime.IsRunning) OpenItem(runtime.Url.AbsoluteUri);
    }

    private void OpenItem(string path)
    {
        try { Process.Start(new ProcessStartInfo(path) { UseShellExecute = true }); }
        catch (Exception error)
        {
            MessageBox.Show(this, error.Message, "AutoSumz 无法打开目标", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }
}
