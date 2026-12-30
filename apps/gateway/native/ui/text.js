import { en } from './en.js';

/** 跟随 macOS 的语言：中文系统显示中文，其他都显示英文，与桌面一致（D-29）。 */
export const english = !/^zh\b/iu.test(navigator.language);

/** 中文原文就是键，`${}` 在键里写成 {0}、{1}。宿主和服务回来的话也用它换；没有英文的照原样显示。 */
export function t(text, ...values) {
  const key = typeof text === 'string' ? text : text.reduce((all, part, index) => `${all}{${index - 1}}${part}`);
  return ((english && en[key]) || key).replace(/\{(\d)\}/gu, (_, index) => values[index]);
}

/** 页面里写死的文字；要在各页脚本动手之前换好。 */
export function translatePage() {
  if (!english) return;
  document.documentElement.lang = 'en';
  const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  while (nodes.nextNode()) {
    const node = nodes.currentNode;
    if (node.nodeType === Node.TEXT_NODE)
      node.data = node.data.replace(/\S(?:.*\S)?/su, text => t(text.replace(/\s+/gu, ' ')));
    else
      for (const name of ['aria-label', 'placeholder'])
        if (node.hasAttribute(name)) node.setAttribute(name, t(node.getAttribute(name)));
  }
}
