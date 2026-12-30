using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Threading;
using System.Windows.Forms;
using System.Drawing;
using System.Reflection;
[assembly:AssemblyTitle("모임체크")]
[assembly:AssemblyDescription("모임과 출석을 한눈에 관리하는 로컬 출석부")]
[assembly:AssemblyProduct("모임체크")]
[assembly:AssemblyVersion("1.0.0.0")]

static class Launcher {
    const string Url = "http://127.0.0.1:43871/";
    static bool Healthy() {
        try {
            var req = (HttpWebRequest)WebRequest.Create(Url+"api/state?month="+DateTime.Today.ToString("yyyy-MM"));
            req.Timeout=600; req.ReadWriteTimeout=600; req.Proxy=null; req.AllowAutoRedirect=false;
            using(var resp=req.GetResponse())
            using(var reader=new StreamReader(resp.GetResponseStream())) {
                var text=reader.ReadToEnd();
                return text.Contains("\"club\"") && text.Contains("\"members\"") && text.Contains("\"events\"");
            }
        } catch { return false; }
    }
    static void ShowWindow() {
        try { Process.Start(new ProcessStartInfo(Url){UseShellExecute=true}); }
        catch { MessageBox.Show("브라우저 주소창에 "+Url+" 을 입력하세요.", "모임체크"); }
    }
    static void CloseServer() {
        try {
            var req=(HttpWebRequest)WebRequest.Create(Url+"api/quit");
            req.Method="POST"; req.Timeout=2200; req.Proxy=null; req.AllowAutoRedirect=false;
            req.ContentType="application/json"; req.ContentLength=2; req.Headers["X-Moim"]="1";
            req.Headers["Origin"]=Url.TrimEnd('/');
            using(var s=req.GetRequestStream()) {s.Write(new byte[]{123,125},0,2);}
            using(var resp=req.GetResponse()) {}
        } catch {}
    }
    [STAThread]
    static int Main(string[] args) {
        bool silent = args.Length==1 && args[0]=="--no-browser";
        Application.EnableVisualStyles();
        try {
            var root=AppDomain.CurrentDomain.BaseDirectory;
            var app=Path.Combine(root,"작업자료","app");
            var runtime=Path.Combine(root,"작업자료","runtime","node.exe");
            if(!File.Exists(runtime) || !File.Exists(Path.Combine(app,"server.cjs")))
                throw new ApplicationException("압축을 모두 풀어 주세요. 실행 파일과 작업자료 폴더가 나란히 있어야 합니다.");
            string key = Convert.ToBase64String(System.Security.Cryptography.SHA256.Create().ComputeHash(System.Text.Encoding.UTF8.GetBytes(root.ToUpperInvariant()))).Replace('/','_');
            bool owner;
            using (var mutex = new Mutex(true, @"Local\MoimCheck-"+key, out owner)) {
                if (!owner) {
                    for (int i=0;i<24;i++) {
                        if (Healthy()) { if(!silent) ShowWindow(); return 0; }
                        Thread.Sleep(150);
                    }
                    throw new ApplicationException("실행 중인 모임체크에 연결하지 못했습니다. 알림 영역에서 종료 후 다시 열어 주세요.");
                }
                if (Healthy()) throw new ApplicationException("다른 폴더에서 모임체크가 실행 중입니다. 그 창의 설정에서 종료하고 다시 시도하세요.");
                var psi = new ProcessStartInfo(runtime,"server.cjs"){WorkingDirectory=app,UseShellExecute=false,CreateNoWindow=true,WindowStyle=ProcessWindowStyle.Hidden};
                foreach (string name in new[]{"MOIM_PORT","MOIM_DATA","NODE_OPTIONS","NODE_PATH","NODE_INSPECT_RESUME_ON_START","NODE_COMPILE_CACHE"}) psi.EnvironmentVariables.Remove(name);
                using(var child=Process.Start(psi)) {
                    bool ready=false;
                    for(int i=0; i<80 && !child.HasExited; i++) {
                        if(Healthy() && !child.HasExited) {ready=true;break;}
                        Thread.Sleep(125);
                    }
                    if(!ready) {
                        if(!child.HasExited) child.Kill();
                        throw new ApplicationException("출석부를 열지 못했습니다. 폴더 쓰기 권한과 43871 포트를 확인해 주세요.");
                    }
                    try {
                        using(var tray = new NotifyIcon())
                        using(var menu = new ContextMenuStrip())
                        using(var timer = new System.Windows.Forms.Timer()) {
                            tray.Text="모임체크 · 더블클릭하여 열기";
                            tray.Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                            menu.Items.Add("모임체크 열기",null,delegate{ ShowWindow(); });
                            menu.Items.Add("프로그램 종료",null,delegate{ if(!child.HasExited) CloseServer(); });
                            tray.ContextMenuStrip=menu;
                            tray.DoubleClick+=delegate{ShowWindow();};
                            tray.Visible=!silent;
                            timer.Interval=700;
                            timer.Tick+=delegate{if(child.HasExited){tray.Visible=false; Application.ExitThread();}};
                            timer.Start();
                            if(!silent) ShowWindow();
                            Application.Run();
                        }
                    } finally {
                        if(!child.HasExited) CloseServer();
                        child.WaitForExit(3000);
                    }
                }
            }
            return 0;
        } catch (Exception e) {
            if (!silent) MessageBox.Show(e is ApplicationException ? e.Message : "실행하지 못했습니다. 압축을 새 폴더에 모두 풀고 다시 시도해 주세요.","모임체크", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 1;
        }
    }
}
