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
// All attempts share the original deadline. Never retry a certificate error,
// a received HTTP response or a socket that has started forwarding user data.
const delays = [140, 350, 700];
function retry(error, start) {
  const delay = delays.shift();
  if (delay === undefined || !["ECONNRESET", "ECONNABORTED", "ETIMEDOUT", "EPIPE"].includes(error.code)) fail();
  setTimeout(start, delay);
}
function health() {
  let replied = false;
  const req = https.get({ ...options, path: "/healthz", agent: false }, res => {
    replied = true;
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
  });
  req.once("error", error => replied ? fail() : retry(error, health));
}
function signal() {
  const socket = tls.connect(options);
  const beforeReady = error => {
    socket.destroy();
    retry(error, signal);
  };
  socket.once("error", beforeReady);
  socket.once("secureConnect", () => {
    if (!socket.authorized) fail();
    clearTimeout(deadline);
    socket.removeListener("error", beforeReady);
    socket.on("error", fail);
    socket.on("close", () => process.stdin.destroy());
    process.stdout.on("error", fail);
    process.stdin.on("error", fail);
    process.stdin.on("close", () => socket.destroy());
    socket.setNoDelay(true);
    socket.pipe(process.stdout);
    process.stdin.pipe(socket);
  });
}
if (operation === "health") health();
else if (operation === "signal") signal();
else fail();
