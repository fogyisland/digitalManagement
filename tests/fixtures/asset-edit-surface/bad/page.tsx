/**
 * An edit form that cannot reach half of what the backend accepts — three
 * problems.
 *
 * `category_id` and `tag_names` have no input at all, so a reader who
 * wants to file an asset under a category has no way to. `status` is a
 * backend-only field (the ingestion state machine drives it), so it is
 * not counted here.
 */
export default function BadPage(): JSX.Element {
  return (
    <FormModal open={true} title="编辑资产" form={form} onSubmit={onSaveEdit}>
      <Form form={form} layout="vertical">
        <Form.Item name="title" label="标题">
          <Input />
        </Form.Item>
        <Form.Item name="description" label="描述">
          <Input.TextArea />
        </Form.Item>
        <Form.Item name="metadata_text" label="元数据">
          <Input.TextArea />
        </Form.Item>
      </Form>
    </FormModal>
  );
}

async function onSaveEdit(v: EditFormValues): Promise<void> {
  await apiClient.put<Asset>(`/assets/${v.id}`, {
    title: v.title,
    description: v.description ?? null,
    metadata: parseMetadataPayload(v.metadata_text ?? ''),
  });
}
