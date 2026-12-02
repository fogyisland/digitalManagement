/**
 * 明文 Key 只显示一次的那个弹窗。
 *
 * 创建成功和批准申请都会走到这里：两种情况下都有一把刚生成的明文 Key，
 * 而且都只在这一刻存在——库里只有 hash。所以这是一个**一次性的交付动作**，
 * 不是一条通知：说明要足够重，复制要一眼能找到，关掉之后没有回头路。
 *
 * 抽成组件是因为两个入口都用它；各写一份的话，其中一份迟早会把
 * 「只显示一次」的警告写丢。
 */

import { Alert, Button, Input, Modal, Typography } from 'antd';
import { CheckCircleOutlined, CopyOutlined } from '@ant-design/icons';
import { tokens } from '@/theme/tokens';

const { Text } = Typography;

export interface OneTimeKeyModalProps {
  /** 明文 Key。 */
  value: string;
  /** 标题：创建和批准的说法不同。 */
  title: string;
  /** 覆盖默认的「只显示一次」说明。 */
  warning?: string;
  /** 关闭。 */
  onClose: () => void;
  /** 复制。 */
  onCopy: (text: string) => void;
}

export default function OneTimeKeyModal({
  value,
  title,
  warning,
  onClose,
  onCopy,
}: OneTimeKeyModalProps): JSX.Element {
  return (
    <Modal
      title={title}
      open
      onCancel={onClose}
      footer={[
        <Button key="copy" type="primary" icon={<CopyOutlined />} onClick={() => onCopy(value)}>
          复制完整 Key
        </Button>,
        <Button key="close" icon={<CheckCircleOutlined />} onClick={onClose}>
          我已保存，关闭
        </Button>,
      ]}
      width={560}
    >
      <Alert
        type="warning"
        showIcon
        message="请立即保存完整 Key"
        description={
          warning ?? '出于安全考虑，关闭此弹窗后将无法再次查看完整 Key，只能重新创建。'
        }
        style={{ marginBottom: tokens.space[3] }}
      />
      {/* Read-only input: the plain key must not be autofilled, spell-checked
          or picked up as a form field by the browser. */}
      <Input
        readOnly
        spellCheck={false}
        autoComplete="off"
        aria-label="完整 API Key，仅在此处显示一次"
        value={value}
        style={{
          fontFamily: tokens.font.mono,
          fontSize: tokens.fontSize.base,
          color: tokens.color.text,
          background: tokens.color.bgAlt,
          border: `1px solid ${tokens.color.border}`,
          borderRadius: tokens.radius.md,
          padding: tokens.space[3],
        }}
      />
      <Text
        style={{
          display: 'block',
          marginTop: tokens.space[3],
          color: tokens.color.textMuted,
          fontSize: tokens.fontSize.xs,
        }}
      >
        把它填进调用方（ComfyUI 节点、CI 流水线、脚本）的配置里。丢了就重新建一把，旧的吊销。
      </Text>
    </Modal>
  );
}