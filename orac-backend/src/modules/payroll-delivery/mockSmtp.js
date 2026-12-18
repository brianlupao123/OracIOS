// Loopback-only capture SMTP sink for tests. Accepts nothing from the network and delivers nothing.
import net from "node:net";

export function parseCaptured(raw) {
  const [head, ...rest] = raw.split("\r\n\r\n");
  const headers = Object.fromEntries(head.replace(/\r\n[ \t]+/g, " ").split("\r\n").map((l) => { const i = l.indexOf(":"); return [l.slice(0, i).toLowerCase(), l.slice(i + 1).trim()]; }));
  const body = rest.join("\r\n\r\n");
  const boundary = /boundary="?([^";]+)"?/i.exec(headers["content-type"] || "")?.[1];
  const attachments = [];
  if (boundary) {
    for (const part of body.split("--" + boundary).slice(1)) {
      const [ph, ...pb] = part.replace(/^\r\n/, "").split("\r\n\r\n");
      const name = /filename="?([^";\r\n]+)"?/i.exec(ph)?.[1];
      if (name && /base64/i.test(ph)) attachments.push({ filename: name, content: Buffer.from(pb.join("\r\n\r\n").replace(/\s+/g, ""), "base64") });
    }
  }
  return { headers, body, attachments };
}

export function startMockSmtp() {
  const messages = [];
  const server = net.createServer((socket) => {
    let data = false, buf = "", envelope = { rcpt: [] };
    const say = (line) => socket.write(line + "\r\n");
    say("220 mock.invalid ESMTP");
    socket.on("data", (chunk) => {
      buf += chunk.toString("latin1");
      for (;;) {
        if (data) {
          const end = buf.indexOf("\r\n.\r\n");
          if (end < 0) return;
          messages.push({ ...envelope, raw: buf.slice(0, end).replace(/\r\n\.\./g, "\r\n.") });
          buf = buf.slice(end + 5); data = false; envelope = { rcpt: [] }; say("250 captured");
        } else {
          const i = buf.indexOf("\r\n");
          if (i < 0) return;
          const line = buf.slice(0, i); buf = buf.slice(i + 2);
          const verb = line.slice(0, 4).toUpperCase();
          if (verb === "EHLO" || verb === "HELO") say("250 mock.invalid");
          else if (verb === "MAIL") { envelope.from = line.slice(10).replace(/[<>]/g, ""); say("250 ok"); }
          else if (verb === "RCPT") { envelope.rcpt.push(line.slice(8).replace(/[<>]/g, "")); say("250 ok"); }
          else if (verb === "DATA") { data = true; say("354 go"); }
          else if (verb === "QUIT") { say("221 bye"); socket.end(); }
          else say("250 ok");
        }
      }
    });
    socket.on("error", () => {});
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
    host: "127.0.0.1", port: server.address().port, messages, close: () => new Promise((r) => server.close(r))
  })));
}
