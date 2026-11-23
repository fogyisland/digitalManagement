/**
 * An interface that never touches the chunked path — three problems.
 *
 * This is the shape the two upload surfaces had: one `POST /assets/upload`
 * with the whole file in it.
 */
export default function SingleRequestPage(): JSX.Element {
  const upload = async (file: File): Promise<void> => {
    const form = new FormData();
    form.append('files', file);
    await assetsApi.upload(file);
  };

  return <button type="button" onClick={() => void upload}>{upload.name}</button>;
}
