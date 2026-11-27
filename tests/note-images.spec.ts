import { expect, it } from 'vitest'
import { imageFilesOf } from '../src/client/annotations/noteImages.ts'

it('keeps only image files from clipboard files and item fallbacks', () => {
  const image = new File(['png'], 'shot.png', { type: 'image/png' })
  const text = new File(['txt'], 'note.txt', { type: 'text/plain' })
  expect(imageFilesOf(null)).toEqual([])
  expect(imageFilesOf({ files: [image, text], items: [] } as unknown as DataTransfer)).toEqual([image])
  expect(imageFilesOf({
    files: [],
    items: [
      { kind: 'file', getAsFile: () => image },
      { kind: 'string', getAsFile: () => null },
      { kind: 'file', getAsFile: () => text },
    ],
  } as unknown as DataTransfer)).toEqual([image])
})
