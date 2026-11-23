/**
 * The middle of the chunked path, in a file of its own.
 */
export async function sendPart(sessionId: string, index: number, chunk: Blob): Promise<void> {
  await assetsApi.uploadChunk(sessionId, index, chunk);
}
