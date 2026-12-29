import { featureCatalog } from './feature-catalog';

/** 用 Aiao Code 打开的远程文件夹（ADESK-US-224）。 */
export const REMOTE_WORKSPACE_EN = {
  'remoteWorkspace.windowName': '{folder} — {computer}',
  'remoteWorkspace.tooMany':
    'This folder has {count} files. Aiao Code can open up to {limit}. Open a subfolder instead.',
  'remoteWorkspace.tooManyPartial':
    'This folder has more than {count} files. Aiao Code can open up to {limit}. Open a subfolder instead.',
  'remoteWorkspace.fileTooLarge':
    '“{name}” is {size}. Aiao Code can open files up to {limit} each. Open a subfolder without this file instead.',
  'remoteWorkspace.tooLarge':
    'The files in this folder total {size}. Aiao Code can open up to {limit}. Open a subfolder instead.',
  'remoteWorkspace.stale': 'This window is out of date. Close it, then open the folder again from Finder.',
  'remoteWorkspace.saveTooLarge':
    'This wasn’t saved. Aiao Code can handle up to {files} files, {file} each and {total} in all.',
  'remoteWorkspace.notSaved':
    '“{name}” wasn’t saved because it also changed on {computer}. Your edits are still in the editor.',
  'remoteWorkspace.notDiscarded':
    '“{name}” isn’t the version loaded here, so nothing was discarded. Open the folder again, or use Git in Finder.',
  'remoteWorkspace.useFinder':
    'This isn’t available in Aiao Code for remote folders. Use Git in Finder, or do it on {computer}.',
  'remoteWorkspace.outsideStaged':
    'The repository has staged changes outside this folder that you can’t see here. Commit from Finder, or open the whole repository.',
  'remoteWorkspace.bar': 'Remote folder',
  'remoteWorkspace.connected': '{folder} on {computer}',
  'remoteWorkspace.readOnly': 'Read-only: changes can’t be saved here',
  'remoteWorkspace.offline': 'Offline: your edits are kept, but can’t be saved until {computer} is connected',
  'remoteWorkspace.connect': 'Connect in Finder',
  'remoteWorkspace.notLoaded':
    'Files ignored by Git, links, and files that may contain passwords or keys aren’t loaded.',
  'remoteWorkspace.notLoadedFolder': 'Links and files that may contain passwords or keys aren’t loaded.',
  'remoteWorkspace.noHooks': 'Commits don’t run hooks.',
  'remoteWorkspace.localTerminal': 'The terminal in this window runs in the browser, not on {computer}.',
  'remoteWorkspace.openTerminal': 'Open Terminal on {computer}',
  'remoteWorkspace.conflictTitle': '“{name}” also changed on {computer}',
  'remoteWorkspace.deletedTitle': '“{name}” was deleted on {computer}',
  'remoteWorkspace.conflictMessage':
    'Compare the two versions, then choose which one to keep. Nothing has been overwritten.',
  'remoteWorkspace.deletedMessage': 'Save it again to put your version back, or cancel to keep it only in the editor.',
  'remoteWorkspace.position': 'File {index} of {total}',
  'remoteWorkspace.changes': 'Differences between the two versions of {name}',
  'remoteWorkspace.legend': '− on {computer}   + your version',
  'remoteWorkspace.binary':
    'This isn’t a text file, so the differences can’t be shown. On {computer}: {theirs}. Yours: {mine}.',
  'remoteWorkspace.moreLines': '{count} more lines aren’t shown.',
  'remoteWorkspace.cancel': 'Cancel',
  'remoteWorkspace.keepBoth': 'Keep Both',
  'remoteWorkspace.replace': 'Save My Version',
  'remoteWorkspace.saveAgain': 'Save Again',
  'remoteWorkspace.keepBothNote': 'Keep Both saves your version and puts the other one next to it as “{copy}”.'
};

export const REMOTE_WORKSPACE_ZH: Record<keyof typeof REMOTE_WORKSPACE_EN, string> = {
  'remoteWorkspace.windowName': '{folder} — {computer}',
  'remoteWorkspace.tooMany': '这个文件夹有 {count} 个文件，Aiao Code 最多能打开 {limit} 个。请改为打开其中的子文件夹。',
  'remoteWorkspace.tooManyPartial':
    '这个文件夹超过 {count} 个文件，Aiao Code 最多能打开 {limit} 个。请改为打开其中的子文件夹。',
  'remoteWorkspace.fileTooLarge':
    '“{name}”有 {size}，Aiao Code 能打开的单个文件最大 {limit}。请改为打开不含这个文件的子文件夹。',
  'remoteWorkspace.tooLarge': '这个文件夹里的文件共 {size}，Aiao Code 最多能打开 {limit}。请改为打开其中的子文件夹。',
  'remoteWorkspace.stale': '这个窗口里的内容已经过期。请关闭窗口，再从访达重新打开这个文件夹。',
  'remoteWorkspace.saveTooLarge': '没有保存。Aiao Code 最多能处理 {files} 个文件，单个最大 {file}，合计 {total}。',
  'remoteWorkspace.notSaved': '“{name}”没有保存，因为它在 {computer} 上也改过。你的编辑仍在编辑器里。',
  'remoteWorkspace.notDiscarded':
    '“{name}”和这里载入的不是同一份，所以没有放弃任何改动。请重新打开这个文件夹，或用访达里的 Git。',
  'remoteWorkspace.useFinder': '远程文件夹在 Aiao Code 里不能这样做。请用访达里的 Git，或在 {computer} 上完成。',
  'remoteWorkspace.outsideStaged':
    '仓库里有已暂存的改动不在这个文件夹里，在这里看不到。请在访达里提交，或打开整个仓库。',
  'remoteWorkspace.bar': '远程文件夹',
  'remoteWorkspace.connected': '{computer} 上的 {folder}',
  'remoteWorkspace.readOnly': '只读：在这里不能保存更改',
  'remoteWorkspace.offline': '离线：编辑内容会保留，连上 {computer} 之后才能保存',
  'remoteWorkspace.connect': '在访达里连接',
  'remoteWorkspace.notLoaded': '被 Git 忽略的文件、链接，以及可能含有密码或密钥的文件没有载入。',
  'remoteWorkspace.notLoadedFolder': '链接，以及可能含有密码或密钥的文件没有载入。',
  'remoteWorkspace.noHooks': '提交时不运行提交钩子。',
  'remoteWorkspace.localTerminal': '这个窗口里的终端在浏览器里运行，不在 {computer} 上。',
  'remoteWorkspace.openTerminal': '打开 {computer} 的终端',
  'remoteWorkspace.conflictTitle': '“{name}”在 {computer} 上也改过',
  'remoteWorkspace.deletedTitle': '“{name}”在 {computer} 上已被删除',
  'remoteWorkspace.conflictMessage': '请比较两份内容，再决定保留哪一份。现在什么都没有覆盖。',
  'remoteWorkspace.deletedMessage': '可以重新保存，把你的这一份放回去；也可以取消，只留在编辑器里。',
  'remoteWorkspace.position': '第 {index} 个，共 {total} 个',
  'remoteWorkspace.changes': '{name} 两份内容的差异',
  'remoteWorkspace.legend': '− {computer} 上的   + 你的',
  'remoteWorkspace.binary': '这不是文本文件，不能显示差异。{computer} 上的：{theirs}。你的：{mine}。',
  'remoteWorkspace.moreLines': '还有 {count} 行没有显示。',
  'remoteWorkspace.cancel': '取消',
  'remoteWorkspace.keepBoth': '保留两份',
  'remoteWorkspace.replace': '保存我的',
  'remoteWorkspace.saveAgain': '重新保存',
  'remoteWorkspace.keepBothNote': '「保留两份」会保存你的内容，并把另一份存成旁边的“{copy}”。'
};

export const useRemoteWorkspaceI18n = featureCatalog(REMOTE_WORKSPACE_EN, REMOTE_WORKSPACE_ZH);
