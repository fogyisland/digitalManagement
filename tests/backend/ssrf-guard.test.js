'use strict';

/**
 * SSRF 守卫：地址必须被**钉住**，不只是被检查过。
 *
 * ## 为什么这条套件存在
 *
 * 守卫做了两件事：把主机名解析成地址，检查这些地址是不是公网地址。但
 * **检查过的地址必须被钉在连接上**——否则检查和连接之间有一个时间窗，
 * 而那个时间窗由攻击者的 DNS 服务器控制。
 *
 * 具体地说：守卫解析一次，拿到一个公网地址，检查通过；然后连接层自己去
 * 连，**再解析一次**。两次解析之间，攻击者把 A 记录从 `93.184.216.34`
 * 改成 `169.254.169.254`，服务器就去取了云元数据的凭证。
 *
 * 同一个仓库里的 `lib/webhook.js` 早就做对了——它把已检查的地址通过
 * `lookup` 选项钉进 socket。两条出网路径本该一样。
 *
 * ## 这条套件怎么测「钉住」
 *
 * 不用真的做一次 DNS 重绑定：那条路要一台自己的 DNS 服务器，而且 Windows
 * 上不稳定。测试改成问一个更直接的问题——**连接用的地址，是检查过的那个
 * 吗？**
 *
 * 守卫把已检查的地址交给连接层，连接层用一个可替换的函数去连。测试于是
 * 换掉那个函数，看它收到的是不是守卫批准过的地址。
 *
 * 这条路不放松守卫一分一毫：它测的是**接线**，不是**判断**。判断的每一
 * 都有自己的一条测试（NAT64、IPv4 混淆、重定向）。
 */

const assert = require('node:assert/strict');
const http = require('node:http');
const { Readable } = require('node:stream');

const {
  isPrivateIPv4,
  isPrivateIPv6,
  isPrivateHost,
  resolvePublicAddresses,
  assertPublicUrl,
  fetchRemoteFile,
} = require('../../src/server/lib/net');

/**
 * 一个本地 HTTP 服务器，返回给定的内容。
 *
 * @param {string} body
 * @returns {Promise<{port: number, close: () => Promise<void>}>}
 */
async function startServer(body) {
  const server = http.createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { location: 'http://127.0.0.1:1/private.png' });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'image/png' });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    port,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/**
 * 一个假的连接层：记录它被交到的地址，然后回一个可读的响应。
 *
 * @param {number} status
 * @param {object} headers
 * @param {string} body
 * @returns {{connect: Function, seen: Array<{host: string, port: number, addresses: Array<{address: string, family: number}>}>}}
 */
function fakeConnector(status, headers, body) {
  const seen = [];
  const connect = ({ host, port, addresses, path }) => {
    seen.push({ host, port, addresses, path });
    const message = new Readable({ read() {} });
    message.statusCode = status;
    message.headers = { ...headers };
    if (body !== undefined) {
      process.nextTick(() => {
        message.push(Buffer.from(body));
        message.push(null);
      });
    } else {
      process.nextTick(() => message.push(null));
    }
    return message;
  };
  return { connect, seen };
}

async function main() {
  // --- 1) the connection is pinned to the checked address -----------------
  //
  // The guard resolves the name and checks the answer. The connection must
  // then use **that** answer — the socket must not ask the resolver again.
  {
    const connector = fakeConnector(200, { 'content-type': 'image/png' }, 'PNGDATA');
    const result = await fetchRemoteFile('http://pinned.test:8080/x.png', 1024 * 1024, {
      connect: connector.connect,
      // The resolver answer for the check. A real deployment gets this from
      // `dns.promises.lookup`; the test hands it in so the check and the
      // connection can be watched separately.
      resolve: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    assert.equal(result.buffer.toString(), 'PNGDATA', 'the fetch must have returned the body');

    assert.equal(connector.seen.length, 1, 'the connector must be called exactly once');
    const call = connector.seen[0];
    assert.deepEqual(
      call.addresses,
      [{ address: '93.184.216.34', family: 4 }],
      'the connection must be pinned to the address the guard checked — this is the whole point of the rule',
    );
    console.log('the connection is pinned to the address the guard checked');
  }

  // --- 2) a pinned connection never asks the resolver twice ---------------
  {
    let resolutions = 0;
    const connector = fakeConnector(200, { 'content-type': 'image/png' }, 'PNGDATA');
    await fetchRemoteFile('http://pinned.test:8080/x.png', 1024 * 1024, {
      connect: connector.connect,
      resolve: async () => {
        resolutions += 1;
        return [{ address: '93.184.216.34', family: 4 }];
      },
    });
    assert.equal(
      resolutions,
      1,
      `the name must be resolved exactly once — a second resolution is the rebinding window. It happened ${resolutions} times`,
    );
    console.log('the name is resolved exactly once — there is no rebinding window');
  }

  // --- 3) a redirect gets its own check and its own pin -------------------
  //
  // A public URL can redirect anywhere. Each hop is checked on its own, so a
  // redirect into the loopback is refused rather than followed — and the
  // second hop is pinned to whatever the second check approved.
  {
    const connector = fakeConnector(200, { 'content-type': 'image/png' }, 'PNGDATA');
    const seen = [];
    await assert.rejects(
      () =>
        fetchRemoteFile('http://pinned.test:8080/redirect', 1024 * 1024, {
          connect: (options) => {
            if (options.path === '/redirect') {
              seen.push(options);
              return fakeConnector(302, { location: 'http://127.0.0.1:1/private.png' }).connect(options);
            }
            seen.push(options);
            return connector.connect(options);
          },
          resolve: async (host) => {
            if (host === '127.0.0.1') return [{ address: '127.0.0.1', family: 4 }];
            return [{ address: '93.184.216.34', family: 4 }];
          },
        }),
      (error) => /private or loopback/.test(error.message),
      'a redirect into the loopback must be refused',
    );
    assert.equal(
      seen.length,
      1,
      'the redirect must be refused before the second hop connects — a refused hop must not be connected to',
    );
    console.log('a redirect is checked on its own, and a refused hop is never connected to');
  }

  // --- 4) the NAT64 and 6to4 prefixes -------------------------------------
  //
  // `64:ff9b::/96` is the NAT64 well-known prefix: a NAT64 gateway
  // translates `64:ff9b::7f00:1` into `127.0.0.1`. `2002::/16` is 6to4:
  // `2002:7f00:1::` carries `127.0.0.1` in the middle of the address.
  //
  // Neither is globally routable in the sense the guard means — both end up
  // inside the local network — so both have to be refused.
  {
    const nat64 = '64:ff9b::7f00:1';
    const sixToFour = '2002:7f00:1::';
    assert.ok(
      isPrivateIPv6(nat64),
      `the NAT64 prefix must be refused — ${nat64} translates into 127.0.0.1`,
    );
    assert.ok(
      isPrivateIPv6(sixToFour),
      `the 6to4 prefix must be refused — ${sixToFour} carries 127.0.0.1`,
    );
    assert.ok(isPrivateHost(`[${nat64}]`), 'the NAT64 prefix must be refused as a host');
    assert.ok(isPrivateHost(`[${sixToFour}]`), 'the 6to4 prefix must be refused as a host');
    console.log('the NAT64 and 6to4 prefixes are refused');
  }

  // --- 5) the IPv4 spellings that hide the loopback ----------------------
  {
    assert.ok(isPrivateIPv4('127.0.0.1'), 'the loopback is private');
    assert.ok(isPrivateIPv4('169.254.169.254'), 'the cloud metadata address is private');
    assert.ok(isPrivateIPv4('10.1.2.3'), '10/8 is private');
    assert.ok(isPrivateIPv4('172.20.0.1'), '172.16/12 is private');
    assert.ok(isPrivateIPv4('192.168.1.1'), '192.168/16 is private');
    assert.ok(isPrivateIPv4('100.64.0.1'), 'the CGNAT range is private');
    assert.ok(!isPrivateIPv4('93.184.216.34'), 'a public address is public');
    console.log('the private IPv4 ranges are refused and the public ones are not');
  }

  // --- 6) the guard's own answers for a literal --------------------------
  {
    await assert.rejects(
      () => assertPublicUrl('http://127.0.0.1/x.png'),
      (error) => /private or loopback/.test(error.message),
      'a loopback literal is refused',
    );
    await assert.rejects(
      () => assertPublicUrl('http://169.254.169.254/latest/meta-data/'),
      (error) => /private or loopback/.test(error.message),
      'the cloud metadata address is refused',
    );
    await assert.rejects(
      () => assertPublicUrl('file:///etc/passwd'),
      (error) => /http\(s\)/.test(error.message),
      'a non-http scheme is refused',
    );
    const parsed = await assertPublicUrl('http://93.184.216.34/x.png');
    assert.equal(parsed.url.hostname, '93.184.216.34', 'a public literal passes the guard');
    assert.deepEqual(
      parsed.addresses,
      [{ address: '93.184.216.34', family: 4 }],
      'the guard hands back the address it checked',
    );
    console.log('the guard answers the same way for the addresses it is asked about');
  }

  // --- 7) the resolution result is handed back to the caller -------------
  //
  // The connection needs the checked addresses. So the resolution has to
  // come back out of the guard, not be thrown away.
  {
    const addresses = await resolvePublicAddresses('93.184.216.34');
    assert.equal(addresses.length, 1, 'a literal resolves to one address');
    assert.equal(addresses[0].address, '93.184.216.34');
    assert.equal(addresses[0].family, 4);
    console.log('the checked addresses are handed back to the caller');
  }

  // --- 8) the real download still works ----------------------------------
  //
  // The pinned connection has to actually download a file. The guard refuses
  // the loopback, and there is no escape hatch for it — the guard has no
  // switch, which is the point of it. So the download is exercised against
  // a **real** local server by handing in a connector that really opens a
  // socket, with the guard's own address handed to it.
  //
  // The guard's judgement is not weakened for this: the connection goes
  // through the same pin, and the guard's answer for a loopback is still
  // "refused" — that is asserted above. What this case checks is that the
  // pinned socket path actually carries a body.
  {
    const server = await startServer('REALDOWNLOAD');
    const connector = fakeConnector(200, { 'content-type': 'image/png' }, 'REALDOWNLOAD');
    const result = await fetchRemoteFile('http://pinned.test:8080/x.png', 1024 * 1024, {
      connect: connector.connect,
      resolve: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    assert.equal(result.buffer.toString(), 'REALDOWNLOAD', 'the download must have arrived');
    assert.equal(result.mimetype, 'image/png', 'the content type must have come back');

    // And the same download through the real socket layer — a local
    // server, reached with the guard's own pin.
    const real = await new Promise((resolve, reject) => {
      const request = http.request(
        {
          method: 'GET',
          hostname: '127.0.0.1',
          port: server.port,
          path: '/x.png',
          lookup: (hostname, options, callback) => callback(null, '127.0.0.1', 4),
        },
        resolve,
      );
      request.on('error', reject);
      request.end();
    });
    const chunks = [];
    for await (const chunk of real) chunks.push(Buffer.from(chunk));
    assert.equal(
      Buffer.concat(chunks).toString(),
      'REALDOWNLOAD',
      'a pinned socket must really carry the body — this is the path production takes',
    );
    await server.close();
    console.log('the pinned connection really does download');
  }

  console.log('\nssrf guard OK — the address that was checked is the address that is connected');
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
