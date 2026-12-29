import { execFile, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** 与本人的设置隔开：自己的主目录，里面只有姓名、邮箱和默认分支名。 */
export function gitHome(directory, config = '[user]\n\tname = 远程作者\n\temail = author@example.com\n') {
  const home = join(directory, 'home');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, '.gitconfig'), `[init]\n\tdefaultBranch = trunk\n${config}`);
  const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
  return {
    env,
    home,
    /** 相当于本人在那台电脑的终端里运行 Git。 */
    git: (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
    /** 要连 {@link gitRemote} 时用这个：同步等待会卡住同一进程里的那台服务器。 */
    connect: (cwd, ...args) => run('git', args, { cwd, env })
  };
}

/** 本机上的 HTTP 远端。`mode` 可以换成要求登录，或者收下请求但一直不回应。 */
export async function gitRemote(t, directory, { git }) {
  const root = join(directory, 'remotes');
  mkdirSync(root, { recursive: true });
  const state = { mode: 'open', requests: 0, authorization: [] };
  const server = createServer((req, res) => {
    state.requests++;
    if (req.headers.authorization) state.authorization.push(req.headers.authorization);
    if (state.mode === 'silent') return;
    if (state.mode === 'login' && !req.headers.authorization) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="git"' }).end();
      return;
    }
    const { pathname, search } = new URL(req.url, 'http://git.invalid');
    const child = spawn('git', ['http-backend'], {
      env: {
        PATH: process.env.PATH,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: '1',
        GIT_CONFIG_NOSYSTEM: '1',
        REMOTE_USER: 'tester',
        REMOTE_ADDR: '127.0.0.1',
        REQUEST_METHOD: req.method,
        PATH_INFO: pathname,
        QUERY_STRING: search.slice(1),
        CONTENT_TYPE: req.headers['content-type'] ?? '',
        ...(req.headers['content-encoding'] && { HTTP_CONTENT_ENCODING: req.headers['content-encoding'] }),
        ...(req.headers['git-protocol'] && { GIT_PROTOCOL: req.headers['git-protocol'] })
      },
      stdio: ['pipe', 'pipe', 'ignore']
    });
    req.pipe(child.stdin).on('error', () => undefined);
    const chunks = [];
    child.stdout.on('data', chunk => chunks.push(chunk));
    child.on('close', () => {
      const output = Buffer.concat(chunks);
      const cut = output.indexOf('\r\n\r\n');
      const headers = Object.fromEntries(
        output
          .subarray(0, cut)
          .toString()
          .split('\r\n')
          .map(line => line.split(': '))
      );
      const { Status: status = '200', ...rest } = headers;
      res.writeHead(Number.parseInt(status, 10), rest).end(output.subarray(cut + 4));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return Object.assign(state, {
    origin: `http://127.0.0.1:${server.address().port}`,
    create(name) {
      git(root, 'init', '--quiet', '--bare', name);
      return { url: `http://127.0.0.1:${server.address().port}/${name}`, path: join(root, name) };
    }
  });
}

/** 一个会留下标记的程序；安全用例靠它判断有没有被运行。 */
export function marker(directory) {
  const marks = join(directory, 'marks');
  mkdirSync(marks, { recursive: true });
  return {
    marks,
    /** 建一个可执行脚本，运行时记下 `name`，再照原样输出收到的内容。 */
    program(path, name) {
      writeFileSync(path, `#!/bin/sh\ntouch '${join(marks, name)}'\nexec cat\n`);
      chmodSync(path, 0o755);
      return path;
    }
  };
}
