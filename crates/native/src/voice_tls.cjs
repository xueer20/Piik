// Private subprocess of the portable Windows App. No listener, URLs or credentials on the command line.
// stdout is reserved for the TLS plaintext stream or the verified health result.
const tls = require("node:tls");
const https = require("node:https");
const [operation, host] = process.argv.slice(1);
const options = {
  host, port: 443, servername: host, rejectUnauthorized: true, minVersion: "TLSv1.2",
  ALPNProtocols: ["http/1.1"],
};
const deadline = setTimeout(() => process.exit(2), 7500);
function fail() { process.exit(2); }
if (operation === "health") {
  https.get({ ...options, path: "/healthz", agent: false }, res => {
    if (res.statusCode !== 200) fail();
    let marker = "";
    res.setEncoding("utf8");
    res.on("data", chunk => { marker += chunk; if (marker.length > 12) fail(); });
    res.on("error", fail);
    res.on("end", () => {
      if (!res.complete || marker !== "piik-channel") fail();
      clearTimeout(deadline);
      process.stdout.write(marker);
    });
  }).on("error", fail);
} else if (operation === "signal") {
  const s = tls.connect(options, () => {
    clearTimeout(deadline);
    if (!s.authorized) fail();
    s.setNoDelay(true);
    s.pipe(process.stdout);
    process.stdin.pipe(s);
  });
  s.on("error", fail);
  s.on("close", () => process.stdin.destroy());
  process.stdout.on("error", fail);
  process.stdin.on("error", fail);
  process.stdin.on("close", () => s.destroy());
} else fail();
