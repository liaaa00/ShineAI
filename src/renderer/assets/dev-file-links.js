// File reads stay on the existing validated file-tab store. Never launch a
// document or executable through the operating system when a chat file is clicked.
export async function openChatFile({ path, line, col, resolve, prepare, files, revealDirectory, notify, reveal = false }) {
  try {
    let target = await resolve(path);
    if (!target?.path) throw new Error('无法确定文件路径，请检查会话工作目录。');
    if (prepare) {
      const permission = await prepare(target.path);
      if (permission?.canceled) return { success: false, canceled: true };
      if (!permission?.success) throw new Error(permission?.error || '无法打开文件。');
      if (permission.handled) return permission;
      target = { ...target, ...permission };
    }
    // file URLs use forward slashes; project indexes on Windows use backslashes.
    // Give both entry points the same tab identity so edits survive another click.
    const filePath = /^(?:[A-Za-z]:[/\\]|\\\\)/.test(target.path)
      ? target.path.replaceAll('/', '\\') : target.path;
    // Ctrl/Cmd+click only locates the item in the system file manager:
    // it never opens, previews or executes the referenced file.
    if (reveal || target.kind === 'directory' || /[/\\]$/.test(path)) {
      const result = await revealDirectory(filePath);
      if (!result?.success) throw new Error(reveal ? result?.error || '无法在文件管理器中定位该文件。' : result?.error || '无法打开文件夹。');
    } else if (Number.isInteger(line) && line > 0) {
      await files.openFileAtLine(filePath, line, Number.isInteger(col) && col > 0 ? col : 1);
    } else {
      await files.openFileInTab(filePath);
    }
    return { success: true, path: filePath };
  } catch (error) {
    const message = error?.message || '无法在侧边栏打开文件。';
    notify(message, 'error');
    return { success: false, error: message };
  }
}
