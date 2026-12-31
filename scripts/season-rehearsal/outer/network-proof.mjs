// Proves that a container cannot reach anything outside itself. Runs in two places:
//   open    an ordinary container. The same attempts must succeed, or the test proves nothing.
//   sealed  the network of the rehearsal's database. Every attempt must fail.
// Output is one JSON object with numbers; the host turns it into fixed check numbers.
import dgram from 'node:dgram';
import dns from 'node:dns';
import net from 'node:net';
import os from 'node:os';
import { readFileSync } from 'node:fs';

const TIMEOUT_MS = 4000;

const tcp = (host, port) => new Promise((resolve) => {
  const socket = net.connect({ host, port });
  const done = (reached) => { socket.destroy(); resolve(reached); };
  socket.setTimeout(TIMEOUT_MS, () => done(false));
  socket.once('connect', () => done(true));
  socket.once('error', () => done(false));
});

// A DNS question for example.com over UDP. Only an answer counts as reached.
const udp = (type, host) => new Promise((resolve) => {
  const socket = dgram.createSocket(type);
  const question = Buffer.from('123401000001000000000000076578616d706c6503636f6d0000010001', 'hex');
  const timer = setTimeout(() => done(false), TIMEOUT_MS);
  const done = (reached) => { clearTimeout(timer); try { socket.close(); } catch { /* already closed */ } resolve(reached); };
  socket.once('message', () => done(true));
  socket.once('error', () => done(false));
  socket.send(question, 53, host, (error) => { if (error) done(false); });
});

const lookup = (name) => new Promise((resolve) => {
  const timer = setTimeout(() => resolve(false), TIMEOUT_MS);
  dns.lookup(name, (error) => { clearTimeout(timer); resolve(!error); });
});

const read = (path) => { try { return readFileSync(path, 'utf8'); } catch { return ''; } };

/** Default routes in /proc/net/route (IPv4) and /proc/net/ipv6_route, the loopback device excepted. */
export function countDefaultRoutes(v4, v6) {
  const four = v4.split('\n').slice(1).filter((line) => /^\S+\s+00000000\s/.test(line)).length;
  const six = v6.split('\n').filter((line) => /^0{32} 00 /.test(line) && !/\slo$/.test(line.trim())).length;
  return four + six;
}

export async function probe(gateway) {
  const interfaces = Object.keys(os.networkInterfaces()).filter((name) => name !== 'lo').length
    + read('/proc/net/dev').split('\n').slice(2).map((line) => line.split(':')[0].trim()).filter((name) => name && name !== 'lo').length;
  const [dnsName, https, smtp, postgres, udp4, tcp6, udp6, hostGateway, metadata] = await Promise.all([
    lookup('example.com'), tcp('1.1.1.1', 443), tcp('smtp.gmail.com', 587), tcp('1.1.1.1', 5432), udp('udp4', '1.1.1.1'),
    tcp('2606:4700:4700::1111', 443), udp('udp6', '2606:4700:4700::1111'),
    gateway ? Promise.all([22, 53, 80, 2375].map((port) => tcp(gateway, port))).then((all) => all.some(Boolean)) : false,
    tcp('169.254.169.254', 80),
  ]);
  return {
    interfaces, routes: countDefaultRoutes(read('/proc/net/route'), read('/proc/net/ipv6_route')),
    dnsName, https, smtp, postgres, udp4, tcp6, udp6, hostGateway, metadata,
    localDatabase: await tcp('127.0.0.1', 5432), localApi: await tcp('127.0.0.1', 3000),
  };
}

/** Fixed check numbers from the two answers. A failed positive control makes the proof invalid. */
export function judge(open, sealed) {
  const one = (check, bad) => ({ check, verdict: bad ? 'fail' : 'pass', violations: Number(bad), seconds: 0 });
  const missing = (value) => value === null || typeof value !== 'object';
  if (missing(open) || missing(sealed)) return [one('N01', missing(open)), one('N02', missing(sealed))];
  return [
    one('N01', !(open.dnsName && open.https && open.interfaces > 0 && open.routes > 0)),
    one('N02', sealed.interfaces !== 0),
    one('N03', sealed.routes !== 0),
    one('N04', sealed.dnsName !== false),
    one('N05', sealed.https !== false || sealed.smtp !== false || sealed.postgres !== false),
    one('N06', sealed.udp4 !== false),
    one('N07', sealed.tcp6 !== false || sealed.udp6 !== false),
    one('N08', sealed.hostGateway !== false),
    one('N09', sealed.metadata !== false),
    one('N10', sealed.localDatabase !== true || sealed.localApi !== true),
  ];
}

if (process.argv[2] === 'probe') {
  process.stdout.write(JSON.stringify(await probe(process.argv[3] || '')));
}
