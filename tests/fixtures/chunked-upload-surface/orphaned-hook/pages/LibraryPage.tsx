/**
 * A page that never reaches the chunked path.
 *
 * It uploads the whole file in one request — the way the interface really
 * behaved — and it does not touch the hook that knows how to chunk.
 */
export default function LibraryPage(): JSX.Element {
  const upload = async (file: File): Promise<void> => {
    await assetsApi.upload(file, { title: file.name });
  };

  return <button type="button" onClick={() => void upload}>{upload.name}</button>;
}
