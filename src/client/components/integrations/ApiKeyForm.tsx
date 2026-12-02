/**
 * 新建 / 编辑 API Key 的表单。
 *
 * 抽成一个组件是因为两个弹窗的字段完全一样（名称、说明、权限、过期），
 * 只有标题、按钮文字和提交动作不同。写两遍的话，加一个字段就要记得加两次。
 *
 * 表单实例由调用方持有：打开弹窗时要按当前行回填，关闭后要清空草稿——
 * 那是**弹窗生命期**的事，不是表单项的事。
 */

import { Alert, Checkbox, DatePicker, Form, Input, Typography } from 'antd';
import type { FormInstance } from 'antd';
import type { Dayjs } from 'dayjs';
import type { ApiKeyScope } from '@/types';
import { tokens } from '@/theme/tokens';

const { Text } = Typography;

/** The warning that explains what each scope means. */
export const SCOPE_ROLE_HINT =
  'Key 能做的事不会超过它的主人。read 只读；upload 可上传；write 可修改；delete 可删除（需要 admin）；「*」仅平台超级管理员。';

export interface ApiKeyFormValues {
  name: string;
  description?: string;
  scopes: ApiKeyScope[];
  expires_at?: Dayjs | null;
}

export interface ApiKeyFormProps {
  form: FormInstance<ApiKeyFormValues>;
  /** 权限选项；`*` 对非平台管理员是禁用的。 */
  scopeOptions: Array<{ label: string; value: ApiKeyScope; disabled?: boolean }>;
  /** 编辑已有 Key 时，说明「留空表示清除过期时间」。 */
  editing?: boolean;
}

export default function ApiKeyForm({ form, scopeOptions, editing = false }: ApiKeyFormProps): JSX.Element {
  return (
    <Form
      form={form}
      layout="vertical"
      preserve={false}
      initialValues={{ scopes: ['read', 'upload'] }}
    >
      <Form.Item
        name="name"
        label="名称"
        rules={[{ required: true, message: '请输入 API Key 名称' }]}
      >
        <Input placeholder="例如：AI 内容生成系统" autoFocus />
      </Form.Item>
      <Form.Item
        name="description"
        label="说明"
        extra="写清楚这个 Key 是谁在用——「渲染农场」「CI 流水线」。"
      >
        <Input.TextArea
          rows={2}
          maxLength={500}
          showCount
          placeholder="例如：给渲染农场投递素材用"
        />
      </Form.Item>
      <Alert
        type="info"
        showIcon
        message="权限范围说明"
        description={SCOPE_ROLE_HINT}
        style={{ marginBottom: tokens.space[3] }}
      />
      <Form.Item
        name="scopes"
        label="权限范围"
        extra="「全部权限（*）」仅平台超级管理员可选。"
        rules={[{ required: true, type: 'array', min: 1, message: '至少选择一项权限' }]}
      >
        <Checkbox.Group options={scopeOptions} />
      </Form.Item>
      <Form.Item
        name="expires_at"
        label="过期时间"
        extra={editing ? '留空表示清除过期时间（永不过期）。' : '留空表示永不过期。'}
      >
        <DatePicker
          showTime
          aria-label="过期时间"
          format="YYYY-MM-DD HH:mm:ss"
          placeholder="选择过期时间（留空表示永不过期）"
          style={{ width: '100%' }}
        />
      </Form.Item>
      <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>
        明文 Key 只在创建成功后显示一次，请当场保存。
      </Text>
    </Form>
  );
}