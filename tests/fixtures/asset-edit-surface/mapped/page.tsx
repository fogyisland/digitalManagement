/**
 * An edit form whose input is named differently from the backend field —
 * no problem.
 *
 * The backend field is `metadata`, but the input that edits it is
 * `metadata_text`: the column holds the producer's own **text**, and the
 * form edits that text rather than a re-serialised structure of it.
 *
 * So the rule must accept a form field that answers for a backend field
 * under another name — that is what `FORM_FIELD_NAMES` is for. And the
 * field must still be *sent* under the backend's name, which it is.
 */
export default function MappedPage(): JSX.Element {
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
    category_id: v.category_id ?? null,
    tag_names: v.tag_names ?? [],
    metadata: parseMetadataPayload(v.metadata_text ?? ''),
  });
}
