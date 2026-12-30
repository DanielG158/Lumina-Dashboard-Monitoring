// A mail server that records what it is given: who it is from, who it is for, and the mail itself. It can refuse an address for good
// ("550"), for now ("451"), or be down.
import net from "node:net";

const words = (v) => v.replace(/=\?utf-8\?([bq])\?(.*?)\?=(\s+(?==\?))?/gi, (_, k, t) => (k.toLowerCase() === "b" ? Buffer.from(t, "base64").toString("utf8") : Buffer.from(t.replace(/_/g, " ").replace(/=([0-9A-F]{2})/gi, (_m, h) => String.fromCharCode(parseInt(h, 16))), "latin1").toString("utf8")));
const quoted = (t) => Buffer.from(t.replace(/=\r\n/g, "").replace(/=([0-9A-F]{2})/gi, (_m, h) => String.fromCharCode(parseInt(h, 16))), "latin1").toString("utf8");
function read(raw) {
  const i = raw.indexOf("\r\n\r\n"), head = raw.slice(0, i).replace(/\r\n[ \t]+/g, " "), get = (n) => words(new RegExp(`^${n}: (.*)$`, "im").exec(head)?.[1] ?? "");
  const part = (type) => { const m = new RegExp(`Content-Type: ${type}[^\\r\\n]*\\r\\n(?:[^\\r\\n]+\\r\\n)*\\r\\n([\\s\\S]*?)\\r\\n--`, "i").exec(raw); if (!m) return ""; return /Content-Transfer-Encoding: base64/i.test(m[0]) ? Buffer.from(m[1], "base64").toString("utf8") : quoted(m[1]); };
  return { subject: get("Subject"), from: get("From"), to: get("To"), cc: get("Cc"), replyTo: get("Reply-To"), text: part("text/plain").replace(/\r\n/g, "\n"), html: part("text/html") };
}

export async function fakeSmtp() {
  const st = { mails: [], refuse: {}, down: false, tries: 0 };
  const srv = net.createServer((sock) => {
    st.tries += 1;
    if (st.down) return sock.destroy();
    let buf = "", data = false, env = { rcpt: [] };
    const say = (l) => sock.write(`${l}\r\n`);
    say("220 fake ESMTP");
    sock.on("error", () => {});
    sock.on("data", (d) => {
      buf += d.toString("latin1");
      for (;;) {
        if (data) {
          const i = buf.indexOf("\r\n.\r\n"); if (i < 0) return;
          const raw = `${buf.slice(0, i)}\r\n--`.replace(/\r\n\.\./g, "\r\n."); buf = buf.slice(i + 5); data = false;
          st.mails.push({ at: Date.now(), envelope: env, raw, ...read(raw) }); env = { rcpt: [] }; say("250 queued"); continue;
        }
        const i = buf.indexOf("\r\n"); if (i < 0) return;
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (/^EHLO/i.test(line)) say("250-fake\r\n250 8BITMIME");
        else if (/^MAIL FROM/i.test(line)) { env = { from: /<([^>]*)>/.exec(line)?.[1], rcpt: [] }; say("250 OK"); }
        else if (/^RCPT TO/i.test(line)) { const a = /<([^>]*)>/.exec(line)?.[1] ?? "", no = st.refuse[a.toLowerCase()]; if (no) say(no); else { env.rcpt.push(a); say("250 OK"); } }
        else if (/^DATA/i.test(line)) { say("354 go on"); data = true; }
        else if (/^QUIT/i.test(line)) { say("221 bye"); sock.end(); return; }
        else say("250 OK");
      }
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { port: srv.address().port, state: st, mails: st.mails, close: () => srv.close(), config: (o = {}) => ({ host: "127.0.0.1", port: String(srv.address().port), security: "none", from: "lumina@example.org", to: "it@example.org", ...o }) };
}
