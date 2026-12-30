declare global {
  interface ImportMetaEnv {
    /** 由构建配置填入（apps/web/project.json 的 `define`）；单测里没有，等同于关闭。 */
    readonly CODING?: boolean;
  }
}

/**
 * Claude 编码（cladue）暂停提供（ADESK-US-226）：入口、说明和目标能力都不出现，代码和已有数据保留。
 * 用 `coding` 构建配置恢复，做法见 apps/gateway/DEVELOPMENT.md。
 */
export const CODING: boolean = import.meta.env.CODING === true;
