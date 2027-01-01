# Piik（xueer20 自定义直连 fork）

基于上游 [TNTcraftHIM/Piik](https://github.com/TNTcraftHIM/Piik) v3.2.1。本仓库 main 分支携带家庭线路"中间盒直连"定制补丁链，供机主自用与朋友包分发。上游完整提交史保留在上游仓库；需要跟随上游时 merge 上游分支即可。

## 语音房的一起听和音效板

加入房间语音后，在麦克风和耳机下方选择「一起听」或「音效」。紧凑布局用声波按钮打开面板。同时加入多个语音房时，可在面板顶部选择目标房间。

- **一起听**　用连接到 Piik 的 Windows 桌面 App 选择正在播放的应用，确认曲目后点「分享给房间」。同房成员能在浏览器收听和调节音量。分享的是实时音频，播放器能提供曲目信息时会更新标题。选择整个电脑的声音也会分享通知、通话等其他声音。
- **音效**　点加号选择 MP3，试听并命名后上传。每段最多 10 秒、1 MiB，每人每房最多 30 段。点击色块会播放给房间语音成员。音效按房间保存，只有上传者可删除自己的文件。打开面板时自动同步列表。
- **部署**　使用这个分支的服务端、Web 和 Windows App。音效保存在服务端数据目录的 `soundboard/` 下，备份时要一并保留。浏览器听众不需要安装桌面 App。

## 这个 fork 改了什么
- **rustls 提供者 ring → aws_lc_rs**（crates/native 与 crates/server 全量替换，server 移除 ring feature）：客户端握手包变大（ClientHello ~1.3KB），避开家宽中间盒"小握手包×自家地盘 SNI → RST"的规则。
- **app_certs 证书自信任**（`crates/server/src/app_certs.rs`）：App 启动时用 `CertAddEncodedCertificateToStore` 把打包的自签 IP 证书（`crates/server/certs/piik-ip-cert.der`，SAN=<VPS_IP>，有效期 10 年）静默装进**当前用户**根 store——免 UAC、免弹窗、免外部脚本；rustls 腿与 WebView2 腿因此都信 IP 入口。
- 部署形态＝**单 exe 零脚本**：无 hosts 钉、无计划任务、无 node 运行时。

## 配套服务器侧（机主 VPS）
- nginx 443 三块：无 SNI 默认块→自签 IP 证书；`piik.xueer20.cn` 与 `<VPS_IP>.nip.io` 两块→Let's Encrypt 证书。
- `piik.env`：`PIIK_INVITATION_ORIGIN=https://<VPS_IP>`（WS origin 白名单认 IP 入口）。
- App 频道入口用 **https://<VPS_IP>**（IP＝无 SNI＝小包过盒）；域名入口留给浏览器大握手包。

## 构建（机主 PC 实测链）
- 工具：rustup 1.91.0（＋wasm32 target）、node 24（`C:\Software\node24`）、wasm-bindgen 0.2.129、cargo-about 0.9.3（`C:\Software\piik-tools`）。
- 环境变量：`CARGO_TARGET_DIR=C:\T`（绕 libaom CMake 的 MAX_PATH 撞墙）、`CARGO_BUILD_JOBS=4`（内存紧时防 rustc 段错误）。
- 流程：`npm ci` ＋ `npm ci --prefix site/docs` ＋ `npm run build:web` ＋ `node scripts/assemble-app.mjs <空输出目录> --target windows-amd64`。
- 增量构建 4-5 分钟；全量 10-20 分钟；assemble 要求源码树干净（先 commit）且输出目录不存在。

## 安装
- 拷贝整个包目录（exe＋web/＋LICENSE 等），双击 `piik-app.exe`。
- 首次启动自动完成证书自信任；「打开频道或邀请」粘 IP 入口或房间链接即进房。

## 历史
- main＝补丁链（a5e777b → … → 含本 README 重写）；原工作分支 `piik-direct` 已并入 main 后删除。