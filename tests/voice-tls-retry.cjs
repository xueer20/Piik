// Offline transport regression. No real sockets, credentials or DNS queries.
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const { EventEmitter } = require("node:events");
const assert = require("node:assert/strict");
const code = readFileSync("crates/native/src/voice_tls.cjs", "utf8");
function run(operation, errors, expected, ok = true) {
  let count = 0, forwarded = 0;
  const queue = [];
  function connect(options, respond) {
    assert.equal(options.rejectUnauthorized, true);
    count++;
    const socket = Object.assign(new EventEmitter(), {
      destroy() {}, setNoDelay() {}, pipe() {}, authorized: true,
    });
    queue.push(() => {
      const code = errors.shift();
      if (code) socket.emit("error", { code });
      else if (respond) {
        const response = Object.assign(new EventEmitter(), { statusCode: 200, complete: true, setEncoding() {} });
        respond(response);
        response.emit("data", "piik-channel");
        response.emit("end");
      } else socket.emit("secureConnect");
    });
    return socket;
  }
  const stream = Object.assign(new EventEmitter(), { pipe() { forwarded++; }, write() { forwarded++; } });
  const test = () => {
    runInNewContext(code, {
      require: () => ({ connect, get: connect }),
      process: { argv: ["node", operation, "example.invalid"], stdin: stream, stdout: stream,
        exit() { throw new Error("stopped"); } },
      setTimeout(fn, ms) { if (ms < 7500) queue.push(fn); }, clearTimeout() {},
    });
    while (queue.length) queue.shift()();
  };
  if (ok) test();
  else assert.throws(test, /stopped/);
  assert.equal(count, expected);
  assert.equal(forwarded, Number(ok));
}
for (const op of ["health", "signal"]) {
  run(op, ["ECONNRESET", "ETIMEDOUT"], 3);
  run(op, ["CERT_HAS_EXPIRED"], 1, false);
  run(op, Array(6).fill("ECONNRESET"), 4, false);
}
console.log("PASS TLS retry, cap and certificate failure");
