/** 从剪贴板/拖放数据里取图片文件；文本粘贴不受影响。 */
export function imageFilesOf(data: DataTransfer | null | undefined): File[] {
  if (!data) return []
  const direct = [...data.files].filter(file => file.type.startsWith('image/'))
  if (direct.length > 0) return direct
  const files: File[] = []
  for (const item of [...data.items]) {
    if (item.kind !== 'file') continue
    const file = item.getAsFile()
    if (file !== null && file.type.startsWith('image/')) files.push(file)
  }
  return files
}
