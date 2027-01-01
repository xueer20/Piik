using System;
using System.IO;
using System.Reflection;
using System.Collections.Generic;

// Compile together with scripts/PiikUpdate.cs, /main:Harness, in a new empty voice-test-* directory.
static class Harness {
    static MethodInfo Method(string name) {
        return typeof(PiikUpdate).GetMethod(name,BindingFlags.NonPublic|BindingFlags.Static);
    }
    static void Reject(string method, params object[] args) {
        try { Method(method).Invoke(null,args); }
        catch (TargetInvocationException e) {
            if (e.InnerException is IOException || e.InnerException is InvalidDataException) return;
            throw;
        }
        throw new Exception("Unexpected acceptance of " + method);
    }
    static void Check(bool ok) { if (!ok) throw new Exception("Assertion failed"); }
    static void Main(string[] args) {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        Check(new DirectoryInfo(root).Name.StartsWith("voice-test-") && Directory.GetFileSystemEntries(root).Length==1);
        Directory.SetCurrentDirectory(root);
        string zip=args[0], json=File.ReadAllText(args[1]);
        var info=(Dictionary<string,string>)Method("Verify").Invoke(null,new object[]{json});
        string tag=info["version"], hash=info["sha256"];
        int at=json.IndexOf("\"signature\":\"")+"\"signature\":\"".Length;
        Check(at>12);
        Reject("Verify",json.Substring(0,at)+(json[at]=='A'?"B":"A")+json.Substring(at+1));
        Reject("Install",zip,tag,"bad hash");
        Console.WriteLine("PASS signature and modified manifest/hash rejection");
        Directory.CreateDirectory("web");
        Directory.CreateDirectory("runtime");
        File.WriteAllText("web/old.txt","old");
        File.WriteAllText("REVISION","initial");
        File.WriteAllText("user-data.txt","untouched");
        // Force the final move to fail, after the other three have been installed.
        Reject("Install",zip,tag,hash);
        Check(File.ReadAllText("REVISION")=="initial" && File.Exists("web/old.txt") && Directory.Exists("runtime"));
        Console.WriteLine("PASS rollback after partial installation");
        File.WriteAllText("piik-app.exe","previous");
        Method("Install").Invoke(null,new object[]{zip,tag,hash});
        Check(new FileInfo("piik-app.exe").Length>1000000 && File.Exists("web/asset-integrity.json"));
        Check((string)Method("ReadVersion").Invoke(null,new object[]{root})==tag);
        Check(File.ReadAllText("user-data.txt")=="untouched");
        Check(Directory.GetFiles(root,"piik-app.exe",SearchOption.AllDirectories).Length>=2);
        Console.WriteLine("PASS offline installation, user data, backup: "+tag);
    }
}
