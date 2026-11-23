/**
 * The first half of the chunked path, in a file of its own.
 */
export async function openSession(file: File): Promise<void> {
  await assetsApi.initUpload({
    filename: file.name,
    file_size: file.size,
    mime_type: file.type,
  });
}
