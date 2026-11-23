/**
 * An interface that opens the session and then stops — three problems.
 *
 * `initUpload` is called, but no part ever goes up and the upload is
 * never closed: the session is created and abandoned. The backend has the
 * whole protocol; this half of it is dead.
 */
export default function HalfPage(): JSX.Element {
  const upload = async (file: File): Promise<void> => {
    await assetsApi.initUpload({
      filename: file.name,
      file_size: file.size,
      mime_type: file.type,
    });
  };

  return <button type="button" onClick={() => void upload}>{upload.name}</button>;
}
