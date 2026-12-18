import { describe, expect, it } from 'bun:test'
import { multipartFile } from '../src/data/org'

// q307: the phone's organization picture goes up as a hand-built multipart body; it must parse as the FormData the
// identity server reads (the same one the website sends).
describe('multipartFile', () => {
  it('parses back to one file field with the bytes, name and type', async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 255])
    const { body, contentType } = multipartFile('file', { bytes, type: 'image/png', name: 'logo.png' })
    const form = await new Response(body, { headers: { 'Content-Type': contentType } }).formData()
    const file = form.get('file') as File
    expect(file).toBeInstanceOf(File)
    expect(file.name).toBe('logo.png')
    expect(file.type).toBe('image/png')
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes)
  })
  it('keeps quotes and line breaks out of the file name', async () => {
    const { body, contentType } = multipartFile('file', { bytes: new Uint8Array([1]), type: 'image/jpeg', name: 'a"b\r\nc.jpg' })
    const form = await new Response(body, { headers: { 'Content-Type': contentType } }).formData()
    expect((form.get('file') as File).name).toBe('a_b__c.jpg')
  })
})
