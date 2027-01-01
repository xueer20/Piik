using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using System.Security.Cryptography;
using System.Collections.Generic;

// No channel-supplied URLs, commands or installation paths.
static class PiikUpdate {
    const string Feed = "https://github.com/xueer20/Piik/releases";
    static readonly string Root = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
    static readonly string Exe = Path.Combine(Root,"piik-app.exe");
    static readonly string OptOut = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Piik","voice-update-disabled");
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static readonly string[] Items = { "web", "runtime", "REVISION", "piik-app.exe" };

    static Version Parse(string tag) {
        var match = Regex.Match(tag,@"\Av(\d+)\.(\d+)\.(\d+)-voice\.(\d+)\z");
        if (!match.Success) throw new InvalidDataException("请检查定制版版本号");
        return new Version(int.Parse(match.Groups[1].Value),int.Parse(match.Groups[2].Value),
            int.Parse(match.Groups[3].Value),int.Parse(match.Groups[4].Value));
    }
    static Dictionary<string,string> Verify(string message) {
        var envelope = Json.Deserialize<Dictionary<string,string>>(message);
        var payload = Convert.FromBase64String(envelope["payload"]);
        using (var rsa = new RSACryptoServiceProvider(new CspParameters(24)))
        using (var key = new StreamReader(typeof(PiikUpdate).Assembly.GetManifestResourceStream("public.xml"))) {
            rsa.PersistKeyInCsp = false;
            rsa.FromXmlString(key.ReadToEnd());
            if (!rsa.VerifyData(payload,"SHA256",Convert.FromBase64String(envelope["signature"])))
                throw new InvalidDataException("发布签名不匹配");
        }
        return Json.Deserialize<Dictionary<string,string>>(Encoding.UTF8.GetString(payload));
    }
    static string ReadVersion(string dir) {
        string json = File.ReadAllText(Path.Combine(dir,"web","asset-integrity.json"));
        return (string)Json.Deserialize<Dictionary<string,object>>(json)["version"];
    }
    static void Move(string from,string to,string name) {
        string source = Path.Combine(from,name), target = Path.Combine(to,name);
        if (Directory.Exists(source)) Directory.Move(source,target);
        else File.Move(source,target);
    }
    static bool Running() {
        foreach (var process in Process.GetProcessesByName("piik-app")) {
            using (process) {
                try {
                    if (String.Equals(process.MainModule.FileName,Exe,StringComparison.OrdinalIgnoreCase)) return true;
                } catch (InvalidOperationException) {}
            }
        }
        return false;
    }
    static void Install(string zip,string version,string hash) {
        using (var sha = SHA256.Create())
        using (var input = File.OpenRead(zip)) {
            string actual = BitConverter.ToString(sha.ComputeHash(input)).Replace("-","");
            if (!String.Equals(actual,hash,StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("安装包校验失败");
        }
        string stage = Path.Combine(Root,".staging-"+Guid.NewGuid().ToString("N"));
        string backup = Path.Combine(Root,".backup-"+Guid.NewGuid().ToString("N"));
        ZipFile.ExtractToDirectory(zip,stage);
        if (ReadVersion(stage) != version) throw new InvalidDataException("版本与签名清单不匹配");
        foreach (string name in Items) {
            string path = Path.Combine(stage,name);
            if (!File.Exists(path) && !Directory.Exists(path)) throw new InvalidDataException("缺少 "+name);
        }
        Directory.CreateDirectory(backup);
        var saved = new List<string>();
        var installed = new List<string>();
        try {
            foreach (string name in Items) {
                Move(Root,backup,name);
                saved.Add(name);
                Move(stage,Root,name);
                installed.Add(name);
            }
        } catch {
            foreach (string name in installed) Move(Root,stage,name);
            foreach (string name in saved) Move(backup,Root,name);
            throw;
        }
    }
    [STAThread]
    static int Main(string[] args) {
        bool automatic = args.Length == 2 && args[0]=="--startup";
        if (automatic && File.Exists(OptOut)) return 0;
        using (var gate = new Mutex(false,@"Local\PiikVoiceRelease")) {
            try { if (!gate.WaitOne(0)) return 0; } catch (AbandonedMutexException) {}
            bool notify = !automatic;
            string zip = Path.Combine(Path.GetTempPath(),"piik-"+Guid.NewGuid().ToString("N")+".zip");
            try {
                var current = ReadVersion(Root);
                if (automatic && args[1]!=current) return 0;
                if (!automatic) {
                    var setting = MessageBox.Show("当前版本 "+current+"\n启用启动检查？取消可仅检查一次。","Piik Voice",MessageBoxButtons.YesNoCancel);
                    if (setting==DialogResult.Yes && File.Exists(OptOut)) File.Delete(OptOut);
                    if (setting==DialogResult.No) {
                        Directory.CreateDirectory(Path.GetDirectoryName(OptOut));
                        File.WriteAllText(OptOut,"disabled");
                    }
                }
                ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
                using (var client = new WebClient()) {
                    var info = Verify(client.DownloadString(Feed+"/latest/download/voice-windows.json"));
                    var tag = info["version"];
                    if (Parse(tag)<=Parse(current)) {
                        if (notify) MessageBox.Show("已是最新定制版。","Piik Voice");
                        return 0;
                    }
                    if (MessageBox.Show("发现 "+tag+"，下载并在退出后安装？","Piik Voice",MessageBoxButtons.YesNo)!=DialogResult.Yes) return 0;
                    notify = true;
                    client.DownloadFile(Feed+"/download/"+tag+"/Piik-Windows-x64.zip",zip);
                    if (Running()) MessageBox.Show("下载完成。请从托盘完全退出 Piik，随后将自动安装并启动。","Piik Voice");
                    var deadline = DateTime.UtcNow.AddMinutes(20);
                    while (Running()) {
                        if (DateTime.UtcNow>deadline) throw new TimeoutException("等待退出超时");
                        Thread.Sleep(1200);
                    }
                    if (ReadVersion(Root)!=current) throw new InvalidOperationException("安装目录已更新");
                    Install(zip,tag,info["sha256"]);
                    Process.Start(new ProcessStartInfo(Exe) {WorkingDirectory=Root});
                }
                return 0;
            } catch (Exception ex) {
                if (notify) MessageBox.Show("更新未完成。\n"+ex.Message,"Piik Voice");
                return 1;
            } finally {
                if (File.Exists(zip)) File.Delete(zip);
                gate.ReleaseMutex();
            }
        }
    }
}
