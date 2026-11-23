/**
 * An interface that drives the whole chunked path — no problem.
 *
 * The session is asked for, the parts go up, the upload is closed. All
 * three.
 */
export default function GoodPage(): JSX.Element {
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

  return <button type="button" onClick={() => void upload}>{upload.name}</button>;
}
