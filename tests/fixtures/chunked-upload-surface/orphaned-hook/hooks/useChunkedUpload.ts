/**
 * A hook that drives the whole chunked path — but nobody calls it.
 *
 * This is the shape the gap actually had: the protocol was wrapped, the
 * wrapper was correct, and no page ever reached it. So the file that
 * *calls* the three methods exists, and the rule that only asks "does
 * something call them?" is satisfied — while the feature is unreachable.
 */
export function useChunkedUpload(): { upload: (file: File) => Promise<void> } {
  const upload = async (file: File): Promise<void> => {
    const session = await assetsApi.initUpload({
      filename: file.name,
      file_size: file.size,
      mime_type: file.type,
    });
    for (let index = 0; index < session.total_chunks; index += 1) {
      const chunk = file.slice(index * session.chunk_size, (index + 1) * session.chunk_size);
      await assetsApi.uploadChunk(session.session_id, index, chunk);
    }
    await assetsApi.completeUpload({ session_id: session.session_id });
  };

  return { upload };
}
