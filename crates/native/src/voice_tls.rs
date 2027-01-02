//! Windows portable builds may ship a second, certificate-verifying TLS runtime.
//! Only the explicitly packaged public origin is eligible. No local listener or system changes.
use std::{path::PathBuf,process::Stdio,sync::{Mutex,OnceLock},time::{Duration,Instant}};
use tokio::process::Command;
use tokio_tungstenite::{client_async_with_config, tungstenite::{handshake::client::Request, protocol::WebSocketConfig}, MaybeTlsStream};
use crate::proxy::Socket;

pub struct Alternate {
    host: String,
    exe: PathBuf,
    last_success: Mutex<Option<Instant>>,
}

pub fn for_host(host: &str, port: u16) -> Option<&'static Alternate> {
    if port != 443 || host.parse::<std::net::IpAddr>().is_ok() { return None; }
    static SITE: OnceLock<Option<Alternate>> = OnceLock::new();
    SITE.get_or_init(|| {
        let base=std::env::current_exe().ok()?.parent()?.join("runtime").join("tls");
        let exe=base.join("node.exe");
        let host=std::fs::read_to_string(base.join("site.txt")).ok()?.trim().to_ascii_lowercase();
        if !exe.is_file() || !host.contains('.') || !host.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c,b'.'|b'-')) { return None; }
        Some(Alternate {host,exe,last_success:Mutex::new(None)})
    }).as_ref().filter(|s|s.host==host)
}

// Do not use a failed certificate, HTTP status or application rejection as a reason to change transport.
pub fn transient(error: &(dyn std::error::Error + 'static)) -> bool {
    use std::io::{Error,ErrorKind::*};
    let mut next=Some(error);
    while let Some(e)=next {
        // Some connector adapters preserve only the handshake EOF message.
        if e.to_string() == "tls handshake eof" { return true; }
        if let Some(io)=e.downcast_ref::<Error>() {
            if matches!(io.kind(),UnexpectedEof|ConnectionReset|BrokenPipe|ConnectionAborted|TimedOut) {return true;}
            if let Some(inner)=io.get_ref() {next=Some(inner);continue;}
        }
        next=e.source();
    }
    false
}
impl Alternate {
    pub fn preferred(&self)->bool{
        self.last_success.lock().unwrap().is_some_and(|t|t.elapsed()<Duration::from_secs(300))
    }
    fn command(&self, operation:&str)->Command{
        let mut cmd=Command::new(&self.exe);
        cmd.args(["--use-system-ca","-e",include_str!("voice_tls.cjs"),"--",operation,&self.host])
            .env_remove("NODE_OPTIONS").env_remove("NODE_EXTRA_CA_CERTS")
            .env_remove("NODE_USE_ENV_PROXY").env_remove("NODE_TLS_REJECT_UNAUTHORIZED")
            .env_remove("SSL_CERT_FILE").env_remove("SSL_CERT_DIR")
            .env_remove("SSLKEYLOGFILE").creation_flags(0x08000000)
            .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
        cmd
    }
    fn remember(&self,ok:bool) {
        *self.last_success.lock().unwrap()=ok.then(Instant::now);
    }
    pub async fn health(&self)->bool{
        let result=tokio::time::timeout(Duration::from_secs(8),self.command("health").output()).await;
        let ok=matches!(result,Ok(Ok(out)) if out.status.success() && out.stdout==b"piik-channel");
        self.remember(ok);
        log::info!(target:"piik.app", "alternate TLS site probe verified={ok}");
        ok
    }
    pub(crate) async fn signal(&self,request: Request, limits: WebSocketConfig)->anyhow::Result<Socket>{
        let result=tokio::time::timeout(Duration::from_secs(9),self.open_socket(request,limits)).await;
        self.remember(matches!(result,Ok(Ok(_))));
        result?
    }
    async fn open_socket(&self,request: Request,limits: WebSocketConfig)->anyhow::Result<Socket>{
        let mut child=self.command("signal").stdin(Stdio::piped()).spawn()?;
        let mut pipes=tokio::io::join(child.stdout.take().unwrap(),child.stdin.take().unwrap());
        let (local,mut bridge)=tokio::io::duplex(65536);
        tokio::spawn(async move {
            tokio::select! {
                _=tokio::io::copy_bidirectional(&mut bridge,&mut pipes)=>{},
                _=child.wait()=>{},
            }
        });
        // TLS is established in the subprocess. Tungstenite retains the WSS request, origin and limits.
        let stream: MaybeTlsStream<crate::proxy::SignalIo>=MaybeTlsStream::Plain(Box::new(local));
        let (socket,_)=client_async_with_config(request,stream,Some(limits)).await?;
        log::info!(target:"piik.app", "alternate TLS channel connected");
        Ok(socket)
    }
}
