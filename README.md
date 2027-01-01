# Piik · 一起听与房间音效

一边语音，一边听朋友电脑上正在播放的音乐。也可以发一阵掌声、几声鸭叫，或者上传自己录的短音效。

本仓库基于 [TNTcraftHIM/Piik v3.2.1](https://github.com/TNTcraftHIM/Piik/tree/v3.2.1) 开发，保留屏幕共享、语音房和浏览器收听。这里的音乐分享和音效板需要配套的定制版，官方发行包没有这两个入口。

[朋友使用说明](docs/voice/使用说明.md) · [部署文档](docs/deployment.md) · [上游项目](https://github.com/TNTcraftHIM/Piik) · [许可证](LICENSE)

## 加入语音房

打开朋友提供的频道链接，选择房间，加入语音。展开的语音栏里，麦克风和耳机下方有「一起听」和「音效」两个按钮。窄栏里点声波图标。加入多个语音房时，在面板顶部选择声音要发往的房间。

| 一起听 | 音效板 |
| --- | --- |
| ![选中音乐应用并核对曲目](docs/voice/listen.png) | ![八个内置音效及音量控制](docs/voice/sounds.png) |

### 一起听

1. 在 Windows 上打开播放器并播放歌曲，使用本分支的桌面 App 进入频道。
2. 点「一起听」，选择播放器，核对曲名后点「分享给房间」。
3. 同房成员可用浏览器收听、调节个人音量或停止收听。分享者按「结束分享」即可停止采集。

歌曲由分享者的电脑实时播放。听众无需登录音乐平台。曲名取决于播放器能否提供媒体信息。优先选单个应用，「整个电脑的声音」还会传出通知和通话声。

### 音效板

点一下色块，同一语音房的听众就能听到。默认提供掌声、鸭叫、气泡、蟋蟀、叮咚、弹簧、激光和喇叭八种原创合成音效。内置音效由服务端提供，不占上传名额。

点加号选 MP3，可以先在自己电脑上试听并改名。每段最长 10 秒，最大 1 MiB，每人每房最多 30 段。房间成员共享音效库，只有上传者可以删除自己的音效。连续点播时本房只保留最新一段，关闭收听后停止本房播放。

## 自行部署

从同一提交构建 Server、Web 和 Windows App。Node.js 与 Rust 版本见 [.node-version](.node-version) 和 [rust-toolchain.toml](rust-toolchain.toml)。原生编译还需平台编译器、CMake、NASM、Perl、libvpx，以及与项目匹配的 wasm-bindgen 和 cargo-about。依赖安装方式见 [项目构建说明](CONTRIBUTING.md) 和 [.github/workflows](.github/workflows)。

```sh
npm ci
npm ci --prefix site/docs
npm run build:web
cargo build --locked --release --manifest-path crates/server/Cargo.toml --bin piik-server
```

将构建出的 piik-server 和 build/channel-web 放在同一发布目录，把后者命名为 web。配置独立的数据目录和频道 HTTPS 域名，反向代理须支持 /channel 的 WebSocket 升级。先备份原有数据，再切换版本。上传的音效保存在数据目录下的 soundboard 文件夹，迁移时与数据库一起保留。

Windows 客户端在已配置原生依赖的 Windows x64 环境中构建。使用干净工作树和不存在的输出目录。

```powershell
node scripts/assemble-app.mjs build/windows-app --target windows-amd64
```

新版客户端不再自动把自签 IP 证书写入 Windows 受信任根证书存储。请使用证书有效且与域名匹配的 HTTPS 地址。此前版本已安装的证书不会自动删除。

## 排查

| 遇到的问题 | 先检查 |
| --- | --- |
| 看不到入口 | 确认使用配套客户端和网页，且已加入语音。 |
| 播放器没出现 | 先播放音乐，检查「更多音源」，确认桌面 App 已连接。 |
| 别人能听到，自己没有声音 | 检查耳机开关、系统输出设备、卡片音量和浏览器自动播放权限。 |
| 网页能打开，App 加不进去 | 分别核对 DNS、证书链、代理和 WebSocket，记录失败时间。网页返回 200 只能证明 HTTP 请求成功。 |

项目沿用 [MIT 许可证](LICENSE)。请仅分享有权使用的音频。第三方库与运行时组件遵循各自许可证。
