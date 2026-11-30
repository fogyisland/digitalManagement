/**
 * About page — the people behind the platform and how to do business with us.
 *
 * The personal details are deliberately placeholders: the operator replaces
 * the bracketed values with their own name, title and contact information.
 * The structure is complete so no code change is needed to make it real.
 */
import { Button, Typography } from 'antd';
import {
  ArrowLeftOutlined,
  BankOutlined,
  CodeOutlined,
  MailOutlined,
  TeamOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { ThemeToggle } from '@/components/ui';
import { tokens } from '@/theme/tokens';

const { Title, Paragraph, Text } = Typography;

// Read the palette at render time — a module constant would keep the dark
// colours after the reader switches theme without a reload.
const panelStyle = (): React.CSSProperties => ({
  borderRadius: tokens.radius.lg,
  border: `1px solid ${tokens.color.border}`,
  background: tokens.color.panel,
  padding: tokens.space[5],
});

const muted = () => ({
  color: tokens.color.textMuted,
  lineHeight: 1.8,
});

/** Replace every bracketed placeholder with real information. */
const PROFILE = [
  { label: '姓名', value: '【你的姓名】' },
  { label: '职位', value: '【你的职位，例如：创始人 / 技术负责人】' },
  { label: '公司 / 团队', value: '【公司或团队名称】' },
  { label: '邮箱', value: '【your@email.com】' },
  { label: '网站', value: '【https://your-site.example】' },
];

export default function About(): JSX.Element {
  return (
    <div style={{ minHeight: '100vh', background: tokens.color.bg, color: tokens.color.text }}>
      <div
        aria-hidden
        style={{
          position: 'fixed',
          inset: 0,
          pointerEvents: 'none',
          background: `radial-gradient(60% 38% at 50% 0%, ${tokens.color.accentSoft}, transparent 70%)`,
        }}
      />

      <header
        style={{
          position: 'relative',
          maxWidth: 960,
          margin: '0 auto',
          padding: `${tokens.space[4]} ${tokens.space[5]}`,
          borderBottom: `1px solid ${tokens.color.border}`,
          display: 'flex',
          alignItems: 'center',
          gap: tokens.space[3],
        }}
      >
        <Link to="/" style={{ color: tokens.color.accent, fontSize: tokens.fontSize.sm }}>
          <ArrowLeftOutlined /> 返回首页
        </Link>
        <div style={{ flex: 1 }} />
        <ThemeToggle />
        <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
          关于我们
        </Text>
      </header>

      <main style={{ position: 'relative', maxWidth: 960, margin: '0 auto', padding: tokens.space[5] }}>
        <section style={{ textAlign: 'center', padding: `${tokens.space[6]} 0 ${tokens.space[4]}` }}>
          <div
            aria-hidden
            style={{
              width: 72,
              height: 72,
              margin: `0 auto ${tokens.space[3]}`,
              borderRadius: '50%',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: tokens.color.accentSoft,
              border: `1px solid ${tokens.color.border}`,
              color: tokens.color.accent,
              fontSize: 30,
            }}
          >
            <UserOutlined />
          </div>
          <Title level={2} style={{ margin: 0, color: tokens.color.text }}>
            关于我们
          </Title>
          <Paragraph style={{ ...muted, maxWidth: 620, margin: `${tokens.space[3]} auto 0` }}>
            这里是你的个人介绍与商务合作说明。当前内容为默认模板，方括号里的信息请替换成你自己的真实资料。
          </Paragraph>
        </section>

        <section style={panelStyle()}>
          <div style={{ display: 'flex', alignItems: 'center', gap: tokens.space[2], marginBottom: tokens.space[4] }}>
            <UserOutlined style={{ color: tokens.color.accent }} />
            <Title level={4} style={{ margin: 0, color: tokens.color.text }}>
              个人介绍
            </Title>
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
              gap: tokens.space[3],
            }}
          >
            {PROFILE.map((item) => (
              <div
                key={item.label}
                style={{
                  padding: tokens.space[3],
                  borderRadius: tokens.radius.md,
                  border: `1px solid ${tokens.color.border}`,
                  background: tokens.color.surfaceSunken,
                }}
              >
                <Text style={{ ...muted, fontSize: tokens.fontSize.xs }}>{item.label}</Text>
                <div style={{ color: tokens.color.text, marginTop: tokens.space[1] }}>{item.value}</div>
              </div>
            ))}
          </div>
          <div style={{ marginTop: tokens.space[4] }}>
            <Text style={{ color: tokens.color.text, fontWeight: tokens.fontWeight.medium }}>
              简介
            </Text>
            <Paragraph style={{ ...muted, marginTop: tokens.space[2] }}>
              【用一段话介绍你自己：你的背景、擅长的方向、为什么做这个产品，以及你想和什么样的伙伴合作。
              例如：长期从事数字资产与自动化工作流相关系统的设计与开发，关注把内容生产、资产归档与系统集成连成一条可追踪的链路。】
            </Paragraph>
          </div>
        </section>

        <section style={{ marginTop: tokens.space[4], ...panelStyle() }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: tokens.space[2], marginBottom: tokens.space[3] }}>
            <TeamOutlined style={{ color: tokens.color.accent }} />
            <Title level={4} style={{ margin: 0, color: tokens.color.text }}>
              我能提供什么
            </Title>
          </div>
          <Paragraph style={muted()}>
            架构咨询与方案设计、系统部署与集成、ComfyUI / MCP 工作流接入、定制开发与长期维护。
            如果你有具体的落地场景，欢迎直接联系，我们可以一起把流程拆开来看。
          </Paragraph>
        </section>

        <section style={{ marginTop: tokens.space[4], ...panelStyle() }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: tokens.space[2], marginBottom: tokens.space[3] }}>
            <MailOutlined style={{ color: tokens.color.accent }} />
            <Title level={4} style={{ margin: 0, color: tokens.color.text }}>
              商务合作
            </Title>
          </div>
          <Paragraph style={muted()}>
            邮箱：【business@example.com】 · 电话：【待填写】 · 微信 / 公众号：【待填写】
          </Paragraph>
          <div style={{ display: 'flex', gap: tokens.space[3], flexWrap: 'wrap', marginTop: tokens.space[3] }}>
            <Link to="/register">
              <Button type="primary" icon={<BankOutlined />}>
                申请试用租户
              </Button>
            </Link>
            <Link to="/">
              <Button icon={<CodeOutlined />}>了解产品</Button>
            </Link>
          </div>
        </section>

        <div style={{ textAlign: 'center', marginTop: tokens.space[5], color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
          数字资产管理系统 · Digital Asset Management
        </div>
      </main>
    </div>
  );
}
