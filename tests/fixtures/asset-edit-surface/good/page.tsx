/**
 * An edit form that offers every field the backend accepts — no problem.
 *
 * Each field has an input, and each field is actually sent.
 */
export default function GoodPage(): JSX.Element {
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
        <Form.Item name="metadata" label="元数据">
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
    category_id: v.category_id ?? null,
    tag_names: v.tag_names ?? [],
    metadata: v.metadata,
  });
}
