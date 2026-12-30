import { failure } from './shared-folders.mjs';

/**
 * 只够读 WebDAV 请求体的 XML：元素、命名空间和文字。
 * 不认识 DOCTYPE，遇到就拒绝，所以没有自定义实体，也不会去取外部内容。
 */
const NAME = String.raw`[\p{L}_][\p{L}\p{N}_.-]*(?::[\p{L}_][\p{L}\p{N}_.-]*)?`;
const TOKEN = new RegExp(
  [
    /<!--.*?-->|<\?.*?\?>/,
    /<!\[CDATA\[(?<raw>.*?)\]\]>/,
    new RegExp(String.raw`<(?<close>/?)(?<tag>${NAME})(?<attributes>[^<>]*?)(?<empty>/?)>`, 'u'),
    /(?<text>[^<]+)/
  ]
    .map(({ source }) => source)
    .join('|'),
  'suy'
);
const ATTRIBUTE = new RegExp(String.raw`(${NAME})\s*=\s*(?:"([^"]*)"|'([^']*)')`, 'gu');
const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

const decode = text => text.replace(/&(lt|gt|amp|quot|apos);/gu, (_, name) => ENTITIES[name]);
export const escapeXml = text =>
  String(text)
    .replace(/[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu, '\u{FFFD}')
    .replace(/[&<>"]/gu, char => `&#${char.charCodeAt(0)};`);

/** 返回最外层的元素：`{ ns, name, text, children }`。正文为空时返回空。 */
export function parseXml(source) {
  const input = source.replace(/^\u{FEFF}/u, '');
  if (!input.trim()) return undefined;
  const top = { text: '', children: [] };
  const open = [{ node: top, spaces: { '': '' } }];
  for (let at = 0; at < input.length; at = TOKEN.lastIndex) {
    TOKEN.lastIndex = at;
    const found = TOKEN.exec(input)?.groups;
    if (!found) throw failure('invalid');
    const { raw, close, tag, attributes, empty, text } = found;
    const { node, spaces } = open.at(-1);
    if (text !== undefined || raw !== undefined) node.text += raw ?? decode(text);
    if (tag === undefined) continue;
    if (close) {
      if (open.length === 1 || open.pop().tag !== tag) throw failure('invalid');
      continue;
    }
    const declared = { ...spaces };
    for (const [, name, double, single] of attributes.matchAll(ATTRIBUTE)) {
      if (name === 'xmlns') declared[''] = decode(double ?? single);
      else if (name.startsWith('xmlns:')) declared[name.slice(6)] = decode(double ?? single);
    }
    const [prefix, local] = tag.includes(':') ? tag.split(':') : ['', tag];
    if (!Object.hasOwn(declared, prefix)) throw failure('invalid');
    const child = { ns: declared[prefix], name: local, text: '', children: [] };
    node.children.push(child);
    if (!empty) open.push({ node: child, spaces: declared, tag });
  }
  if (open.length !== 1 || top.children.length !== 1 || top.text.trim()) throw failure('invalid');
  return top.children[0];
}
