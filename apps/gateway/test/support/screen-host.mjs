/** 替身采集端：不碰真实屏幕，按测试的指令产生窗口、画面和状态。 */
export function fakeScreenHost({ permitted = true, controllable = true, apps, installed = [] } = {}) {
  const running = apps ?? [
    { id: 'com.apple.TextEdit', name: 'TextEdit' },
    { id: 'com.apple.Safari', name: 'Safari' }
  ];
  const host = {
    permitted,
    controllable,
    failing: false,
    closed: false,
    requested: [],
    captures: [],
    list: [
      { id: 11, app: 'com.apple.TextEdit', appName: 'TextEdit', title: 'Notes.txt', width: 600, height: 400 },
      { id: 12, app: 'com.apple.TextEdit', appName: 'TextEdit', title: 'Plan.txt', width: 500, height: 300 },
      { id: 21, app: 'com.apple.Safari', appName: 'Safari', title: 'Private page', width: 900, height: 700 }
    ],
    async check() {
      return host.permitted;
    },
    async request() {
      host.prompted = true;
    },
    async checkInput() {
      return host.controllable;
    },
    async requestInput() {
      host.inputPrompted = true;
    },
    opened: [],
    async apps() {
      return running;
    },
    async installed() {
      return [...running, ...installed];
    },
    async describe({ apps: ids = [], paths = [] }) {
      const known = [...running, ...installed];
      return [
        ...ids.flatMap(id => known.find(app => app.id === id) ?? []),
        ...paths.flatMap(path => known.find(app => path === `/Applications/${app.name}.app`) ?? [])
      ];
    },
    async icons(ids, size) {
      return Object.fromEntries(ids.map(id => [id, `${id}@${size}`]));
    },
    async open(app) {
      if (host.failing) throw new Error('open');
      host.opened.push(app);
    },
    async windows(ids) {
      host.requested.push(ids);
      if (host.failing) throw new Error('capture');
      return host.list;
    },
    capture(target, sink) {
      const capture = {
        target,
        sink,
        acked: 0,
        refreshed: 0,
        inputs: [],
        arranged: [],
        closed: false,
        sequence: 0,
        /** 发一帧：内容不解码的测试只关心序号和关键帧标记。 */
        frame(data = Buffer.from([0, 0, 0, 1, 0x65]), key = capture.sequence === 0, width = 601, height = 401) {
          sink.frame({ sequence: ++capture.sequence, key, capturedAt: Date.now(), width, height, data });
        }
      };
      host.captures.push(capture);
      return {
        ack: count => (capture.acked += count),
        refresh() {
          capture.refreshed += 1;
          capture.onRefresh?.();
        },
        input: command => capture.inputs.push(command),
        arrange(command) {
          capture.arranged.push(command);
          capture.onArrange?.(command);
        },
        close: () => (capture.closed = true)
      };
    },
    async close() {
      host.closed = true;
    }
  };
  return host;
}
