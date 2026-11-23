/**
 * The last step of the chunked path, in a file of its own.
 */
export async function closeUpload(sessionId: string): Promise<void> {
  await assetsApi.completeUpload({ session_id: sessionId });
}
