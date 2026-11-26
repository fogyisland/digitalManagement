/**
 * An edit form that collects a field and never sends it — one problem.
 *
 * `category_id` has an input, so the reader fills it in — and the PUT
 * payload does not carry the key, so the change is dropped without a
 * word. That is worse than having no field at all.
 */
export default function DroppedPage(): JSX.Element {
  return (
    <FormModal open={true} title="编辑资产" form={form} onSubmit={onSaveEdit}>
      <Form form={form} layout="vertical">
        <Form.Item name="title" label="标题">
          <Input />
        </Form.Item>
        <Form.Item name="description" label="描述">
          <Input.TextArea />
        </Form.Item>
        <Form.Item name="category_id" label="分类">
          <Select />
        </Form.Item>
        <Form.Item name="tag_names" label="标签">
          <Select mode="multiple" />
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
    tag_names: v.tag_names ?? [],
    metadata: parseMetadataPayload(v.metadata_text ?? ''),
  });
}
