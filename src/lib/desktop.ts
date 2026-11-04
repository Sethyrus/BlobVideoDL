/** Thin wrappers over the Electron-only file actions. Resolve to null on success or a readable error. */

export async function openFile(filePath: string): Promise<string | null> {
  return (await window.electronAPI?.openPath(filePath)) ?? "Solo disponible en la aplicación de escritorio.";
}

export async function showInFolder(filePath: string): Promise<string | null> {
  return (await window.electronAPI?.showInFolder(filePath)) ?? "Solo disponible en la aplicación de escritorio.";
}
