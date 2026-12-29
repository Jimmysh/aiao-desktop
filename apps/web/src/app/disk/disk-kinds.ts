/** Finder 的「种类」一栏与图标。 */
export interface KindInfo {
  readonly kind: string;
  readonly icon: string;
}

export const FOLDER_KIND: KindInfo = { kind: 'Folder', icon: 'f-folder' };
const DOCUMENT_KIND: KindInfo = { kind: 'Document', icon: 'f-txt' };
const ALIAS_KIND: KindInfo = { kind: 'Alias', icon: 'f-alias' };

/** 别名文件名的后缀：`note.txt alias`。 */
export const ALIAS_SUFFIX = ' alias';

/** 按名字判断是不是别名文件；内容是否有效由 `disk/alias` 再验。 */
export const isAliasName = (name: string): boolean => name.endsWith(ALIAS_SUFFIX);

const code = (kind: string): KindInfo => ({ kind, icon: 'f-code' });

const BY_EXTENSION: Readonly<Record<string, KindInfo>> = {
  app: { kind: 'Application', icon: 'f-app' },
  bash: code('Shell script'),
  c: code('Source code'),
  cjs: code('JavaScript'),
  conf: { kind: 'Plain text', icon: 'f-txt' },
  cpp: code('Source code'),
  cs: code('Source code'),
  css: code('CSS style sheet'),
  csv: { kind: 'CSV document', icon: 'f-txt' },
  dmg: { kind: 'Disk image', icon: 'f-app' },
  go: code('Source code'),
  h: code('Source code'),
  heic: { kind: 'HEIC image', icon: 'f-img' },
  html: code('HTML document'),
  ini: { kind: 'Plain text', icon: 'f-txt' },
  java: code('Source code'),
  jpeg: { kind: 'JPEG image', icon: 'f-img' },
  jpg: { kind: 'JPEG image', icon: 'f-img' },
  js: code('JavaScript'),
  json: code('JSON'),
  jsonc: code('JSON'),
  jsx: code('JavaScript'),
  key: { kind: 'Keynote', icon: 'f-app' },
  kt: code('Source code'),
  less: code('CSS style sheet'),
  lock: { kind: 'Plain text', icon: 'f-txt' },
  md: { kind: 'Markdown', icon: 'f-txt' },
  mjs: code('JavaScript'),
  mov: { kind: 'QuickTime movie', icon: 'f-movie' },
  mp3: { kind: 'MP3 audio', icon: 'f-music' },
  mp4: { kind: 'MPEG-4 movie', icon: 'f-movie' },
  mts: code('TypeScript'),
  numbers: { kind: 'Numbers', icon: 'f-app' },
  pdf: { kind: 'PDF document', icon: 'f-pdf' },
  php: code('Source code'),
  plist: code('Property List'),
  png: { kind: 'PNG image', icon: 'f-img' },
  py: code('Python source'),
  rb: code('Source code'),
  rs: code('Source code'),
  scss: code('CSS style sheet'),
  sh: code('Shell script'),
  sql: code('Source code'),
  svelte: code('Source code'),
  swift: code('Swift source'),
  toml: code('Source code'),
  ts: code('TypeScript'),
  tsx: code('TypeScript'),
  ttf: code('TrueType font'),
  txt: { kind: 'Plain text', icon: 'f-txt' },
  vue: code('Source code'),
  wav: { kind: 'WAV audio', icon: 'f-music' },
  webm: { kind: 'WebM movie', icon: 'f-movie' },
  xip: { kind: 'Archive', icon: 'f-zip' },
  xml: code('XML document'),
  yaml: code('YAML'),
  yml: code('YAML'),
  zip: { kind: 'ZIP archive', icon: 'f-zip' },
  zsh: code('Shell script')
};

/** 纯文本类扩展名；没有扩展名的文件也当作文本，和 TextEdit 的默认关联一致。 */
const TEXT_EXTENSIONS = new Set([
  '',
  'bash',
  'c',
  'cjs',
  'conf',
  'cpp',
  'cs',
  'css',
  'csv',
  'go',
  'h',
  'html',
  'ini',
  'java',
  'js',
  'json',
  'jsonc',
  'jsx',
  'kt',
  'less',
  'lock',
  'log',
  'md',
  'mjs',
  'mts',
  'php',
  'plist',
  'py',
  'rb',
  'rs',
  'scss',
  'sh',
  'sql',
  'svelte',
  'swift',
  'toml',
  'ts',
  'tsx',
  'txt',
  'vue',
  'xml',
  'yaml',
  'yml',
  'zsh'
]);

/** 小写扩展名；开头的点表示隐藏文件，不算扩展名。 */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export const fileKind = (name: string): KindInfo =>
  isAliasName(name) ? ALIAS_KIND : (BY_EXTENSION[extensionOf(name)] ?? DOCUMENT_KIND);

/** `.app` 目录在 Finder 里是一个程序包：按文件显示，双击启动应用。 */
export const isPackageName = (name: string): boolean => extensionOf(name) === 'app';

export const isTextName = (name: string): boolean => TEXT_EXTENSIONS.has(extensionOf(name));

const MIME_TYPES: Readonly<Record<string, string>> = {
  '': 'text/plain',
  css: 'text/css',
  csv: 'text/csv',
  dmg: 'application/x-apple-diskimage',
  heic: 'image/heic',
  html: 'text/html',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  js: 'text/javascript',
  json: 'application/json',
  key: 'application/zip',
  md: 'text/markdown',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  numbers: 'application/zip',
  pdf: 'application/pdf',
  plist: 'application/x-plist',
  png: 'image/png',
  py: 'text/x-python',
  sh: 'text/x-shellscript',
  swift: 'text/x-swift',
  ts: 'text/typescript',
  ttf: 'font/ttf',
  txt: 'text/plain',
  wav: 'audio/wav',
  webm: 'video/webm',
  xip: 'application/x-xar',
  xml: 'application/xml',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  zip: 'application/zip'
};

/** 写进 storage 插件的 MIME；认不出的扩展名按二进制处理。 */
export const mimeTypeOf = (name: string): string =>
  MIME_TYPES[extensionOf(name)] ?? (isTextName(name) ? 'text/plain' : 'application/octet-stream');

const trimmed = (value: number, digits: number): string => String(Number(value.toFixed(digits)));

/** Finder 的大小写法：十进制单位，KB 取整、MB 一位小数、GB 两位小数。 */
export function formatSize(bytes: number): string {
  if (bytes === 0) return 'Zero bytes';
  if (bytes === 1) return '1 byte';
  if (bytes < 1_000) return `${bytes} bytes`;
  if (bytes < 999_500) return `${Math.round(bytes / 1_000)} KB`;
  if (bytes < 999_950_000) return `${trimmed(bytes / 1_000_000, 1)} MB`;
  return `${trimmed(bytes / 1_000_000_000, 2)} GB`;
}
